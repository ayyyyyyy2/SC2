// Digital copies (NFT editions): buying, previews, wallet linking and the
// artist studio. The word "NFT" stays in the background – fans buy a "copy".
import React from "react";
import { createPortal } from "react-dom";
import { createWalletClient, custom, parseEther } from "viem";
import { base, baseSepolia } from "viem/chains";
import { musicEditionsAbi } from "../shared/musicEditionsAbi.js";

const SESSION_STORAGE_KEY = "sc22.session.v1";
const API_BASE =
  window.location.hostname === "localhost" && window.location.port !== "3003"
    ? "http://localhost:3003"
    : "";

export const NFT_API_BASE = API_BASE;

export function emitNftRefresh() {
  for (const name of ["refresh-holdings", "refresh-profile", "refresh-feed-editions", "refresh-studio", "refresh-market"]) {
    window.dispatchEvent(new CustomEvent(name));
  }
}

function authToken() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || "null");
    return typeof parsed?.token === "string" ? parsed.token : "";
  } catch {
    return "";
  }
}

export function sessionEmail() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || "null");
    return typeof parsed?.user?.email === "string" ? parsed.user.email : "";
  } catch {
    return "";
  }
}

export function isLoggedIn() {
  return Boolean(authToken());
}

export async function api(path, { method = "GET", body } = {}) {
  const token = authToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Request failed.");
  return data;
}

export function formatPln(value) {
  const n = Number(value) || 0;
  return `${n.toLocaleString("pl-PL", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })} zł`;
}

export function editionCountLabel(edition) {
  if (!edition) return "";
  return edition.maxSupply ? `${edition.minted}/${edition.maxSupply} sold` : `${edition.minted} sold`;
}

function isSoldOut(edition) {
  return Boolean(edition?.maxSupply) && edition.minted >= edition.maxSupply;
}

export function ModalPortal({ children }) {
  return createPortal(children, document.body);
}

// ---------------------------------------------------------------------------
// Shared state

let configPromise;
export function useNftConfig() {
  const [config, setConfig] = React.useState(null);
  React.useEffect(() => {
    let alive = true;
    configPromise ||= api("/api/nft/config").catch((e) => {
      configPromise = undefined;
      throw e;
    });
    configPromise.then((c) => alive && setConfig(c)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

export function useHoldings(enabled = true) {
  const [state, setState] = React.useState({
    ownedSongIds: new Set(),
    owned: [],
    collection: [],
    listings: [],
    orders: [],
    wallet: null,
    walletType: null,
    embeddedWallet: null,
    balanceEth: null,
    loaded: false,
  });
  React.useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    async function load() {
      if (!authToken()) {
        setState((s) => ({ ...s, loaded: true }));
        return;
      }
      try {
        const data = await api("/api/nft/holdings");
        if (!alive) return;
        const ownedSongIds = new Set(data.owned.flatMap((r) => r.songIds || []));
        setState({
          ownedSongIds,
          owned: data.owned,
          collection: data.collection || data.owned,
          listings: data.listings || [],
          orders: data.orders,
          wallet: data.wallet,
          walletType: data.walletType,
          embeddedWallet: data.embeddedWallet,
          balanceEth: data.balanceEth,
          loaded: true,
        });
      } catch {
        if (alive) setState((s) => ({ ...s, loaded: true }));
      }
    }
    void load();
    const onRefresh = () => void load();
    window.addEventListener("refresh-holdings", onRefresh);
    return () => {
      alive = false;
      window.removeEventListener("refresh-holdings", onRefresh);
    };
  }, [enabled]);
  return state;
}

// Resolves the audio URL for a song. Always asks the server, which decides: the song's
// author and holders of a copy get a signed full-track link, everyone else a 30-second
// preview of songs on sale. (The song object may lack edition info, so the client
// can't tell on its own whether a song is gated.)
export function useStreamSource(song) {
  const plain = song?.audioFileId ? `${API_BASE}/api/audio/${song.audioFileId}` : "";
  const [state, setState] = React.useState({ src: "", preview: false });

  React.useEffect(() => {
    if (!song?.audioFileId || !song?.id) {
      setState({ src: plain, preview: false });
      return undefined;
    }
    let alive = true;
    setState({ src: "", preview: false });
    async function load() {
      try {
        const data = await api(`/api/nft/stream/${encodeURIComponent(song.id)}`);
        if (alive) setState({ src: `${API_BASE}${data.url}`, preview: !data.full });
      } catch {
        if (alive) setState({ src: plain, preview: true });
      }
    }
    void load();
    window.addEventListener("refresh-holdings", load);
    return () => {
      alive = false;
      window.removeEventListener("refresh-holdings", load);
    };
  }, [song?.id, song?.audioFileId, plain]);

  return state;
}

// ---------------------------------------------------------------------------
// Wallet helpers (MetaMask or any injected EIP-1193 wallet)

function chainById(id) {
  return id === base.id ? base : baseSepolia;
}

export async function connectWallet(chainId) {
  if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask or a similar wallet.");
  const chain = chainById(chainId);
  const [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: `0x${chain.id.toString(16)}` }],
    });
  } catch (e) {
    if (e?.code !== 4902) throw e;
    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: `0x${chain.id.toString(16)}`,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: chain.rpcUrls.default.http,
          blockExplorerUrls: [chain.blockExplorers.default.url],
        },
      ],
    });
  }
  const client = createWalletClient({ chain, transport: custom(window.ethereum) });
  return { client, account, chain };
}

