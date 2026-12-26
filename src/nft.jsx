// Digital copies (NFT editions): buying, previews, wallet linking and the
// artist studio. The word "NFT" stays in the background – fans buy a "copy".
import React from "react";
import { createPortal } from "react-dom";
import { createWalletClient, custom, formatEther, formatUnits, parseEther } from "viem";
import { base, baseSepolia } from "viem/chains";
import { musicEditionsAbi } from "../shared/musicEditionsAbi.js";
import { convertPrivyUsdc, fundPrivyWallet, openPrivyWallet } from "./privy.jsx";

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
// The account's Privy wallet as last reported by the server (null = not set up yet).
let linkedWallet = null;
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
    oldWallet: null,
    balanceEth: null,
    balanceUsdc: null,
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
        linkedWallet = data.wallet || null;
        const ownedSongIds = new Set(data.owned.flatMap((r) => r.songIds || []));
        setState({
          ownedSongIds,
          owned: data.owned,
          collection: data.collection || data.owned,
          listings: data.listings || [],
          orders: data.orders,
          wallet: data.wallet,
          oldWallet: data.oldWallet || null,
          balanceEth: data.balanceEth,
          balanceUsdc: data.balanceUsdc ?? null,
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
// Wallet helpers. Every wallet lives in Privy.

function chainById(id) {
  return id === base.id ? base : baseSepolia;
}

async function privyOptions() {
  const config = await configPromise;
  if (!config?.privyAppId) throw new Error("Wallets aren't switched on yet. Try again later.");
  return {
    appId: config.privyAppId,
    chainId: config.chainId,
    email: sessionEmail(),
    sponsorGas: config.privySponsorGas,
  };
}

async function openPrivy() {
  const options = await privyOptions();
  return { ...(await openPrivyWallet(options)), chain: chainById(options.chainId) };
}

// Creates the user's Privy wallet (or reopens it), links it to the account with a free
// signature and empties an old in-app wallet into it.
export async function setUpWallet() {
  const opened = await openPrivy();
  const { address, provider } = opened;
  const { message } = await api("/api/nft/wallet/challenge", { method: "POST", body: {} });
  const hex = `0x${Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const signature = await provider.request({ method: "personal_sign", params: [hex, address] });
  await api("/api/nft/wallet", { method: "POST", body: { address, signature, provider: "privy" } });
  linkedWallet = address;
  // Not fatal: the wallet menu keeps offering "Move" until the old wallet is empty.
  await api("/api/nft/wallet/move", { method: "POST", body: {} }).catch((e) => console.warn("[wallet] move", e?.message));
  emitNftRefresh();
  return opened;
}

// The wallet ready to sign transactions; sets it up on first use.
export async function connectWallet() {
  const opened = linkedWallet ? await openPrivy() : await setUpWallet();
  if (!sameAddress(opened.address, linkedWallet)) {
    throw new Error("Privy opened a different wallet than the one on your account. Use “Reconnect” in the wallet menu.");
  }
  const client = createWalletClient({ chain: opened.chain, transport: custom(opened.provider) });
  return { client, account: opened.address, chain: opened.chain };
}

// Wallets report a missing balance in confusing ways, so check before asking for a signature.
export async function assertCanPay({ client, account }, priceEth) {
  const have = BigInt(await client.request({ method: "eth_getBalance", params: [account, "latest"] }));
  if (have >= parseEther(priceEth)) return;
  throw new Error(
    `This costs ${priceEth} ETH and your wallet has ${Number(formatEther(have)).toFixed(4)} ETH. Use “Fill my wallet” in the wallet menu first.`,
  );
}

// Card purchases and releases don't need a signature, only an address to use.
export async function ensureWalletReady() {
  const config = await configPromise;
  if (config?.mode === "chain" && !linkedWallet) await setUpWallet();
}

export function walletErrorText(e, fallback) {
  const msg = e?.shortMessage || e?.message || "";
  if (/user exited flow/i.test(msg)) return "You closed the payment window. Nothing was added.";
  if (e?.code === 4001 || /user rejected|denied/i.test(msg)) return "You cancelled the request.";
  if (/insufficient funds/i.test(`${msg} ${e?.details || ""}`)) {
    return "Not enough ETH in your wallet for this and the network fee. Your address is in the wallet menu.";
  }
  return msg || fallback;
}

export function sameAddress(a, b) {
  return String(a || "").toLowerCase() === String(b || "").toLowerCase();
}

// ---------------------------------------------------------------------------
// Buying

export const FIRST_WALLET_NOTE =
  "First time? We'll set up your wallet with Privy: enter the code sent to your email and carry on.";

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
  const { wallet, balanceEth } = useHoldings();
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
        const { client, account, chain } = await connectWallet();
        await assertCanPay({ client, account }, edition.priceEth);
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
        await ensureWalletReady();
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
      setError(walletErrorText(e, "Purchase failed."));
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
                <div className="purchaseNote">{FIRST_WALLET_NOTE}</div>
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
                    disabled={!accepted || Boolean(busy)}
                    onClick={() => void run("card")}
                  >
                    {busy === "card" ? "Opening checkout…" : `Pay ${formatPln(edition.pricePln)} by card`}
                  </button>
                ) : null}
                {config?.cryptoPayments && edition.priceEth ? (
                  <button
                    type="button"
                    className="secondaryButton"
                    disabled={!accepted || Boolean(busy)}
                    onClick={() => void run("crypto")}
                  >
                    {busy === "crypto"
                      ? "Confirm in your wallet…"
                      : `Pay ${edition.priceEth} ETH${balanceEth !== null ? ` (you have ${Number(balanceEth).toFixed(4)})` : ""}`}
                  </button>
                ) : null}
                {config?.demoPurchases ? (
                  <button
                    type="button"
                    className={config?.cardPayments ? "secondaryButton" : "primaryButton"}
                    disabled={!accepted || Boolean(busy)}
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
      await ensureWalletReady();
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
      setError(walletErrorText(err, "Could not create the release."));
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

  async function withdraw() {
    setError("");
    setBusy("withdraw");
    try {
      const { client, account } = await connectWallet();
      await client.writeContract({
        account,
        address: config.contractAddress,
        abi: musicEditionsAbi,
        functionName: "withdraw",
        args: [],
      });
      setTimeout(() => void loadStudio(), 4000);
    } catch (e) {
      setError(walletErrorText(e, "Withdrawal failed."));
    } finally {
      setBusy("");
    }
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
        <WalletBox holdings={holdings} />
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
                {busy === "withdraw" ? "Confirm in wallet…" : "Withdraw to my wallet"}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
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
// Wallet box (Copies & wallet) and the top bar menu showing it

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

const TEST_ETH_URL = "https://portal.cdp.coinbase.com/products/faucet";

// The user's wallet: set it up, see the address and balance, fill it, move an old in-app wallet over.
function WalletBox({ holdings }) {
  const config = useNftConfig();
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [note, setNote] = React.useState("");
  const { wallet, oldWallet } = holdings;
  const chain = config?.mode === "chain";

  async function run(name, action) {
    setError("");
    setNote("");
    setBusy(name);
    try {
      setNote(await action());
    } catch (e) {
      setError(walletErrorText(e, "Something went wrong. Try again."));
    } finally {
      setBusy("");
    }
  }

  const setUp = () =>
    run("setup", async () => {
      const { address } = await setUpWallet();
      return `Your wallet ${shortAddr(address)} is ready.`;
    });
  const move = () =>
    run("move", async () => {
      await api("/api/nft/wallet/move", { method: "POST", body: {} });
      emitNftRefresh();
      return "Moved. Everything is in your Privy wallet now.";
    });
  const isTestNet = config?.chainId !== base.id;
  const usdc = BigInt(holdings.balanceUsdc || 0);
  const usdcText = `${Number(formatUnits(usdc, 6)).toFixed(2)} USDC`;
  const fill = () =>
    run("fill", async () => {
      await fundPrivyWallet({ ...(await privyOptions()), address: wallet });
      if (isTestNet) return "Practice payment done. Nothing was charged and no money was added.";
      // The money lands a little after the payment, so look for it a few times.
      for (const seconds of [0, 20, 60, 180, 420]) setTimeout(emitNftRefresh, seconds * 1000);
      return "Payment sent. The money shows up here in a few minutes.";
    });
  const convert = () =>
    run("convert", async () => {
      if (!config.privySponsorGas && !Number(holdings.balanceEth)) {
        throw new Error("Changing USDC to ETH needs a little ETH in your wallet for the network fee.");
      }
      const done = await convertPrivyUsdc({ ...(await privyOptions()), address: wallet, amount: String(usdc) });
      emitNftRefresh();
      return done ? "Done. Your ETH is ready to spend." : "Still working. Check your balance in a few minutes.";
    });
  const copy = () =>
    run("copy", async () => {
      await navigator.clipboard.writeText(wallet);
      return "Address copied.";
    });

  if (!holdings.loaded || !config) return <div className="topWalletMuted">Loading…</div>;
  return (
    <div className="walletBox">
      {wallet ? (
        <div className="topWalletCurrent">
          <div className="topWalletType">Privy wallet{chain ? ` · ${config.chainName}` : ""}</div>
          <div className="topWalletAddrRow">
            <code title={wallet}>{shortAddr(wallet)}</code>
            <button type="button" className="topWalletLink" onClick={() => void copy()}>
              Copy
            </button>
            {chain && config.explorer ? (
              <a className="topWalletLink" href={`${config.explorer}/address/${wallet}`} target="_blank" rel="noreferrer">
                Explorer
              </a>
            ) : null}
            <button type="button" className="topWalletLink" disabled={Boolean(busy)} onClick={() => void setUp()}>
              {busy === "setup" ? "Opening…" : "Reconnect"}
            </button>
          </div>
          {chain && holdings.balanceEth !== null ? (
            <div className="topWalletMuted">Balance: {Number(holdings.balanceEth).toFixed(5)} ETH</div>
          ) : null}
          {chain && config.privyAppId ? (
            <button
              type="button"
              className="primaryButton topWalletAction walletFillButton"
              disabled={Boolean(busy)}
              onClick={() => void fill()}
            >
              {busy === "fill" ? "Opening…" : "Fill my wallet"}
            </button>
          ) : null}
          {chain && isTestNet ? (
            <div className="topWalletMuted">
              Practice mode: paying here adds nothing.{" "}
              <a className="topWalletLink" href={TEST_ETH_URL} target="_blank" rel="noreferrer">
                Get free test ETH
              </a>
            </div>
          ) : null}
          {chain && usdc > 0n ? (
            <>
              <div className="topWalletMuted">
                You also have {usdcText}. Songs are priced in ETH, so change it before you buy. You get the market rate
                minus exchange fees.
              </div>
              <button
                type="button"
                className="secondaryButton topWalletAction"
                disabled={Boolean(busy)}
                onClick={() => void convert()}
              >
                {busy === "convert" ? "Changing…" : `Change ${usdcText} to ETH`}
              </button>
            </>
          ) : null}
        </div>
      ) : config.privyAppId ? (
        <>
          <div className="topWalletMuted">
            Your wallet keeps your copies and your earnings. It&apos;s run by Privy, so only you can use it. We&apos;ll
            send a code to your email.
          </div>
          <button
            type="button"
            className="primaryButton topWalletAction"
            disabled={Boolean(busy)}
            onClick={() => void setUp()}
          >
            {busy === "setup" ? "Opening Privy…" : "Set up my wallet"}
          </button>
        </>
      ) : (
        <div className="topWalletMuted">Wallets aren&apos;t switched on yet.</div>
      )}
      {oldWallet ? (
        <div className="topWalletCurrent">
          <div className="topWalletType">Old in-app wallet</div>
          <div className="topWalletMuted">
            {oldWallet.copies} cop{oldWallet.copies === 1 ? "y" : "ies"} · {Number(oldWallet.eth).toFixed(5)} ETH
            {wallet ? "" : ". They move to your new wallet when you set it up."}
          </div>
          {wallet ? (
            <button type="button" className="secondaryButton copiesSmallButton" disabled={Boolean(busy)} onClick={() => void move()}>
              {busy === "move" ? "Moving…" : "Move to Privy"}
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="error">{error}</div> : null}
      {note ? <div className="topWalletOk">{note}</div> : null}
    </div>
  );
}

export function TopBarWalletButton() {
  const holdings = useHoldings();
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef(null);
  const loggedIn = Boolean(authToken());

  React.useEffect(() => {
    if (!open) return undefined;
    function onDown(e) {
      // Clicks inside a modal opened from the menu (rendered in a portal) don't close it.
      if (e.target?.closest?.(".modalBackdrop, [id^='privy-'], #headlessui-portal-root")) return;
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
  return (
    <div className="topWallet" ref={rootRef}>
      <button
        type="button"
        className={`topWalletButton ${holdings.wallet ? "topWalletButtonOn" : ""} ${open ? "topWalletButtonOpen" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Wallet"
        title="Wallet"
      >
        <WalletIcon />
        {holdings.wallet ? <span className="topWalletDot" aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div className="topWalletMenu" role="dialog" aria-label="Wallet">
          <div className="topWalletMenuTitle">Wallet</div>
          <WalletBox holdings={holdings} />
        </div>
      ) : null}
    </div>
  );
}
