// Marketplace, My Collection, transfers, resale and ownership history
// (workflow from "Jak działa platforma muzyczna NFT").
import React from "react";
import { parseEther } from "viem";
import { musicEditionsAbi } from "../shared/musicEditionsAbi.js";
import {
  ModalPortal,
  NFT_API_BASE as API_BASE,
  PurchaseModal,
  api,
  connectWallet,
  editionCountLabel,
  emitNftRefresh,
  formatPln,
  isLoggedIn,
  sameAddress,
  sessionEmail,
  useHoldings,
  useNftConfig,
} from "./nft.jsx";

const RESALE_FEE_PCT = 2.5;

function artworkUrl(id) {
  return id ? `${API_BASE}/api/artwork/${id}` : null;
}

function Cover({ fileId, className = "" }) {
  const src = artworkUrl(fileId);
  return (
    <div className={`marketCover ${className}`} aria-hidden="true">
      {src ? <img src={src} alt="" /> : <div className="marketCoverPlaceholder">♪</div>}
    </div>
  );
}

function priceLabel({ pricePln, priceEth }) {
  const parts = [];
  if (pricePln != null) parts.push(formatPln(pricePln));
  if (priceEth) parts.push(`${priceEth} ETH`);
  return parts.join(" · ") || "—";
}

function useMarket() {
  const [state, setState] = React.useState({ releases: [], listings: [], loading: true, error: "" });
  React.useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const data = await api("/api/nft/market");
        if (alive) setState({ releases: data.releases, listings: data.listings, loading: false, error: "" });
      } catch (e) {
        if (alive) setState((s) => ({ ...s, loading: false, error: e?.message || "Could not load the market." }));
      }
    }
    void load();
    const on = () => void load();
    window.addEventListener("refresh-market", on);
    return () => {
      alive = false;
      window.removeEventListener("refresh-market", on);
    };
  }, []);
  return state;
}