export function sameAddress(a, b) {
  return String(a || "").toLowerCase() === String(b || "").toLowerCase();
}

// ---------------------------------------------------------------------------
// Buying

export function EditionChip({ edition, owned, onClick }) {
  if (!edition) return null;
  const soldOut = isSoldOut(edition);
  const label = owned
    ? "✓ Your copy"
    : soldOut
      ? "Sold out"
      : !edition.active
        ? "Sales paused"
        : `Buy copy · ${formatPln(edition.pricePln)}`;
  return (
    <button
      type="button"
      className={`editionChip ${owned ? "editionChipOwned" : ""}`}
      onClick={onClick}
      disabled={!onClick || owned || soldOut || !edition.active}
    >
      <span>{label}</span>
      <span className="editionChipCount">{editionCountLabel(edition)}</span>
    </button>
  );
}

export function BuyCopyButton({ song, owned, isArtist, className = "", compact = false }) {
  const [open, setOpen] = React.useState(false);
  const [bought, setBought] = React.useState(0);
  const edition = song?.edition ? { ...song.edition, minted: song.edition.minted + bought } : null;
  if (!edition || isArtist) return null;
  return (
    <>
      {compact ? (
        <EditionChip edition={edition} owned={owned} onClick={() => setOpen(true)} />
      ) : (
        <button
          type="button"
          className={`secondaryButton editionBuyButton ${owned ? "editionBuyButtonOwned" : ""} ${className}`}
          disabled={owned || isSoldOut(edition) || !edition.active}
          onClick={() => setOpen(true)}
          title={editionCountLabel(edition)}
        >
          {owned
            ? "✓ Your copy"
            : isSoldOut(edition)
              ? "Sold out"
              : !edition.active
                ? "Sales paused"
                : `Buy copy · ${formatPln(edition.pricePln)}`}
        </button>
      )}
      {open ? (
        <PurchaseModal
          song={{ ...song, edition }}
          onClose={() => setOpen(false)}
          onPurchased={() => setBought((n) => n + 1)}
        />
      ) : null}
    </>
  );
}

export function PurchaseModal({ song, onClose, onPurchased }) {
  const config = useNftConfig();
  const { wallet, walletType, balanceEth } = useHoldings();
  const inAppWallet = walletType === "embedded";
  const edition = song.edition;
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [done, setDone] = React.useState(false);

  async function run(method) {
    setError("");
    setBusy(method);
    try {
      if (method === "crypto") {
        if (!edition.priceEth) throw new Error("This release has no ETH price.");
        const { client, account, chain } = await connectWallet(config.chainId);
        if (!sameAddress(account, wallet)) {
          throw new Error("Switch your wallet to the address linked to your account (see Account → Wallet).");
        }
        const hash = await client.writeContract({
          account,
          chain,
          address: config.contractAddress,
          abi: musicEditionsAbi,
          functionName: "buy",
          args: [BigInt(edition.tokenId), 1n],
          value: parseEther(edition.priceEth),
        });
        await api("/api/nft/purchase", { method: "POST", body: { releaseId: edition.releaseId, method, txHash: hash } });
      } else {
        const out = await api("/api/nft/purchase", {
          method: "POST",
          body: { releaseId: edition.releaseId, method, acceptTerms: accepted },
        });
        if (out.status === "redirect" && out.url) {
          window.location.assign(out.url);
          return;
        }
      }
      setDone(true);
      onPurchased?.();
      emitNftRefresh();
    } catch (e) {
      setError(e?.shortMessage || e?.message || "Purchase failed.");
    } finally {
      setBusy("");
    }
  }

  const needsWallet = config?.mode === "chain" && !wallet;
  const fee = (config?.platformFeeBps ?? 1000) / 100;

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard purchaseCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">{done ? "It's yours" : "Buy a digital copy"}</div>
          <div className="purchaseSong">
            <div className="purchaseSongTitle">{song.title}</div>
            <div className="purchaseSongMeta">
              {song.ownerName ? `by ${song.ownerName} · ` : ""}
              {editionCountLabel(edition)}
              {edition.maxSupply ? ` · edition of ${edition.maxSupply}` : " · open edition"}
            </div>
            <div className="purchasePrice">
              {formatPln(edition.pricePln)}
              {config?.cryptoPayments && edition.priceEth ? <span> or {edition.priceEth} ETH</span> : null}
            </div>
          </div>
          {done ? (
            <div className="purchaseNote">
              Your copy is in your account. Play the song again to hear the full track.
            </div>
          ) : (
            <>
              <ul className="purchasePerks">
                <li>Full-length streaming (others hear a {config?.previewSeconds ?? 30}-second preview)</li>
                <li>Your copy is yours to keep or resell; the artist earns a royalty on resales</li>
                <li>
                  {100 - fee}% of the price goes to the artist, {fee}% to the platform
                </li>
              </ul>
              {needsWallet ? (
                <div className="error">Link a wallet in Account → Wallet first – your copy is minted to it.</div>
              ) : null}
              <label className="purchaseConsent">
                <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                <span>
                  I want access right away and understand that I lose the 14-day right to withdraw once the copy is
                  delivered. The copy is for personal listening, not public performance.
                </span>
              </label>
              {error ? <div className="error">{error}</div> : null}
              <div className="purchaseMethods">
                {config?.cardPayments ? (
                  <button
                    type="button"
                    className="primaryButton"
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run("card")}
                  >
                    {busy === "card" ? "Opening checkout…" : `Pay ${formatPln(edition.pricePln)} by card`}
                  </button>
                ) : null}
                {config?.cryptoPayments && edition.priceEth ? (
                  <button
                    type="button"
                    className="secondaryButton"
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run(inAppWallet ? "wallet" : "crypto")}
                  >
                    {busy === "crypto"
                      ? "Confirm in your wallet…"
                      : busy === "wallet"
                        ? "Paying from your wallet…"
                        : inAppWallet
                          ? `Pay ${edition.priceEth} ETH from my wallet${balanceEth !== null ? ` (balance ${Number(balanceEth).toFixed(4)})` : ""}`
                          : `Pay ${edition.priceEth} ETH`}
                  </button>
                ) : null}
                {config?.demoPurchases ? (
                  <button
                    type="button"
                    className={config?.cardPayments ? "secondaryButton" : "primaryButton"}
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run("demo")}
                  >
                    {busy === "demo" ? "Minting…" : "Get it (test mode, free)"}
                  </button>
                ) : null}
                {config && !config.cardPayments && !config.cryptoPayments && !config.demoPurchases ? (
                  <div className="error">Payments are not configured on this server.</div>
                ) : null}
              </div>
            </>
          )}
          <div className="modalActions">
            <button type="button" className="secondaryButton" onClick={onClose}>
              {done ? "Done" : "Cancel"}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

// ---------------------------------------------------------------------------
// Artist: put a song on sale