function trackToSong(track, release) {
  return {
    ...track,
    ownerName: track.ownerName || release?.artistName,
    edition: release
      ? {
          releaseId: release.releaseId,
          tokenId: release.tokenId,
          pricePln: release.pricePln,
          priceEth: release.priceEth,
          maxSupply: release.maxSupply,
          minted: release.minted,
          type: release.type,
          title: release.title,
        }
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// Market screen

export function MarketPanel({ onPlaySong, viewerEmail }) {
  const { releases, listings, loading, error } = useMarket();
  const [tab, setTab] = React.useState("new");
  const [openId, setOpenId] = React.useState(null);
  const [buyListing, setBuyListing] = React.useState(null);

  return (
    <div className="bottomSection homeMainSection marketPanel">
      <div className="sectionTitleRow">
        <div className="sectionTitle">Marketplace</div>
        <div className="marketTabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "new"}
            className={`marketTab${tab === "new" ? " isActive" : ""}`}
            onClick={() => setTab("new")}
          >
            New releases ({releases.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "resale"}
            className={`marketTab${tab === "resale" ? " isActive" : ""}`}
            onClick={() => setTab("resale")}
          >
            Resale ({listings.length})
          </button>
        </div>
      </div>
      {error ? <div className="error">{error}</div> : null}
      {loading ? <div className="emptyState">Loading…</div> : null}

      {!loading && tab === "new" ? (
        releases.length ? (
          <div className="marketGrid">
            {releases.map((r) => (
              <div
                key={r.releaseId}
                className="marketCard"
                {...marketPlayProps(r, onPlaySong, () => setOpenId(r.releaseId))}
              >
                <div className="marketCardCoverWrap">
                  <Cover fileId={r.artworkFileId} />
                  <MarketInfoButton title={r.title} onOpen={() => setOpenId(r.releaseId)} />
                </div>
                <div className="marketCardBody">
                  <div className="marketCardType">
                    {r.type === "album" ? `Album · ${r.tracks.length} tracks` : "Single"}
                  </div>
                  <div className="marketCardTitle">{r.title}</div>
                  <div className="marketCardArtist">@{r.artistName}</div>
                  <div className="marketCardPrice">{priceLabel(r)}</div>
                  <div className="marketCardMeta">
                    {r.available === 0 ? "Sold out" : r.available != null ? `${r.available} of ${r.maxSupply} left` : "Open edition"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="emptyState">Nothing on sale yet.</div>
        )
      ) : null}

      {!loading && tab === "resale" ? (
        listings.length ? (
          <div className="marketList">
            {listings.map((l) => (
              <div key={l.listingId} className="marketListRow">
                <div className="marketListMain" {...marketPlayProps(l.release, onPlaySong, () => setOpenId(l.releaseId))}>
                  <Cover fileId={l.release?.artworkFileId} className="marketCoverSmall" />
                  <div>
                    <div className="marketCardTitle">{l.release?.title}</div>
                    <div className="marketCardArtist">
                      @{l.release?.artistName} · sold by @{l.sellerName}
                    </div>
                    <div className="marketCardMeta">{expiresLabel(l.expiresAt)}</div>
                  </div>
                </div>
                <MarketInfoButton title={l.release?.title} onOpen={() => setOpenId(l.releaseId)} />
                <div className="marketListSide">
                  <div className="marketCardPrice">{priceLabel(l)}</div>
                  {l.sellerEmail === viewerEmail ? (
                    <span className="copiesMuted">Your offer</span>
                  ) : (
                    <button type="button" className="primaryButton copiesSmallButton" onClick={() => setBuyListing(l)}>
                      Buy
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="emptyState">No copies are being resold right now.</div>
        )
      ) : null}

      {openId ? (
        <ReleaseDetailModal
          releaseId={openId}
          viewerEmail={viewerEmail}
          onPlaySong={onPlaySong}
          onClose={() => setOpenId(null)}
        />
      ) : null}
      {buyListing ? <ResaleBuyModal listing={buyListing} onClose={() => setBuyListing(null)} /> : null}
    </div>
  );
}

// Tapping a market card plays the release (an album starts at track 1);
// the ⋯ button opens its details. Without a playable track the tap opens details.
function marketPlayProps(release, onPlaySong, openDetails) {
  const first = release?.tracks?.find((t) => t.audioFileId) || release?.tracks?.[0];
  const play = () => (first && onPlaySong ? onPlaySong(trackToSong(first, release), { toggle: true }) : openDetails());
  return withSongHold(marketTapProps(release, play), () => ({
    title: release?.title,
    songs: (release?.tracks || []).map((t) => trackToSong(t, release)),
    onDetails: openDetails,
    queue: false,
    album: release?.type === "album",
  }));
}

function marketTapProps(release, play) {
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": `Play ${release?.title || "song"}`,
    onClick: play,
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        play();
      }
    },
  };
}

function MarketInfoButton({ title, onOpen }) {
  return (
    <button
      type="button"
      className="songInfoButton marketInfoButton"
      aria-label={`Song info: ${title || "song"}`}
      title="Song info"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="5" cy="12" r="2" fill="currentColor" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
        <circle cx="19" cy="12" r="2" fill="currentColor" />
      </svg>
    </button>
  );
}

function expiresLabel(iso) {
  if (!iso) return "No end date";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "Expired";
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return days ? `Ends in ${days} d ${hours} h` : `Ends in ${hours} h`;
}

// ---------------------------------------------------------------------------
// Album page

const EVENT_LABELS = {
  published: "Published",
  mint: "Bought new",
  transfer: "Transferred",
  listed: "Listed for resale",
  cancelled: "Offer withdrawn",
  expired: "Offer expired",
  sale: "Resold",
};

export function ReleaseDetailModal({ releaseId, onClose, onPlaySong, viewerEmail }) {
  React.useEffect(() => {
    window.addEventListener("sc22-open-profile", onClose);
    return () => window.removeEventListener("sc22-open-profile", onClose);
  }, [onClose]);
  const config = useNftConfig();
  const holdings = useHoldings();
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState("");
  const [buying, setBuying] = React.useState(false);
  const [buyListing, setBuyListing] = React.useState(null);

  const load = React.useCallback(async () => {
    try {
      setData(await api(`/api/nft/releases/${encodeURIComponent(releaseId)}`));
    } catch (e) {
      setError(e?.message || "Could not load the release.");
    }
  }, [releaseId]);

  React.useEffect(() => {
    void load();
    window.addEventListener("refresh-market", load);
    return () => window.removeEventListener("refresh-market", load);
  }, [load]);

  const r = data?.release;
  const owns = Boolean(r && holdings.owned.some((o) => o.releaseId === r.releaseId));
  const isArtist = Boolean(r && r.artistEmail === viewerEmail);
  const soldOut = r && r.available === 0;
  const explorer = config?.explorer;

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard releaseDetailCard" onClick={(e) => e.stopPropagation()}>
          {error ? <div className="error">{error}</div> : null}
          {!r ? (
            <div className="emptyState">Loading…</div>
          ) : (
            <>
              <div className="releaseHeader">
                <Cover fileId={r.artworkFileId} className="marketCoverLarge" />
                <div className="releaseHeaderText">
                  <div className="marketCardType">{r.type === "album" ? "Album" : "Single"}</div>
                  <div className="modalTitle">{r.title}</div>
                  <div className="marketCardArtist">
                    <UserLink email={r.artistEmail} label={`@${r.artistName}`} />
                  </div>
                  {r.description ? <div className="releaseDescription">{r.description}</div> : null}
                  <div className="releaseFacts">
                    <span>{priceLabel(r)}</span>
                    <span>{editionCountLabel(r)}</span>
                    <span>{r.maxSupply ? `edition of ${r.maxSupply}` : "open edition"}</span>
                    <span>{(r.royaltyBps || 0) / 100}% resale royalty</span>
                    <span>Token #{r.tokenId}</span>
                  </div>
                  <div className="releaseActions">
                    {owns ? (
                      <span className="ownedCopyBadge">✓ In your collection</span>
                    ) : isArtist ? (
                      <span className="copiesMuted">Your release</span>
                    ) : (
                      <button
                        type="button"
                        className="primaryButton"
                        disabled={soldOut || !r.active}
                        onClick={() => setBuying(true)}
                      >
                        {soldOut ? "Sold out" : `Buy new copy · ${formatPln(r.pricePln)}`}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="copiesSubTitle">Tracklist</div>
              <ol className="trackList">
                {r.tracks.map((t, i) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      className="trackPlayButton"
                      onClick={() => onPlaySong?.(trackToSong(t, r), { toggle: true })}
                      aria-label={`Play ${t.title}`}
                    >
                      ▶
                    </button>
                    <span className="trackNumber">{i + 1}.</span>
                    <span className="trackTitle">{t.title}</span>
                    {t.durationSec ? <span className="copiesMuted">{formatDuration(t.durationSec)}</span> : null}
                    <AddToQueueButton song={trackToSong(t, r)} />
                  </li>
                ))}
              </ol>
              {!owns && !isArtist ? (
                <div className="copiesMuted">Without a copy you hear a 30-second preview of each track.</div>
              ) : null}

              <div className="copiesSubTitle">Resale offers</div>
              {data.listings.length ? (
                <ul className="copiesList">
                  {data.listings.map((l) => (
                    <li key={l.listingId}>
                      <span>
                        <UserLink email={l.sellerEmail} label={`@${l.sellerName}`} /> · {priceLabel(l)}
                      </span>
                      <span className="copiesMuted">{expiresLabel(l.expiresAt)}</span>
                      {l.sellerEmail === viewerEmail ? (
                        <span className="copiesMuted">Your offer</span>
                      ) : (
                        <button
                          type="button"
                          className="secondaryButton copiesSmallButton"
                          onClick={() => setBuyListing({ ...l, release: r })}
                        >
                          Buy
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="copiesMuted">No resale offers.</div>
              )}

              <div className="copiesSubTitle">Ownership history</div>
              <HistoryList history={data.history} explorer={config?.mode === "chain" ? explorer : null} />
            </>
          )}
          <div className="modalActions">
            <button type="button" className="secondaryButton" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
      {buying && r ? (
        <PurchaseModal
          song={{ title: r.title, ownerName: r.artistName, edition: r }}
          onClose={() => setBuying(false)}
          onPurchased={() => void load()}
        />
      ) : null}
      {buyListing ? <ResaleBuyModal listing={buyListing} onClose={() => setBuyListing(null)} /> : null}
    </ModalPortal>
  );
}

function formatDuration(sec) {
  const s = Math.round(Number(sec) || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// A @name that opens the user's profile (App listens for "sc22-open-profile").
export function openProfile(email) {
  if (email) window.dispatchEvent(new CustomEvent("sc22-open-profile", { detail: { email } }));
}

function UserLink({ email, label }) {
  const text = label || "?";
  if (!email) return <span>{text}</span>;
  return (
    <button
      type="button"
      className="userLink"
      onClick={(e) => {
        e.stopPropagation();
        openProfile(email);
      }}
    >
      {text}
    </button>
  );
}

function HistoryList({ history, explorer }) {
  if (!history?.length) return <div className="copiesMuted">No activity yet.</div>;
  return (
    <ul className="historyList">
      {history.map((h, i) => (
        <li key={`${h.at}-${i}`}>
          <span className="historyType">{EVENT_LABELS[h.type] || h.type}</span>
          <span className="historyWho">
            {h.type === "published" ? (
              <>
                by <UserLink email={h.toEmail} label={h.to || "artist"} />
              </>
            ) : h.type === "listed" || h.type === "cancelled" || h.type === "expired" ? (
              <>
                by <UserLink email={h.fromEmail} label={h.from} />
              </>
            ) : (
              <>
                <UserLink email={h.fromEmail} label={h.from} /> → <UserLink email={h.toEmail} label={h.to} />
              </>
            )}
          </span>
          {h.pricePln != null || h.priceEth ? <span className="historyPrice">{priceLabel(h)}</span> : null}
          <span className="copiesMuted">{new Date(h.at).toLocaleString()}</span>
          {explorer && h.txHash ? (
            <a href={`${explorer}/tx/${h.txHash}`} target="_blank" rel="noreferrer" className="historyTx">
              tx
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Buying a resale offer

function ResaleBuyModal({ listing, onClose }) {
  const config = useNftConfig();
  const { wallet, walletType, balanceEth } = useHoldings();
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [done, setDone] = React.useState(false);
  const release = listing.release || {};
  const chain = config?.mode === "chain";

  async function run(method) {
    setError("");
    setBusy(method);
    try {
      if (method === "crypto") {
        const { client, account, chain: ch } = await connectWallet(config.chainId);
        if (!sameAddress(account, wallet)) throw new Error("Switch to the wallet linked to your account.");
        const hash = await client.writeContract({
          account,
          chain: ch,
          address: config.contractAddress,
          abi: musicEditionsAbi,
          functionName: "buyListing",
          args: [BigInt(listing.listingId.replace(/^chain-/, ""))],
          value: parseEther(listing.priceEth),
        });
        await api("/api/nft/listings/buy", { method: "POST", body: { listingId: listing.listingId, method, txHash: hash } });
      } else {
        const out = await api("/api/nft/listings/buy", {
          method: "POST",
          body: { listingId: listing.listingId, method, acceptTerms: accepted },
        });
        if (out.status === "redirect" && out.url) {
          window.location.assign(out.url);
          return;
        }
      }
      setDone(true);
      emitNftRefresh();
    } catch (e) {
      setError(e?.shortMessage || e?.message || "Purchase failed.");
    } finally {
      setBusy("");
    }
  }

  const royaltyPct = (release.royaltyBps || 0) / 100;
  const sellerPct = 100 - royaltyPct - RESALE_FEE_PCT;
  const needsWallet = chain && !wallet;

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard purchaseCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">{done ? "It's yours" : "Buy a collector copy"}</div>
          <div className="purchaseSong">
            <div className="purchaseSongTitle">{release.title}</div>
            <div className="purchaseSongMeta">
              by @{release.artistName} · sold by @{listing.sellerName}
            </div>
            <div className="purchasePrice">{priceLabel(listing)}</div>
          </div>
          {done ? (
            <div className="purchaseNote">The copy is now in your collection with full access.</div>
          ) : (
            <>
              <ul className="purchasePerks">
                <li>
                  {sellerPct}% goes to the seller, {royaltyPct}% to the artist, {RESALE_FEE_PCT}% to the platform
                </li>
                <li>The seller loses access; you get full-length streaming</li>
              </ul>
              {needsWallet ? <div className="error">Link a wallet in Account → Wallet first.</div> : null}
              <label className="purchaseConsent">
                <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                <span>
                  I want access right away and understand that I lose the 14-day right to withdraw once the copy is
                  delivered.
                </span>
              </label>
              {error ? <div className="error">{error}</div> : null}
              <div className="purchaseMethods">
                {config?.cardPayments && listing.pricePln != null ? (
                  <button
                    type="button"
                    className="primaryButton"
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run("card")}
                  >
                    {busy === "card" ? "Opening checkout…" : `Pay ${formatPln(listing.pricePln)} by card`}
                  </button>
                ) : null}
                {chain && listing.priceEth ? (
                  <button
                    type="button"
                    className="secondaryButton"
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run(walletType === "embedded" ? "wallet" : "crypto")}
                  >
                    {busy
                      ? "Paying…"
                      : walletType === "embedded"
                        ? `Pay ${listing.priceEth} ETH from my wallet${balanceEth !== null ? ` (balance ${Number(balanceEth).toFixed(4)})` : ""}`
                        : `Pay ${listing.priceEth} ETH`}
                  </button>
                ) : null}
                {config?.demoPurchases && listing.pricePln != null ? (
                  <button
                    type="button"
                    className={config?.cardPayments ? "secondaryButton" : "primaryButton"}
                    disabled={!accepted || Boolean(busy) || needsWallet}
                    onClick={() => void run("demo")}
                  >
                    {busy === "demo" ? "Buying…" : "Buy (test mode, free)"}
                  </button>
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
// My Collection

// Segmented switch you can tap or slide: press anywhere on it and move sideways –
// the white pill follows your finger (All → Albums → Singles); let go to choose.
export function SwipeSwitch({
  options,
  value,
  onChange,
  label,
  className = "collectionKinds",
  buttonClassName = "collectionKind",
  pillClassName = "",
  role = "radio",
}) {
  const rootRef = React.useRef(null);
  const btnRefs = React.useRef([]);
  const drag = React.useRef(null);
  const [preview, setPreview] = React.useState(null);
  const [pill, setPill] = React.useState(null);
  const shown = preview ?? value;

  const measure = React.useCallback(() => {
    const i = options.findIndex(([v]) => v === shown);
    const el = btnRefs.current[i];
    if (el) setPill({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  }, [options, shown]);
  React.useLayoutEffect(measure, [measure]);
  React.useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (rootRef.current) ro.observe(rootRef.current);
    return () => ro.disconnect();
  }, [measure]);

  const valueAt = (clientX) => {
    let best = options[0][0];
    let bestDist = Infinity;
    btnRefs.current.forEach((el, i) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      const d = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      if (d < bestDist) {
        bestDist = d;
        best = options[i][0];
      }
    });
    return best;
  };

  return (
    <div
      ref={rootRef}
      className={`${className} swipeSwitch${preview != null ? " isDragging" : ""}`}
      role={role === "tab" ? "tablist" : "radiogroup"}
      aria-label={label}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        drag.current = { id: e.pointerId, x: e.clientX, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        if (!d.moved && Math.abs(e.clientX - d.x) < 8) return;
        if (!d.moved) {
          d.moved = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }
        setPreview(valueAt(e.clientX));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (d?.moved) {
          const v = valueAt(e.clientX);
          setPreview(null);
          if (v !== value) onChange(v);
          // the click that follows a slide must not undo it
          rootRef.current.dataset.justSlid = "1";
          window.setTimeout(() => delete rootRef.current?.dataset.justSlid, 0);
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        setPreview(null);
      }}
    >
      {pill ? (
        <span
          className={`swipeSwitchPill ${pillClassName}`}
          aria-hidden="true"
          style={{ transform: `translateX(${pill.x}px)`, top: pill.y, width: pill.w, height: pill.h }}
        />
      ) : null}
      {options.map(([v, text], i) => (
        <button
          key={v}
          ref={(el) => (btnRefs.current[i] = el)}
          type="button"
          role={role}
          {...(role === "tab" ? { "aria-selected": value === v } : { "aria-checked": value === v })}
          className={`${buttonClassName} ${shown === v ? "isActive" : ""}`}
          onClick={(e) => {
            if (e.currentTarget.parentElement?.dataset.justSlid) return;
            onChange(v);
          }}
          onKeyDown={(e) => {
            const idx = options.findIndex(([o]) => o === value);
            if (e.key === "ArrowRight" && idx < options.length - 1) onChange(options[idx + 1][0]);
            if (e.key === "ArrowLeft" && idx > 0) onChange(options[idx - 1][0]);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function MyCollection({ onPlaySong, viewerEmail }) {
  const holdings = useHoldings();
  const [openId, setOpenId] = React.useState(null);
  const [transferItem, setTransferItem] = React.useState(null);
  const [sellItem, setSellItem] = React.useState(null);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const owned = holdings.collection.filter((r) => r.amount > 0);
  const [query, setQuery] = React.useState("");
  const [artist, setArtist] = React.useState("");
  const [kind, setKind] = React.useState("all");

  const artists = React.useMemo(
    () => [...new Set(owned.map((r) => r.artistName).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [owned],
  );
  const q = query.trim().toLowerCase();
  const shown = owned.filter((r) => {
    if (artist && r.artistName !== artist) return false;
    if (kind === "album" && r.type !== "album") return false;
    if (kind === "single" && r.type === "album") return false;
    if (!q) return true;
    const haystack = [r.title, r.artistName, ...(r.tracks || []).map((t) => t.title)].join(" ").toLowerCase();
    return haystack.includes(q);
  });
  const filtering = Boolean(q || artist || kind !== "all");

  async function cancel(listingId) {
    setError("");
    setBusy(listingId);
    try {
      await api("/api/nft/listings/cancel", { method: "POST", body: { listingId } });
      emitNftRefresh();
    } catch (e) {
      setError(e?.message || "Could not withdraw the offer.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="bottomSection homeMainSection">
      <div className="sectionTitleRow">
        <div className="sectionTitle">My collection</div>
      </div>
      {error ? <div className="error">{error}</div> : null}
      {!holdings.loaded ? <div className="emptyState">Loading…</div> : null}
      {holdings.loaded && !owned.length && !holdings.listings.length ? (
        <div className="emptyState">No copies yet. Open the Market tab to start collecting.</div>
      ) : null}
      {owned.length ? (
        <div className="collectionFilters">
          <div className="collectionSearch">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.5" y2="16.5" />
            </svg>
            <input
              type="search"
              placeholder="Search titles, artists, tracks"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search your collection"
            />
          </div>
          <select value={artist} onChange={(e) => setArtist(e.target.value)} aria-label="Filter by artist">
            <option value="">All artists</option>
            {artists.map((a) => (
              <option key={a} value={a}>
                @{a}
              </option>
            ))}
          </select>
          <SwipeSwitch
            label="Filter by type"
            value={kind}
            onChange={setKind}
            options={[
              ["all", "All"],
              ["album", "Albums"],
              ["single", "Singles"],
            ]}
          />
        </div>
      ) : null}
      {owned.length && filtering ? (
        <div className="collectionCount">
          {shown.length} of {owned.length}
          <button
            type="button"
            className="userLink"
            onClick={() => {
              setQuery("");
              setArtist("");
              setKind("all");
            }}
          >
            Clear filters
          </button>
        </div>
      ) : null}
      {owned.length && !shown.length ? <div className="emptyState">Nothing in your collection matches.</div> : null}
      <div className="marketGrid collectionGrid">
        {shown.map((r) => (
          <div
            key={r.releaseId}
            className="marketCard collectionCard"
            role="button"
            tabIndex={0}
            aria-label={`Play ${r.title}`}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (r.tracks?.[0]) onPlaySong(trackToSong(r.tracks[0], r), { toggle: true });
              }
            }}
            {...withSongHold(
              { onClick: () => r.tracks?.[0] && onPlaySong(trackToSong(r.tracks[0], r), { toggle: true }) },
              () => ({
                title: r.title,
                songs: (r.tracks || []).map((t) => trackToSong(t, r)),
                onDetails: () => setOpenId(r.releaseId),
                album: r.type === "album",
              }),
            )}
          >
            <div className="marketCardCoverWrap">
              <Cover fileId={r.artworkFileId} />
              <MarketInfoButton title={r.title} onOpen={() => setOpenId(r.releaseId)} />
              {r.amount > 1 ? <span className="collectionCopies">×{r.amount}</span> : null}
            </div>
            <div className="marketCardBody">
              <div className="marketCardType">
                {r.type === "album" ? `Album · ${r.tracks?.length || 0} tracks` : "Single"}
              </div>
              <div className="marketCardTitle">{r.title}</div>
              <div className="marketCardArtist">@{r.artistName}</div>
            </div>
            <div className="collectionCardActions">
              <button
                type="button"
                className="secondaryButton copiesSmallButton"
                onClick={(e) => {
                  e.stopPropagation();
                  setTransferItem(r);
                }}
              >
                Transfer
              </button>
              <button
                type="button"
                className="secondaryButton copiesSmallButton"
                onClick={(e) => {
                  e.stopPropagation();
                  setSellItem(r);
                }}
              >
                Sell
              </button>
            </div>
          </div>
        ))}
      </div>

      {holdings.listings.length ? (
        <>
          <div className="songAreaSubTitle">On sale (in escrow)</div>
          <ul className="copiesList">
            {holdings.listings.map((l) => (
              <li key={l.listingId}>
                <span>
                  {l.release?.title} · {priceLabel(l)}
                </span>
                <span className="copiesMuted">{expiresLabel(l.expiresAt)}</span>
                <button
                  type="button"
                  className="secondaryButton copiesSmallButton"
                  disabled={busy === l.listingId}
                  onClick={() => void cancel(l.listingId)}
                >
                  {busy === l.listingId ? "Withdrawing…" : "Withdraw offer"}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {openId ? (
        <ReleaseDetailModal
          releaseId={openId}
          viewerEmail={viewerEmail}
          onPlaySong={onPlaySong}
          onClose={() => setOpenId(null)}
        />
      ) : null}
      {transferItem ? <TransferModal item={transferItem} onClose={() => setTransferItem(null)} /> : null}
      {sellItem ? <SellModal item={sellItem} onClose={() => setSellItem(null)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Transfer to another SC22 user

function TransferModal({ item, onClose }) {
  const config = useNftConfig();
  const { wallet, walletType } = useHoldings();
  const [to, setTo] = React.useState("");
  const [recipient, setRecipient] = React.useState(null);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [done, setDone] = React.useState("");

  async function check(e) {
    e?.preventDefault();
    setError("");
    setRecipient(null);
    const address = to.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      setError("That isn't a wallet address. It starts with 0x and has 42 characters.");
      return;
    }
    setBusy("check");
    try {
      const r = await api(`/api/nft/recipient?q=${encodeURIComponent(address)}`);
      if (!r.ready) throw new Error(`@${r.name} hasn't set up a wallet yet.`);
      setRecipient(r);
    } catch (err) {
      setError(err?.message || "Recipient not found.");
    } finally {
      setBusy("");
    }
  }

  async function send() {
    setError("");
    setBusy("send");
    try {
      if (config?.mode === "chain" && walletType !== "embedded") {
        const { client, account, chain } = await connectWallet(config.chainId);
        if (!sameAddress(account, wallet)) throw new Error("Switch to the wallet linked to your account.");
        const hash = await client.writeContract({
          account,
          chain,
          address: config.contractAddress,
          abi: musicEditionsAbi,
          functionName: "safeTransferFrom",
          args: [account, recipient.wallet, BigInt(item.tokenId), 1n, "0x"],
        });
        await api("/api/nft/sync", { method: "POST", body: { txHash: hash } });
      } else {
        await api("/api/nft/transfer", { method: "POST", body: { releaseId: item.releaseId, to: to.trim() } });
      }
      setDone(recipient.name);
      emitNftRefresh();
    } catch (err) {
      setError(err?.shortMessage || err?.message || "Transfer failed.");
    } finally {
      setBusy("");
    }
  }

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard purchaseCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">Transfer “{item.title}”</div>
          {done ? (
            <div className="purchaseNote">Sent to @{done}. The copy is now in their collection.</div>
          ) : (
            <>
              <div className="purchaseNote">
                Paste the wallet address of an SC22 user. They can copy it from the wallet button in the top-left
                corner. You lose access to the music once it&apos;s sent.
              </div>
              <form className="form" onSubmit={check}>
                <label className="field">
                  <div className="fieldLabel">Recipient wallet address</div>
                  <input
                    className="walletAddressInput"
                    value={to}
                    placeholder="0x…"
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => {
                      setTo(e.target.value);
                      setRecipient(null);
                      setError("");
                    }}
                  />
                </label>
                {!recipient ? (
                  <button className="secondaryButton" disabled={!to.trim() || busy === "check"}>
                    {busy === "check" ? "Checking…" : "Check address"}
                  </button>
                ) : null}
              </form>
              {recipient ? (
                <div className="exportKeyBox">
                  <div>
                    Send 1 copy to <code className="walletAddressFull">{recipient.wallet}</code>
                    <div className="copiesMuted">This wallet belongs to @{recipient.name}.</div>
                  </div>
                  <button type="button" className="primaryButton" disabled={busy === "send"} onClick={() => void send()}>
                    {busy === "send" ? "Sending…" : "Confirm transfer"}
                  </button>
                </div>
              ) : null}
              {error ? <div className="error">{error}</div> : null}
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
// List a copy for resale (escrow)

function SellModal({ item, onClose }) {
  const config = useNftConfig();
  const { wallet, walletType } = useHoldings();
  const chain = config?.mode === "chain";
  const [pricePln, setPricePln] = React.useState(String(item.pricePln || 20));
  const [priceEth, setPriceEth] = React.useState(item.priceEth || "");
  const [days, setDays] = React.useState("7");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [done, setDone] = React.useState(false);

  const price = Number(String(pricePln).replace(",", ".")) || 0;
  const royaltyPct = (item.royaltyBps || 0) / 100;
  const sellerGets = Math.round(price * (100 - royaltyPct - RESALE_FEE_PCT)) / 100;

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const body = { releaseId: item.releaseId, pricePln: price, priceEth: chain ? priceEth : undefined, days: Number(days) };
      if (chain && walletType !== "embedded") {
        const { client, account, chain: ch } = await connectWallet(config.chainId);
        if (!sameAddress(account, wallet)) throw new Error("Switch to the wallet linked to your account.");
        const expiresAt = BigInt(Math.floor(Date.now() / 1000) + Number(days) * 86_400);
        const hash = await client.writeContract({
          account,
          chain: ch,
          address: config.contractAddress,
          abi: musicEditionsAbi,
          functionName: "list",
          args: [BigInt(item.tokenId), priceEth ? parseEther(priceEth) : 0n, expiresAt],
        });
        await api("/api/nft/sync", { method: "POST", body: { txHash: hash, pricePln: price } });
      } else {
        await api("/api/nft/listings", { method: "POST", body });
      }
      setDone(true);
      emitNftRefresh();
    } catch (err) {
      setError(err?.shortMessage || err?.message || "Could not list the copy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard purchaseCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">Sell “{item.title}”</div>
          {done ? (
            <div className="purchaseNote">
              Your copy is in escrow and listed on the Resale market. Withdraw the offer any time before it sells.
            </div>
          ) : (
            <form className="form" onSubmit={onSubmit}>
              <div className="purchaseNote">
                The copy is locked in escrow while the offer runs; you can&apos;t play it or transfer it until it
                sells or you withdraw the offer.
              </div>
              <label className="field">
                <div className="fieldLabel">Price (zł, card payments)</div>
                <input inputMode="decimal" value={pricePln} onChange={(e) => setPricePln(e.target.value)} />
              </label>
              {chain ? (
                <label className="field">
                  <div className="fieldLabel">Price in ETH (optional, crypto payments)</div>
                  <input inputMode="decimal" placeholder="0.01" value={priceEth} onChange={(e) => setPriceEth(e.target.value)} />
                </label>
              ) : null}
              <label className="field">
                <div className="fieldLabel">Offer runs for</div>
                <select value={days} onChange={(e) => setDays(e.target.value)}>
                  {[1, 3, 7, 14, 30, 90].map((d) => (
                    <option key={d} value={d}>
                      {d} {d === 1 ? "day" : "days"}
                    </option>
                  ))}
                </select>
              </label>
              <div className="copiesMuted">
                You get {formatPln(sellerGets)} · artist royalty {royaltyPct}% · platform {RESALE_FEE_PCT}%
              </div>
              {error ? <div className="error">{error}</div> : null}
              <button className="primaryButton" disabled={busy || price < 2}>
                {busy ? "Listing…" : "List for sale"}
              </button>
            </form>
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
// Artist Studio: release an album

export function ReleaseAlbumButton({ email }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" className="secondaryButton copiesSmallButton" onClick={() => setOpen(true)}>
        Release an album
      </button>
      {open ? <AlbumModal email={email} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AlbumModal({ email, onClose }) {
  const config = useNftConfig();
  const chain = config?.mode === "chain";
  const [songs, setSongs] = React.useState([]);
  const [picked, setPicked] = React.useState([]);
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [pricePln, setPricePln] = React.useState("39");
  const [priceEth, setPriceEth] = React.useState("");
  const [maxSupply, setMaxSupply] = React.useState("100");
  const [royalty, setRoyalty] = React.useState("5");
  const [rights, setRights] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    fetch(`${API_BASE}/api/songs?email=${encodeURIComponent(email)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => setSongs(Array.isArray(list) ? list : []))
      .catch(() => setSongs([]));
  }, [email]);

  function toggle(id) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/api/nft/releases", {
        method: "POST",
        body: {
          type: "album",
          songIds: picked,
          title: title.trim(),
          description: description.trim(),
          pricePln: Number(String(pricePln).replace(",", ".")),
          priceEth: chain ? priceEth : undefined,
          maxSupply: Number(maxSupply || 0),
          royaltyBps: Math.round(Number(String(royalty).replace(",", ".")) * 100),
          acceptTerms: rights,
        },
      });
      emitNftRefresh();
      onClose();
    } catch (err) {
      setError(err?.message || "Could not release the album.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalPortal>
      <div className="modalBackdrop" onClick={onClose}>
        <div className="modalCard purchaseCard" onClick={(e) => e.stopPropagation()}>
          <div className="modalTitle">Release an album</div>
          <form className="form" onSubmit={onSubmit}>
            <label className="field">
              <div className="fieldLabel">Album title</div>
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="field">
              <div className="fieldLabel">Description</div>
              <textarea rows={2} className="signatureInput" value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <div className="fieldLabel">Tracklist (in this order)</div>
            {songs.length ? (
              <ul className="albumPickList">
                {songs.map((s) => (
                  <li key={s.id}>
                    <label className="purchaseConsent">
                      <input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} />
                      <span>
                        {picked.includes(s.id) ? `${picked.indexOf(s.id) + 1}. ` : ""}
                        {s.title}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="copiesMuted">Upload songs first.</div>
            )}
            <div className="albumFieldsRow">
              <label className="field">
                <div className="fieldLabel">Price (zł)</div>
                <input inputMode="decimal" value={pricePln} onChange={(e) => setPricePln(e.target.value)} />
              </label>
              {chain ? (
                <label className="field">
                  <div className="fieldLabel">Price (ETH)</div>
                  <input inputMode="decimal" placeholder="0.02" value={priceEth} onChange={(e) => setPriceEth(e.target.value)} />
                </label>
              ) : null}
              <label className="field">
                <div className="fieldLabel">Copies (0 = unlimited)</div>
                <input inputMode="numeric" value={maxSupply} onChange={(e) => setMaxSupply(e.target.value)} />
              </label>
              <label className="field">
                <div className="fieldLabel">Resale royalty %</div>
                <input inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} />
              </label>
            </div>
            <label className="purchaseConsent">
              <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
              <span>
                I accept the publishing terms and music licence and confirm I hold the rights to every track. Buyers
                get a personal listening licence, not the copyright.
              </span>
            </label>
            {error ? <div className="error">{error}</div> : null}
            <button className="primaryButton" disabled={busy || picked.length < 2 || !title.trim() || !rights}>
              {busy ? "Publishing…" : `Publish album (${picked.length} tracks)`}
            </button>
          </form>
          <div className="modalActions">
            <button type="button" className="secondaryButton" onClick={onClose}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

// ---------------------------------------------------------------------------
// Notifications bell (top bar): copies sold, resold, received.

function timeAgo(iso) {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(iso).toLocaleDateString();
}

function notificationText(n) {
  const who = n.actorName ? `@${n.actorName}` : "Someone";
  const what = `“${n.releaseTitle}”`;
  const price = n.pricePln != null ? formatPln(n.pricePln) : n.priceEth ? `${n.priceEth} ETH` : "";
  if (n.kind === "sold") return { icon: "💿", title: "Copy sold", body: `${who} bought a copy of ${what}${price ? ` for ${price}` : ""}.` };
  if (n.kind === "resold") {
    const net = n.pricePln != null ? ` You get ${formatPln(Math.round(n.pricePln * 92.5) / 100)}.` : n.sellerEth ? ` You get ${n.sellerEth} ETH.` : "";
    return { icon: "💸", title: "Resale completed", body: `${who} bought your copy of ${what}${price ? ` for ${price}` : ""}.${net}` };
  }
  return { icon: "🎁", title: "Copy received", body: `${who} sent you a copy of ${what}.` };
}

const BellIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
    <path d="M10.3 20a1.94 1.94 0 0 0 3.4 0" />
  </svg>
);

export function NotificationBell() {
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState({ items: [], unread: 0, loaded: false });
  const [detailId, setDetailId] = React.useState(null);
  const rootRef = React.useRef(null);
  const loggedIn = isLoggedIn();

  const load = React.useCallback(async () => {
    if (!isLoggedIn()) return;
    try {
      const d = await api("/api/nft/notifications");
      setData({ items: d.items || [], unread: d.unread || 0, loaded: true });
    } catch {
      setData((x) => ({ ...x, loaded: true }));
    }
  }, []);

  React.useEffect(() => {
    if (!loggedIn) return undefined;
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30000);
    const events = ["refresh-holdings", "refresh-market", "focus"];
    events.forEach((e) => window.addEventListener(e, load));
    return () => {
      clearInterval(t);
      events.forEach((e) => window.removeEventListener(e, load));
    };
  }, [loggedIn, load]);

  React.useEffect(() => {
    if (!open) return undefined;
    function onDown(e) {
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

  async function markRead(ids) {
    setData((d) => ({
      ...d,
      unread: ids ? Math.max(0, d.unread - d.items.filter((n) => ids.includes(n.id) && !n.read).length) : 0,
      items: d.items.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)),
    }));
    try {
      await api("/api/nft/notifications/read", { method: "POST", body: ids ? { ids } : {} });
    } catch {
      void load();
    }
  }

  function openItem(n) {
    if (!n.read) void markRead([n.id]);
    if (n.releaseId) {
      setDetailId(n.releaseId);
      setOpen(false);
    }
  }

  return (
    <div className="notifBell" ref={rootRef}>
      <button
        type="button"
        className={`topNavTab topNavIconButton notifBellButton ${open ? "topNavTabActive" : ""}`}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={data.unread ? `Notifications, ${data.unread} unread` : "Notifications"}
      >
        <BellIcon />
        {data.unread ? <span className="notifBadge">{data.unread > 9 ? "9+" : data.unread}</span> : null}
      </button>
      {open ? (
        <div className="notifMenu" role="dialog" aria-label="Notifications">
          <div className="notifHeader">
            <span className="notifHeading">Notifications</span>
            {data.unread ? (
              <button type="button" className="userLink" onClick={() => void markRead(null)}>
                Mark all read
              </button>
            ) : null}
          </div>
          {!data.loaded ? <div className="notifEmpty">Loading…</div> : null}
          {data.loaded && !data.items.length ? (
            <div className="notifEmpty">
              Nothing yet. You&apos;ll see sales of your copies and copies sent to you here.
            </div>
          ) : null}
          <ul className="notifList">
            {data.items.map((n) => {
              const t = notificationText(n);
              return (
                <li key={n.id}>
                  <button type="button" className={`notifItem ${n.read ? "" : "isUnread"}`} onClick={() => openItem(n)}>
                    <span className="notifThumb" aria-hidden="true">
                      {n.artworkFileId ? <img src={artworkUrl(n.artworkFileId)} alt="" /> : <span>{t.icon}</span>}
                      <span className="notifKind">{t.icon}</span>
                    </span>
                    <span className="notifText">
                      <span className="notifTitle">{t.title}</span>
                      <span className="notifBody">{t.body}</span>
                      <span className="notifTime">{timeAgo(n.at)}</span>
                    </span>
                    {n.read ? null : <span className="notifDot" aria-label="unread" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {detailId ? (
        <ReleaseDetailModal releaseId={detailId} viewerEmail={sessionEmail()} onClose={() => setDetailId(null)} />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Profile: the copies a user collects (public, like the ownership history).

export function useProfileCollection(email) {
  const [state, setState] = React.useState({ items: [], loading: true, error: "" });
  React.useEffect(() => {
    if (!email) return undefined;
    let alive = true;
    async function load() {
      try {
        const d = await api(`/api/nft/collection?email=${encodeURIComponent(email)}`);
        if (alive) setState({ items: d.items || [], loading: false, error: "" });
      } catch (e) {
        if (alive) setState({ items: [], loading: false, error: e?.message || "Could not load the collection." });
      }
    }
    setState((x) => ({ ...x, loading: true }));
    void load();
    window.addEventListener("refresh-holdings", load);
    return () => {
      alive = false;
      window.removeEventListener("refresh-holdings", load);
    };
  }, [email]);
  return state;
}

export function ProfileCollection({ data, isOwner, viewerEmail, onPlaySong }) {
  const [openId, setOpenId] = React.useState(null);
  const { items, loading, error } = data;
  return (
    <>
      <div className="profileCollection">
        {loading ? <div className="emptyState">Loading collection…</div> : null}
        {!loading && error ? <div className="emptyState">{error}</div> : null}
        {!loading && !error && !items.length ? (
          <div className="emptyState">
            {isOwner ? "You don't own any copies yet. Find music in the Market." : "No copies collected yet."}
          </div>
        ) : null}
        {!loading && items.length ? (
          <ul className="profileCollectionGrid">
            {items.map((r) => (
              <li key={r.releaseId}>
                <button type="button" className="profileCollectionItem" onClick={() => setOpenId(r.releaseId)}>
                  <span className="profileCollectionCover">
                    {r.artworkFileId ? <img src={artworkUrl(r.artworkFileId)} alt="" /> : <span aria-hidden="true">♪</span>}
                    {r.type === "album" ? <span className="profileCollectionBadge">Album · {r.tracks?.length || 0}</span> : null}
                  </span>
                  <span className="profileCollectionTitle">{r.title}</span>
                  <span className="profileCollectionArtist">@{r.artistName}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {openId ? (
        <ReleaseDetailModal
          releaseId={openId}
          viewerEmail={viewerEmail}
          onPlaySong={onPlaySong}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Song details: tapping a song anywhere opens its release page (tracks, price,
// offers, history). App renders the modal; rows just call openSongDetails(song).

export function openSongDetails(song) {
  if (!song?.id && !song?.edition?.releaseId) return;
  window.dispatchEvent(
    new CustomEvent("sc22-open-release", { detail: { releaseId: song.edition?.releaseId || null, songId: song.id || null } }),
  );
}

export function SongDetailsHost({ viewerEmail, onPlaySong }) {
  const [target, setTarget] = React.useState(null);
  React.useEffect(() => {
    async function onOpen(e) {
      const { releaseId, songId } = e.detail || {};
      if (releaseId) {
        setTarget({ releaseId, songId });
        return;
      }
      try {
        const d = await api(`/api/nft/song-release/${encodeURIComponent(songId)}`);
        setTarget(d.releaseId ? { releaseId: d.releaseId, songId } : { missing: true });
      } catch {
        setTarget({ missing: true });
      }
    }
    window.addEventListener("sc22-open-release", onOpen);
    return () => window.removeEventListener("sc22-open-release", onOpen);
  }, []);
  if (!target) return null;
  if (target.missing) {
    return (
      <ModalPortal>
        <div className="modalBackdrop" onClick={() => setTarget(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <div className="modalTitle">Song details</div>
            <div className="purchaseNote">This song isn&apos;t released as an NFT, so there are no details to show.</div>
            <div className="modalActions">
              <button type="button" className="secondaryButton" onClick={() => setTarget(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      </ModalPortal>
    );
  }
  return (
    <ReleaseDetailModal
      key={target.releaseId}
      releaseId={target.releaseId}
      viewerEmail={viewerEmail}
      onPlaySong={onPlaySong}
      onClose={() => setTarget(null)}
    />
  );
}

// The ⋯ button on the side of a song row: opens the song's info (release page).
export function SongInfoButton({ song }) {
  return (
    <button
      type="button"
      className="songInfoButton"
      aria-label={`Song info: ${song?.title || "song"}`}
      title="Song info"
      onClick={(e) => {
        e.stopPropagation();
        openSongDetails(song);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="5" cy="12" r="2" fill="currentColor" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
        <circle cx="19" cy="12" r="2" fill="currentColor" />
      </svg>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Queue: any song row can add to the queue; App owns the queue and handles the event.

export function addToQueue(song) {
  if (!song?.audioFileId) return;
  window.dispatchEvent(new CustomEvent("sc22-add-to-queue", { detail: { song } }));
}

export function AddToQueueButton({ song }) {
  return (
    <button
      type="button"
      className="songQueueButton"
      aria-label={`Add ${song?.title || "song"} to queue`}
      title="Add to queue"
      disabled={!song?.audioFileId}
      onClick={(e) => {
        e.stopPropagation();
        addToQueue(song);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <path d="M4 6h11M4 12h11M4 18h7M18 15v6M15 18h6" />
      </svg>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Hold a song (touch and hold ~0.5 s, or right-click with a mouse) to get a
// small menu: Add to queue / Song details. A hold never also plays the song.

const HOLD_MS = 480;
const HOLD_SLOP = 10;

// songs: one song or several (an album queues every track). onDetails is optional;
// by default the song's release page opens. queue: false hides "Add to queue" (Market).
export function openSongMenu({ title, songs, onDetails, queue = true, album = false }) {
  const list = (Array.isArray(songs) ? songs : [songs]).filter(Boolean);
  if (!list.length) return;
  window.dispatchEvent(
    new CustomEvent("sc22-song-menu", {
      detail: { title: title || list[0].title, songs: list, onDetails, queue, album },
    }),
  );
}

// Spread onto a clickable song row/card next to its onClick. Wraps onClick so a
// completed hold does not count as a tap.
const holdState = new WeakMap();

export function withSongHold(props, menu) {
  const stateOf = (el) => {
    let st = holdState.get(el);
    if (!st) {
      st = { timer: null, start: null, held: false };
      holdState.set(el, st);
    }
    return st;
  };
  const clear = (st) => {
    clearTimeout(st.timer);
    st.timer = null;
  };
  const fire = (st) => {
    clear(st);
    st.held = true;
    navigator.vibrate?.(12);
    openSongMenu(typeof menu === "function" ? menu() : menu);
  };
  return {
    ...props,
    "data-song-hold": "",
    onPointerDown: (e) => {
      props.onPointerDown?.(e);
      const st = stateOf(e.currentTarget);
      st.held = false;
      const inner = e.target.closest("button, a, input");
      if (e.button !== 0 || (inner && inner !== e.currentTarget)) return;
      st.start = { x: e.clientX, y: e.clientY };
      clear(st);
      st.timer = setTimeout(() => fire(st), HOLD_MS);
    },
    onPointerMove: (e) => {
      const st = stateOf(e.currentTarget);
      if (st.timer && st.start && Math.hypot(e.clientX - st.start.x, e.clientY - st.start.y) > HOLD_SLOP) clear(st);
    },
    onPointerUp: (e) => clear(stateOf(e.currentTarget)),
    onPointerCancel: (e) => clear(stateOf(e.currentTarget)),
    onPointerLeave: (e) => clear(stateOf(e.currentTarget)),
    onContextMenu: (e) => {
      const inner = e.target.closest("button, a, input");
      if (inner && inner !== e.currentTarget) return;
      e.preventDefault();
      const st = stateOf(e.currentTarget);
      if (st.held) return; // touch hold already opened it
      fire(st); // right-click, or a touch contextmenu that beat the timer
    },
    onClick: (e) => {
      const st = stateOf(e.currentTarget);
      if (st.held) {
        st.held = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      props.onClick?.(e);
    },
  };
}

export function SongHoldMenuHost() {
  const [menu, setMenu] = React.useState(null);
  React.useEffect(() => {
    const onMenu = (e) => setMenu(e.detail || null);
    window.addEventListener("sc22-song-menu", onMenu);
    return () => window.removeEventListener("sc22-song-menu", onMenu);
  }, []);
  React.useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e) => e.key === "Escape" && setMenu(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);
  if (!menu) return null;
  const playable = menu.songs.filter((s) => s?.audioFileId);
  const close = () => setMenu(null);
  return (
    <ModalPortal>
      <div className="modalBackdrop songHoldBackdrop" onClick={close}>
        <div
          className="modalCard songHoldMenu"
          role="menu"
          aria-label={`Options for ${menu.title}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="songHoldTitle">{menu.title}</div>
          {menu.queue === false ? null : (
            <button
              type="button"
              role="menuitem"
              className="songHoldItem"
              disabled={!playable.length}
              autoFocus
              onClick={() => {
                playable.forEach((s) => addToQueue(s));
                if (playable.length > 1) {
                  window.dispatchEvent(
                    new CustomEvent("sc22-toast", {
                      detail: {
                        text: `Added ${playable.length} songs to queue`,
                      },
                    }),
                  );
                }
                close();
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 6h11M4 12h11M4 18h7M18 15v6M15 18h6" />
              </svg>
              {playable.length > 1 ? `Add ${playable.length} songs to queue` : "Add to queue"}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="songHoldItem"
            autoFocus={menu.queue === false}
            onClick={() => {
              close();
              if (menu.onDetails) menu.onDetails();
              else openSongDetails(menu.songs[0]);
            }}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v6M12 7.5v.5" />
            </svg>
            {menu.album ? "Album details" : "Song details"}
          </button>
          <button type="button" className="songHoldCancel" onClick={close}>
            Cancel
          </button>
        </div>
      </div>
    </ModalPortal>
  );
}

// Short confirmation at the bottom ("Added to queue").
export function QueueToast() {
  const [toast, setToast] = React.useState(null);
  React.useEffect(() => {
    let timer;
    function onToast(e) {
      setToast({ text: e.detail?.text || "", key: Date.now() });
      clearTimeout(timer);
      timer = setTimeout(() => setToast(null), 2200);
    }
    window.addEventListener("sc22-toast", onToast);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("sc22-toast", onToast);
    };
  }, []);
  if (!toast) return null;
  return (
    <div key={toast.key} className="appToast" role="status" aria-live="polite">
      {toast.text}
    </div>
  );
}