export function SellCopiesButton({ song }) {
  const [open, setOpen] = React.useState(false);
  if (song?.edition) {
    return (
      <span className="editionOwnerStatus" title="Copies sold">
        {song.edition.active ? "On sale" : "Paused"} · {editionCountLabel(song.edition)}
      </span>
    );
  }
  return (
    <>
      <button type="button" className="secondaryButton" onClick={() => setOpen(true)}>
        Sell copies
      </button>
      {open ? <ReleaseModal song={song} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReleaseModal({ song, onClose }) {
  const config = useNftConfig();
  const [pricePln, setPricePln] = React.useState("19");
  const [priceEth, setPriceEth] = React.useState("0.002");
  const [maxSupply, setMaxSupply] = React.useState("100");
  const [royalty, setRoyalty] = React.useState("5");
  const [rights, setRights] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const chain = config?.mode === "chain";

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/api/nft/releases", {
        method: "POST",
        body: {
          songId: song.id,
          pricePln: Number(String(pricePln).replace(",", ".")),
          priceEth: chain ? priceEth : undefined,
          maxSupply: Number(maxSupply || 0),
          royaltyBps: Math.round(Number(String(royalty).replace(",", ".")) * 100),
          acceptTerms: true,
        },
      });
      emitNftRefresh();
      window.dispatchEvent(new CustomEvent("refresh-songs"));
      onClose();
    } catch (err) {
      setError(err?.message || "Could not create the release.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">Sell copies of “{song.title}”</div>
          <form className="form" onSubmit={onSubmit}>
            <label className="field">
              <div className="fieldLabel">Price (zł)</div>
              <input inputMode="decimal" value={pricePln} onChange={(e) => setPricePln(e.target.value)} />
            </label>
            {chain ? (
              <label className="field">
                <div className="fieldLabel">Price in ETH (crypto checkout)</div>
                <input inputMode="decimal" value={priceEth} onChange={(e) => setPriceEth(e.target.value)} />
              </label>
            ) : null}
            <label className="field">
              <div className="fieldLabel">Edition size (0 = unlimited)</div>
              <input inputMode="numeric" value={maxSupply} onChange={(e) => setMaxSupply(e.target.value)} />
            </label>
            <label className="field">
              <div className="fieldLabel">Resale royalty (%, max 10)</div>
              <input inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} />
            </label>
            <div className="purchaseNote">
              Buyers get the full track; everyone else hears a {config?.previewSeconds ?? 30}-second preview. You
              receive {100 - (config?.platformFeeBps ?? 1000) / 100}% of each sale.
              {chain ? " Copies are minted on " + config.chainName + "; once one is sold the song can't be deleted." : ""}
            </div>
            <label className="purchaseConsent">
              <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
              <span>I own the rights to this recording and composition (or have a licence to sell it).</span>
            </label>
            {error ? <div className="error">{error}</div> : null}
            <div className="modalActions">
              <button type="button" className="secondaryButton" onClick={onClose}>
                Cancel
              </button>
              <button className="primaryButton" disabled={busy || !rights}>
                {busy ? "Publishing…" : "Start selling"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </ModalPortal>
  );
}

// ---------------------------------------------------------------------------
// Account: wallet, my copies, studio

export function CopiesPanel() {
  const config = useNftConfig();
  const holdings = useHoldings();
  const [studio, setStudio] = React.useState(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState("");

  const loadStudio = React.useCallback(async () => {
    try {
      setStudio(await api("/api/nft/studio"));
    } catch (e) {
      setError(e?.message || "");
    }
  }, []);

  React.useEffect(() => {
    void loadStudio();
    window.addEventListener("refresh-studio", loadStudio);
    return () => window.removeEventListener("refresh-studio", loadStudio);
  }, [loadStudio]);

  async function linkWallet() {
    setError("");
    setBusy("wallet");
    try {
      const { client, account } = await connectWallet(config.chainId);
      const { message } = await api("/api/nft/wallet/challenge", { method: "POST", body: {} });
      const signature = await client.signMessage({ account, message });
      await api("/api/nft/wallet", { method: "POST", body: { address: account, signature } });
      emitNftRefresh();
    } catch (e) {
      setError(e?.shortMessage || e?.message || "Could not link the wallet.");
    } finally {
      setBusy("");
    }
  }

  async function withdraw() {
    setError("");
    setBusy("withdraw");
    try {
      if (holdings.walletType === "embedded") {
        await api("/api/nft/withdraw", { method: "POST", body: {} });
        emitNftRefresh();
        await loadStudio();
        return;
      }
      const { client, account } = await connectWallet(config.chainId);
      if (!sameAddress(account, studio?.wallet)) throw new Error("Switch to your linked wallet first.");
      await client.writeContract({
        account,
        address: config.contractAddress,
        abi: musicEditionsAbi,
        functionName: "withdraw",
        args: [],
      });
      setTimeout(() => void loadStudio(), 4000);
    } catch (e) {
      setError(e?.shortMessage || e?.message || "Withdrawal failed.");
    } finally {
      setBusy("");
    }
  }

  async function useInAppWallet() {
    setError("");
    setBusy("wallet");
    try {
      await api("/api/nft/wallet/embedded", { method: "POST", body: {} });
      emitNftRefresh();
    } catch (e) {
      setError(e?.message || "Could not switch wallets.");
    } finally {
      setBusy("");
    }
  }

  function copyAddress() {
    if (holdings.wallet) navigator.clipboard?.writeText(holdings.wallet).catch(() => {});
  }

  async function toggleSales(release) {
    setError("");
    setBusy(release.releaseId);
    try {
      await api("/api/nft/releases/active", {
        method: "POST",
        body: { releaseId: release.releaseId, active: !release.active },
      });
      emitNftRefresh();
      await loadStudio();
    } catch (e) {
      setError(e?.message || "Could not update the release.");
    } finally {
      setBusy("");
    }
  }

  if (!authToken()) {
    return (
      <div className="copiesPanel">
        <div className="sectionTitle">Copies & wallet</div>
        <div className="emptyState">Log out and back in to buy and sell copies.</div>
      </div>
    );
  }

  const explorer = config?.explorer;
  return (
    <div className="copiesPanel">
      <div className="sectionTitle">Copies & wallet</div>
      {config?.mode === "ledger" ? (
        <div className="copiesModeNote">
          Test mode: copies are recorded by the server until the smart contract is connected.
        </div>
      ) : null}
      {error ? <div className="error">{error}</div> : null}

      <div className="copiesRow walletRow">
        <div className="walletInfo">
          <div className="copiesLabel">
            {holdings.walletType === "embedded" ? "Your in-app wallet" : "Your own wallet"}
            {config?.mode === "chain" ? ` · ${config.chainName}` : ""}
          </div>
          <div className="copiesValue walletAddress">
            {holdings.wallet ? (
              explorer && config?.mode === "chain" ? (
                <a href={`${explorer}/address/${holdings.wallet}`} target="_blank" rel="noreferrer">
                  {holdings.wallet}
                </a>
              ) : (
                holdings.wallet
              )
            ) : holdings.walletType === "self" ? (
              "Not linked yet"
            ) : (
              "Creating…"
            )}
          </div>
          {config?.mode === "chain" && holdings.balanceEth !== null ? (
            <div className="copiesMuted">Balance: {Number(holdings.balanceEth).toFixed(5)} ETH</div>
          ) : null}
          {holdings.walletType === "self" ? (
            <div className="copiesMuted">
              Link your wallet below. Until then copies are kept on your account{config?.mode === "chain" ? " and you can't buy on-chain" : ""}.
            </div>
          ) : holdings.walletType === "external" ? (
            <div className="copiesMuted">SC22 only knows this address – the key stays with you.</div>
          ) : config?.mode === "ledger" ? (
            <div className="copiesMuted">Created for you automatically. Copies move here once the app is on-chain.</div>
          ) : null}
        </div>
        <div className="walletActions">
          {holdings.wallet ? (
            <button type="button" className="secondaryButton copiesSmallButton" onClick={copyAddress}>
              Copy address
            </button>
          ) : null}
          {holdings.walletType === "embedded" ? <ExportKeyButton /> : null}
          {holdings.walletType === "external" && holdings.embeddedWallet ? (
            <>
              <button
                type="button"
                className="secondaryButton copiesSmallButton"
                disabled={busy === "wallet"}
                onClick={() => void useInAppWallet()}
              >
                Use in-app wallet
              </button>
              <DeleteInAppKeyButton />
            </>
          ) : null}
          {typeof window !== "undefined" && window.ethereum ? (
            <button
              type="button"
              className="secondaryButton copiesSmallButton"
              disabled={busy === "wallet"}
              onClick={() => void linkWallet()}
            >
              {busy === "wallet" ? "Check your wallet…" : "Link with MetaMask"}
            </button>
          ) : null}
          <LinkBySignatureButton primary={holdings.walletType === "self"} />
        </div>
      </div>

      <div className="copiesSubTitle">My copies</div>
      {holdings.owned.length ? (
        <ul className="copiesList">
          {holdings.owned.map((r) => (
            <li key={r.releaseId}>
              <span>{r.title}</span>
              <span className="copiesMuted">#{r.tokenId}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="copiesMuted">No copies yet. Look for “Buy copy” on songs you like.</div>
      )}
      {holdings.orders.some((o) => o.status === "paid" || o.status === "failed") ? (
        <div className="copiesMuted">
          {holdings.orders
            .filter((o) => o.status === "paid" || o.status === "failed")
            .map((o) => `${o.title || "Order"}: ${o.status === "paid" ? "paid, minting…" : o.lastError || "failed"}`)
            .join(" · ")}
        </div>
      ) : null}

      {studio?.releases?.length ? (
        <>
          <div className="copiesSubTitle">Studio · my releases</div>
          <ul className="copiesList">
            {studio.releases.map((r) => (
              <li key={r.releaseId}>
                <span>
                  {r.title} · {formatPln(r.pricePln)} · {editionCountLabel(r)}
                </span>
                <span className="copiesMuted">earned {formatPln(r.sales.artistSharePln)}</span>
                <button
                  type="button"
                  className="secondaryButton copiesSmallButton"
                  disabled={busy === r.releaseId}
                  onClick={() => void toggleSales(r)}
                >
                  {r.active ? "Pause sales" : "Resume sales"}
                </button>
              </li>
            ))}
          </ul>
          {config?.mode === "chain" ? (
            <div className="copiesRow">
              <div>
                <div className="copiesLabel">Crypto sales balance</div>
                <div className="copiesValue">{studio.withdrawableEth ?? "0"} ETH</div>
              </div>
              <button
                type="button"
                className="primaryButton"
                disabled={busy === "withdraw" || !Number(studio.withdrawableEth)}
                onClick={() => void withdraw()}
              >
                {busy === "withdraw"
                  ? holdings.walletType === "embedded"
                    ? "Withdrawing…"
                    : "Confirm in wallet…"
                  : "Withdraw to my wallet"}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// Links a wallet whose key never touches a browser: the user signs the challenge
// offline (hardware wallet, paper key on an air-gapped computer) and pastes the result.
function LinkBySignatureButton({ primary }) {
  const [open, setOpen] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [signature, setSignature] = React.useState("");
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function start() {
    setError("");
    setOpen(true);
    try {
      const data = await api("/api/nft/wallet/challenge", { method: "POST", body: {} });
      setMessage(data.message);
    } catch (e) {
      setError(e?.message || "Could not start linking.");
    }
  }

  function close() {
    setOpen(false);
    setMessage("");
    setAddress("");
    setSignature("");
    setError("");
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/api/nft/wallet", { method: "POST", body: { address: address.trim(), signature: signature.trim() } });
      emitNftRefresh();
      close();
    } catch (err) {
      setError(err?.message || "Could not link the wallet.");
    } finally {
      setBusy(false);
    }
  }

  const cmd = message ? `cast wallet sign --interactive '${message.replace(/'/g, "'\\''")}'` : "";
  return (
    <>
      <button
        type="button"
        className={`${primary ? "primaryButton" : "secondaryButton"} copiesSmallButton`}
        onClick={() => void start()}
      >
        Link by signature
      </button>
      {open ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={close}>
            <div className="modalCard" onClick={(e) => e.stopPropagation()}>
              <div className="modalTitle">Link your own wallet</div>
              <div className="purchaseNote">
                Sign this exact message with your wallet, then paste your address and the signature. The key itself
                never leaves your device or paper – SC22 only checks the signature. Valid for 30 minutes.
              </div>
              {message ? (
                <div className="exportKeyBox">
                  <div className="copiesLabel">Message to sign</div>
                  <pre className="copiesValue walletAddress signMessageBox">{message}</pre>
                  <button
                    type="button"
                    className="secondaryButton copiesSmallButton"
                    onClick={() => navigator.clipboard?.writeText(message).catch(() => {})}
                  >
                    Copy message
                  </button>
                  <div className="copiesMuted">
                    Offline with Foundry (paste the key from paper when asked, on a computer without internet):
                  </div>
                  <pre className="copiesValue walletAddress signMessageBox">{cmd}</pre>
                  <div className="copiesMuted">
                    Hardware wallet: use “Sign message” in Ledger Live / Trezor Suite, or add <code>--ledger</code> /{" "}
                    <code>--trezor</code> instead of <code>--interactive</code>.
                  </div>
                </div>
              ) : null}
              <form className="form" onSubmit={onSubmit}>
                <label className="field">
                  <div className="fieldLabel">Wallet address</div>
                  <input placeholder="0x…" value={address} onChange={(e) => setAddress(e.target.value)} />
                </label>
                <label className="field">
                  <div className="fieldLabel">Signature</div>
                  <textarea
                    className="signatureInput"
                    placeholder="0x…"
                    rows={3}
                    value={signature}
                    onChange={(e) => setSignature(e.target.value)}
                  />
                </label>
                {error ? <div className="error">{error}</div> : null}
                <button className="primaryButton" disabled={busy || !message || !address || !signature}>
                  {busy ? "Checking…" : "Link wallet"}
                </button>
              </form>
              <div className="modalActions">
                <button type="button" className="secondaryButton" onClick={close}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}

// Permanently deletes the stored in-app key once the user runs their own wallet.
function DeleteInAppKeyButton() {
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  function close() {
    setOpen(false);
    setPassword("");
    setConfirm(false);
    setError("");
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/api/nft/wallet/embedded/delete", { method: "POST", body: { password } });
      emitNftRefresh();
      close();
    } catch (err) {
      setError(err?.message || "Could not delete the key.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="secondaryButton copiesSmallButton" onClick={() => setOpen(true)}>
        Delete in-app key
      </button>
      {open ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={close}>
            <div className="modalCard" onClick={(e) => e.stopPropagation()}>
              <div className="modalTitle">Delete the in-app wallet key</div>
              <div className="purchaseNote">
                SC22 will erase the key of your in-app wallet for good and only use your own wallet. Anything still in
                the in-app wallet would be lost, so this is blocked until it&apos;s empty.
              </div>
              <form className="form" onSubmit={onSubmit}>
                <label className="field">
                  <div className="fieldLabel">Confirm your password</div>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                <label className="purchaseConsent">
                  <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                  <span>I understand this can&apos;t be undone.</span>
                </label>
                {error ? <div className="error">{error}</div> : null}
                <button className="primaryButton" disabled={busy || !password || !confirm}>
                  {busy ? "Deleting…" : "Delete key"}
                </button>
              </form>
              <div className="modalActions">
                <button type="button" className="secondaryButton" onClick={close}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}

// Reveals the in-app wallet's private key after re-entering the password, so the
// user can move the wallet to MetaMask or any other app.
function ExportKeyButton() {
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [result, setResult] = React.useState(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  function close() {
    setOpen(false);
    setPassword("");
    setResult(null);
    setError("");
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      setResult(await api("/api/nft/wallet/export", { method: "POST", body: { password } }));
      setPassword("");
    } catch (err) {
      setError(err?.message || "Could not export the key.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="secondaryButton copiesSmallButton" onClick={() => setOpen(true)}>
        Export key
      </button>
      {open ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={close}>
            <div className="modalCard" onClick={(e) => e.stopPropagation()}>
              <div className="modalTitle">Export wallet key</div>
              <div className="purchaseNote">
                Anyone with this key controls your wallet and every copy in it. Never share it, and never paste it
                into a website you don&apos;t trust. Import it into MetaMask to use the wallet outside SC22.
              </div>
              {result ? (
                <div className="exportKeyBox">
                  <div className="copiesLabel">Address</div>
                  <div className="copiesValue walletAddress">{result.address}</div>
                  <div className="copiesLabel">Private key</div>
                  <div className="copiesValue walletAddress exportKeyValue">{result.privateKey}</div>
                  <button
                    type="button"
                    className="secondaryButton copiesSmallButton"
                    onClick={() => navigator.clipboard?.writeText(result.privateKey).catch(() => {})}
                  >
                    Copy key
                  </button>
                </div>
              ) : (
                <form className="form" onSubmit={onSubmit}>
                  <label className="field">
                    <div className="fieldLabel">Confirm your password</div>
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  {error ? <div className="error">{error}</div> : null}
                  <button className="primaryButton" disabled={busy || !password}>
                    {busy ? "Checking…" : "Show key"}
                  </button>
                </form>
              )}
              <div className="modalActions">
                <button type="button" className="secondaryButton" onClick={close}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}

// Shown after returning from Stripe Checkout.
export function PurchaseReturnBanner() {
  const [state, setState] = React.useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("purchase") || "";
  });
  React.useEffect(() => {
    if (!state) return undefined;
    const url = new URL(window.location.href);
    url.searchParams.delete("purchase");
    url.searchParams.delete("order");
    window.history.replaceState(null, "", url.toString());
    emitNftRefresh();
    const retry = setTimeout(emitNftRefresh, 5000);
    const hide = setTimeout(() => setState(""), 9000);
    return () => {
      clearTimeout(retry);
      clearTimeout(hide);
    };
  }, [state]);
  if (!state) return null;
  return (
    <div className={`purchaseBanner ${state === "success" ? "" : "purchaseBannerMuted"}`} role="status">
      {state === "success"
        ? "Payment received – your copy is being added to your account."
        : "Checkout cancelled. You weren't charged."}
      <button type="button" onClick={() => setState("")} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Top bar: wallet menu (status + connect MetaMask)

const WalletIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7a2 2 0 0 1 2-2h13v4" />
    <path d="M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2z" />
    <circle cx="16.5" cy="14.5" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

function shortAddr(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

// MetaMask if several wallet extensions are installed, otherwise whatever is injected.
function injectedWallet() {
  if (typeof window === "undefined" || !window.ethereum) return null;
  const list = Array.isArray(window.ethereum.providers) ? window.ethereum.providers : [window.ethereum];
  return list.find((p) => p?.isMetaMask) || list[0] || null;
}

function walletErrorText(e) {
  const msg = e?.shortMessage || e?.message || "";
  if (e?.code === 4001 || /reject|denied|cancel/i.test(msg)) return "You cancelled the request in MetaMask.";
  if (e?.code === -32002) return "MetaMask already has a request waiting – open the MetaMask extension to finish it.";
  return msg || "Could not connect the wallet.";
}

// Proves ownership with a free signature (no transaction, no network switch needed).
async function linkInjectedWallet(provider) {
  const [account] = await provider.request({ method: "eth_requestAccounts" });
  if (!account) throw new Error("MetaMask returned no account. Unlock MetaMask and try again.");
  const { message } = await api("/api/nft/wallet/challenge", { method: "POST", body: {} });
  const hex = `0x${Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const signature = await provider.request({ method: "personal_sign", params: [hex, account] });
  await api("/api/nft/wallet", { method: "POST", body: { address: account, signature } });
  return account;
}

const WALLET_LABELS = {
  embedded: "In-app wallet",
  external: "MetaMask / browser wallet",
  self: "Your own wallet",
};

export function TopBarWalletButton() {
  const config = useNftConfig();
  const holdings = useHoldings();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [note, setNote] = React.useState("");
  const [hasExtension, setHasExtension] = React.useState(() => Boolean(injectedWallet()));
  const rootRef = React.useRef(null);
  const loggedIn = Boolean(authToken());

  React.useEffect(() => {
    if (!open) return undefined;
    setHasExtension(Boolean(injectedWallet()));
    function onDown(e) {
      // Clicks inside a modal opened from the menu (rendered in a portal) don't close it.
      if (e.target?.closest?.(".modalBackdrop")) return;
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    }
    function onKey(e) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!loggedIn) return null;
  const address = holdings.wallet;
  const type = holdings.walletType;
  const external = type === "external" && address;

  async function connect() {
    const provider = injectedWallet();
    setError("");
    setNote("");
    if (!provider) {
      setHasExtension(false);
      return;
    }
    setBusy(true);
    try {
      const account = await linkInjectedWallet(provider);
      emitNftRefresh();
      setNote(`Connected ${shortAddr(account)}. New copies and sales go to this wallet.`);
    } catch (e) {
      setError(walletErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setNote("Address copied.");
    } catch {
      setNote(address);
    }
  }

  return (
    <div className="topWallet" ref={rootRef}>
      <button
        type="button"
        className={`topWalletButton ${external ? "topWalletButtonOn" : ""} ${open ? "topWalletButtonOpen" : ""}`}
        onClick={() => {
          setOpen((v) => !v);
          setError("");
          setNote("");
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Wallet"
        title="Wallet"
      >
        <WalletIcon />
        {address ? <span className="topWalletDot" aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div className="topWalletMenu" role="dialog" aria-label="Wallet">
          <div className="topWalletMenuTitle">Wallet</div>
          {address ? (
            <div className="topWalletCurrent">
              <div className="topWalletType">{WALLET_LABELS[type] || "Wallet"}</div>
              <div className="topWalletAddrRow">
                <code title={address}>{shortAddr(address)}</code>
                <button type="button" className="topWalletLink" onClick={() => void copy()}>
                  Copy
                </button>
                {config?.mode === "chain" && config?.explorer ? (
                  <a className="topWalletLink" href={`${config.explorer}/address/${address}`} target="_blank" rel="noreferrer">
                    Explorer
                  </a>
                ) : null}
              </div>
              {config?.mode === "chain" && holdings.balanceEth !== null && holdings.balanceEth !== undefined ? (
                <div className="topWalletMuted">Balance: {holdings.balanceEth} ETH</div>
              ) : null}
            </div>
          ) : (
            <div className="topWalletMuted">{holdings.loaded ? "No wallet linked yet." : "Loading…"}</div>
          )}

          {hasExtension ? (
            <button type="button" className="primaryButton topWalletAction" disabled={busy} onClick={() => void connect()}>
              <span className="topWalletFox" aria-hidden="true">🦊</span>
              {busy ? "Confirm in MetaMask…" : external ? "Switch MetaMask account" : "Connect MetaMask"}
            </button>
          ) : (
            <div className="topWalletInstall">
              <div className="topWalletMuted">
                MetaMask isn&apos;t installed in this browser. Install the extension (Chrome, Firefox, Brave, Edge), reload
                this page and click Connect.
              </div>
              <a className="primaryButton topWalletAction" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                <span className="topWalletFox" aria-hidden="true">🦊</span>
                Get MetaMask
              </a>
            </div>
          )}
          <div className="topWalletAlt">
            <span className="topWalletMuted">Other wallet or cold storage:</span>
            <LinkBySignatureButton />
          </div>
          {busy ? <div className="topWalletMuted">A MetaMask window should open – sign the message (it&apos;s free, no transaction).</div> : null}
          {error ? <div className="error">{error}</div> : null}
          {note ? <div className="topWalletOk">{note}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
