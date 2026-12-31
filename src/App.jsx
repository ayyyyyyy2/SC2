import React from "react";
import { createPortal } from "react-dom";
import {
  BuyCopyButton,
  CopiesPanel,
  PurchaseReturnBanner,
  SellCopiesButton,
  TopBarWalletButton,
  emitNftRefresh,
  useHoldings,
  ensureWalletReady,
  useNftConfig,
  useStreamSource,
  walletErrorText,
} from "./nft.jsx";
import { endPrivySession } from "./privy.jsx";
import {
  MarketPanel,
  MyCollection,
  NotificationBell,
  ProfileCollection,
  ReleaseAlbumButton,
  AddToQueueButton,
  QueueToast,
  SongDetailsHost,
  SongHoldMenuHost,
  withSongHold,
  SongInfoButton,
  openSongDetails,
  addToQueue,
  SwipeSwitch,
  useProfileCollection,
} from "./market.jsx";

// A song row plays the song on click / Enter; its ⋯ button (SongInfoButton) opens the song's info.
function songPlayRowProps(song, onPlay) {
  return withSongHold(songTapProps(song, onPlay), { songs: song });
}

function songTapProps(song, onPlay) {
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": `Play ${song?.title || "song"}`,
    onClick: onPlay,
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onPlay();
      }
    },
  };
}
import { Avatar3D, ComicAvatarEditor, avatarConfigFromUrl, defaultAvatarUrl } from "./comicAvatar.jsx";

// Renders children at document.body so a fixed-position overlay is not trapped
// inside an ancestor that establishes a containing block (transform, filter,
// backdrop-filter, etc.).
function ModalPortal({ children }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

const SESSION_STORAGE_KEY = "sc22.session.v1";
const AVATAR_STORAGE_PREFIX = "sc22.avatar.v1:";
const API_BASE =
  window.location.hostname === "localhost" && window.location.port !== "3003"
    ? "http://localhost:3003"
    : "";

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function isValidEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function buildUserFromEmail(email) {
  const local = String(email).split("@")[0] || "User";
  const name = local
    .replace(/[._-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const avatarUrl = getAvatarUrl(email);
  return { email, name: name || "User", avatarUrl };
}

function normalizeUser(user) {
  if (!user || typeof user !== "object") return null;
  const email = normalizeEmail(user.email || "");
  if (!email) return null;
  const base = buildUserFromEmail(email);
  return {
    ...base,
    ...user,
    email,
    name:
      typeof user.name === "string" && user.name.trim()
        ? user.name.trim()
        : base.name,
    avatarUrl: getAvatarUrl(email, user.avatarUrl),
  };
}

function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

async function readErrorMessage(res) {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const json = await res.json().catch(() => null);
    if (json && typeof json === "object" && typeof json.error === "string") return json.error;
  }
  const text = await res.text().catch(() => "");
  return text || "Request failed.";
}

async function requestDeleteSong({ email, songId }) {
  const res = await fetch(
    `${API_BASE}/api/songs?email=${encodeURIComponent(normalizeEmail(email))}&songId=${encodeURIComponent(songId)}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json().catch(() => ({ ok: true }));
}

function readSession() {
  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  if (!raw) return null;
  const parsed = safeJsonParse(raw);
  if (!parsed || typeof parsed !== "object") return null;
  if (!parsed.user || typeof parsed.user !== "object") return null;
  const user = normalizeUser(parsed.user);
  if (!user) return null;
  return { ...parsed, user };
}

function writeSession(session) {
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(SESSION_STORAGE_KEY);
  endPrivySession();
}

function avatarStorageKey(email) {
  return `${AVATAR_STORAGE_PREFIX}${normalizeEmail(email)}`;
}

// Avatars live in the database only. Older app versions kept a browser copy; drop it so a
// stale copy can never override what the account has saved.
function clearStoredAvatar(email) {
  try {
    if (email) localStorage.removeItem(avatarStorageKey(email));
  } catch {
    /* storage unavailable */
  }
}

// Photos are stored in the database with the account, so keep them small: a centred
// square, 512 px, JPEG (~30–80 KB). Also keeps uploads under Vercel's 4.5 MB limit.
async function shrinkAvatarImage(file, size = 512) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read that image."));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error("Could not read that image.");
    const out = Math.min(size, side);
    const canvas = document.createElement("canvas");
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, out, out);
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function getAvatarUrl(email, preferredAvatarUrl) {
  const customAvatar =
    typeof preferredAvatarUrl === "string" && preferredAvatarUrl.trim() ? preferredAvatarUrl.trim() : "";
  if (customAvatar) return customAvatar;
  // Everyone gets a comic avatar until they make their own or upload a photo.
  return defaultAvatarUrl(normalizeEmail(email));
}

function hashString(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) % 1000003;
  }
  return hash;
}

function getBaseSubscriberCount(email) {
  const normalized = normalizeEmail(email);
  return 24 + (hashString(normalized) % 87);
}

function formatHandle(value) {
  const text = String(value || "").trim();
  if (!text) return "@";
  return text.startsWith("@") ? text : `@${text}`;
}

function Card({ children }) {
  return <div className="card">{children}</div>;
}

function AppLogo({ className }) {
  const candidates = ["/logo.png", "/logo.jpg"];
  const [index, setIndex] = React.useState(0);
  const src = candidates[index];

  if (!src) {
    return <LogoMark className={className} />;
  }

  return (
    <img
      className={className}
      src={src}
      alt=""
      onError={() => setIndex((i) => i + 1)}
    />
  );
}

function LogoMark({ className }) {
  return (
    <svg
      className={className}
      viewBox="0 0 900 420"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="SC22"
    >
      <defs>
        <linearGradient id="chrome" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="0.22" stopColor="#b7f3ff" stopOpacity="0.95" />
          <stop offset="0.46" stopColor="#ffc7f2" stopOpacity="0.95" />
          <stop offset="0.72" stopColor="#ffd79a" stopOpacity="0.95" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id="fillWarm" x1="0.12" x2="0.92" y1="0.08" y2="0.92">
          <stop offset="0" stopColor="#ffe889" />
          <stop offset="0.36" stopColor="#ff9c2f" />
          <stop offset="0.62" stopColor="#ff6618" />
          <stop offset="1" stopColor="#ff4fc7" />
        </linearGradient>
        <linearGradient id="strokeGlow" x1="0" x2="1" y1="0.2" y2="0.8">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="0.55" stopColor="#c6f2ff" stopOpacity="0.85" />
          <stop offset="1" stopColor="#ffd4a2" stopOpacity="0.92" />
        </linearGradient>
        <filter id="softGlow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="8" result="b" />
          <feColorMatrix
            in="b"
            type="matrix"
            values="
              1 0 0 0 0
              0 1 0 0 0
              0 0 1 0 0
              0 0 0 0.35 0"
            result="g"
          />
          <feMerge>
            <feMergeNode in="g" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id="drop3d" x="-30%" y="-30%" width="160%" height="160%">
          <feOffset dx="0" dy="14" result="o" />
          <feGaussianBlur in="o" stdDeviation="12" result="ob" />
          <feColorMatrix
            in="ob"
            type="matrix"
            values="
              0 0 0 0 0.06
              0 0 0 0 0.03
              0 0 0 0 0.18
              0 0 0 0.42 0"
            result="os"
          />
          <feMerge>
            <feMergeNode in="os" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <clipPath id="cloudClip">
          <path d="M176 302c-62 0-112-44-112-99 0-50 41-92 95-99 16-55 70-96 135-96 66 0 121 41 136 97 13-4 27-6 41-6 71 0 129 50 129 112 0 1 0 2-.01 3h7c60 0 109 42 109 94 0 52-49 94-109 94H176z" />
        </clipPath>
      </defs>

      <g filter="url(#drop3d)">
        <path
          d="M176 302c-62 0-112-44-112-99 0-50 41-92 95-99 16-55 70-96 135-96 66 0 121 41 136 97 13-4 27-6 41-6 71 0 129 50 129 112 0 1 0 2-.01 3h7c60 0 109 42 109 94 0 52-49 94-109 94H176z"
          fill="rgba(255,255,255,0.18)"
          stroke="url(#chrome)"
          strokeWidth="18"
        />

        <g clipPath="url(#cloudClip)" filter="url(#softGlow)">
          <rect x="110" y="92" width="510" height="240" rx="90" fill="url(#fillWarm)" />
          <g opacity="0.9">
            {Array.from({ length: 10 }).map((_, i) => {
              const x = 150 + i * 36;
              const h = 170 - i * 6;
              return (
                <rect
                  key={i}
                  x={x}
                  y={260 - h}
                  width="20"
                  height={h}
                  rx="10"
                  fill="rgba(255,255,255,0.28)"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="2"
                />
              );
            })}
          </g>
          <path
            d="M144 122c210 0 378 40 460 112-62-30-170-48-316-48-150 0-254 22-317 60 36-76 92-124 173-124z"
            fill="rgba(255,255,255,0.30)"
          />
          <path
            d="M122 300h642"
            stroke="rgba(255,255,255,0.35)"
            strokeWidth="8"
            strokeLinecap="round"
          />
        </g>

        <g filter="url(#softGlow)">
          <path
            d="M706 112c74 0 134 52 134 116 0 32-15 62-40 84 25 22 40 52 40 84 0 64-60 116-134 116-73 0-133-51-134-114h94c4 20 20 34 40 34 23 0 42-19 42-42 0-22-19-41-42-41h-56v-74h56c23 0 42-19 42-41 0-23-19-42-42-42-20 0-36 14-40 34h-94c1-63 61-114 134-114z"
            fill="url(#fillWarm)"
            stroke="url(#strokeGlow)"
            strokeWidth="16"
            strokeLinejoin="round"
          />
        </g>
      </g>
    </svg>
  );
}

function Field({ label, children }) {
  return (
    <label className="field">
      <div className="fieldLabel">{label}</div>
      {children}
    </label>
  );
}

function AuthScreen({ onLoggedIn }) {
  const [mode, setMode] = React.useState("login");
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  // Email verification: "pending" screen after sign-up, resend for unverified logins, banner after the link.
  const [pendingEmail, setPendingEmail] = React.useState("");
  const [devVerifyLink, setDevVerifyLink] = React.useState("");
  const [unverifiedEmail, setUnverifiedEmail] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [resendState, setResendState] = React.useState("");

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verified = params.get("verified");
    if (!verified) return;
    if (verified === "1") {
      setNotice("Email verified – you can log in now.");
      const e = params.get("email");
      if (e) setEmail(e);
    } else {
      setError("This verification link is invalid or has expired. Log in to get a new one.");
    }
    setMode("login");
    params.delete("verified");
    params.delete("email");
    const qs = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, []);

  async function resendVerification(target) {
    setResendState("sending");
    try {
      const res = await fetch(`${API_BASE}/api/resend-verification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: target }),
      });
      if (!res.ok) {
        setResendState("");
        setError(await readErrorMessage(res));
        return;
      }
      setResendState("sent");
    } catch {
      setResendState("");
      setError("Could not send the email. Try again.");
    }
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    setUnverifiedEmail("");
    setResendState("");

    const trimmedEmail = email.trim();
    if (!isValidEmail(trimmedEmail)) {
      setError("Enter a valid email.");
      return;
    }

    if (mode === "register") {
      if (!name.trim()) {
        setError("Enter your name.");
        return;
      }
    }

    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }

    if (mode === "register" && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      await new Promise((r) => setTimeout(r, 300));
      const normalizedEmail = normalizeEmail(trimmedEmail);

      if (mode === "register") {
        const res = await fetch(`${API_BASE}/api/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: normalizedEmail,
            name: name.trim(),
            password,
          }),
        });
        if (res.status === 409) {
          setError("An account with this email already exists.");
          return;
        }
        if (!res.ok) {
          const msg = await readErrorMessage(res);
          setError(msg);
          return;
        }
        const payload = await res.json().catch(() => null);
        if (payload?.token) {
          // Email verification is off: log straight in.
          const base = buildUserFromEmail(normalizedEmail);
          const user = {
            ...base,
            name: name.trim(),
            avatarUrl:
              payload && typeof payload.avatarUrl === "string" && payload.avatarUrl
                ? payload.avatarUrl
                : base.avatarUrl,
            walletAddress: typeof payload.wallet_address === "string" ? payload.wallet_address : undefined,
            evmWallet: payload.evmWallet || null,
          };
          const session = { user, token: payload.token, createdAt: Date.now() };
          writeSession(session);
          onLoggedIn(session);
          return;
        }
        // Verification is required: the account must be confirmed by email before the first login.
        setPendingEmail(normalizedEmail);
        setDevVerifyLink(payload?.devVerifyLink || "");
        setResendState("");
        if (payload?.verificationSent === false && payload?.error) setError(payload.error);
        setPassword("");
        setConfirmPassword("");
        return;
      }

      const res = await fetch(`${API_BASE}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: normalizedEmail,
          password,
        }),
      });
      if (res.status === 403) {
        const data = await res.clone().json().catch(() => null);
        if (data?.code === "EMAIL_NOT_VERIFIED") {
          setUnverifiedEmail(data.email || normalizedEmail);
          setError(data.error);
          return;
        }
      }
      if (!res.ok) {
        const msg = await readErrorMessage(res);
        setError(msg);
        return;
      }

      const payload = await res.json().catch(() => null);
      const base = buildUserFromEmail(normalizedEmail);
      const user = {
        ...base,
        name:
          payload && typeof payload.name === "string" && payload.name.trim()
            ? payload.name.trim()
            : base.name,
        avatarUrl:
          payload && typeof payload.avatarUrl === "string" ? payload.avatarUrl : base.avatarUrl,
        walletAddress:
          payload && typeof payload.wallet_address === "string"
            ? payload.wallet_address
            : undefined,
        evmWallet: payload?.evmWallet || null,
      };
      const session = { user, token: payload?.token || "", createdAt: Date.now() };
      writeSession(session);
      onLoggedIn(session);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="page">
      <div className="topBar">
        <div className="topLeftBrand">
          <AppLogo className="cornerLogo" />
        </div>
      </div>

      <div className="content">
        {pendingEmail ? (
          <Card>
            <div className="cardTitle">Check your inbox</div>
            <div className="verifyBox">
              <div className="verifyIcon" aria-hidden="true">✉️</div>
              <p>
                We sent a verification link to <strong>{pendingEmail}</strong>. Click it to activate your account,
                then log in.
              </p>
              <p className="mutedText">The link is valid for 24 hours. Can&apos;t find it? Check your spam folder.</p>
              {devVerifyLink ? (
                <p className="verifyDev">
                  No email server is configured, so nothing was sent.{" "}
                  <a href={devVerifyLink}>Open the verification link</a> (development only).
                </p>
              ) : null}
              {error ? <div className="error">{error}</div> : null}
              {resendState === "sent" ? <div className="verifyOk">A new link is on its way.</div> : null}
              <button
                type="button"
                className="secondaryButton"
                disabled={resendState === "sending"}
                onClick={() => {
                  setError("");
                  void resendVerification(pendingEmail);
                }}
              >
                {resendState === "sending" ? "Sending…" : "Send the email again"}
              </button>
              <button
                type="button"
                className="linkButton"
                onClick={() => {
                  setEmail(pendingEmail);
                  setPendingEmail("");
                  setDevVerifyLink("");
                  setError("");
                  setResendState("");
                  setMode("login");
                }}
              >
                Back to log in
              </button>
            </div>
          </Card>
        ) : (
        <Card>
          <div className="cardTitle">{mode === "login" ? "Log in" : "Register"}</div>
          {notice ? <div className="verifyOk">{notice}</div> : null}
          <form className="form" onSubmit={onSubmit}>
            {mode === "register" ? (
              <Field label="Name">
                <input
                  autoComplete="name"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            ) : null}
            <Field label="Email">
              <input
                autoComplete="email"
                inputMode="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            <Field label="Password">
              <input
                autoComplete="current-password"
                placeholder="••••••••"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {mode === "register" ? (
              <Field label="Confirm password">
                <input
                  autoComplete="off"
                  placeholder="••••••••"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </Field>
            ) : null}
            {error ? <div className="error">{error}</div> : null}
            {mode === "login" && unverifiedEmail ? (
              resendState === "sent" ? (
                <div className="verifyOk">New verification link sent to {unverifiedEmail}.</div>
              ) : (
                <button
                  type="button"
                  className="secondaryButton"
                  disabled={resendState === "sending"}
                  onClick={() => void resendVerification(unverifiedEmail)}
                >
                  {resendState === "sending" ? "Sending…" : "Resend verification email"}
                </button>
              )
            ) : null}
            <button className="primaryButton" disabled={isSubmitting}>
              {isSubmitting
                ? mode === "login"
                  ? "Logging in…"
                  : "Creating account…"
                : mode === "login"
                  ? "Log in"
                  : "Create account"}
            </button>
            <div className="switchRow">
              {mode === "login" ? (
                <>
                  <span className="mutedText">New user?</span>
                  <button
                    className="linkButton"
                    type="button"
                    onClick={() => {
                      setError("");
                      setNotice("");
                      setUnverifiedEmail("");
                      setMode("register");
                    }}
                  >
                    Register
                  </button>
                </>
              ) : (
                <>
                  <span className="mutedText">Already have an account?</span>
                  <button
                    className="linkButton"
                    type="button"
                    onClick={() => {
                      setError("");
                      setMode("login");
                    }}
                  >
                    Log in
                  </button>
                </>
              )}
            </div>
          </form>
        </Card>
        )}
      </div>
    </div>
  );
}

function useSongs(email) {
  const [songs, setSongs] = React.useState([]);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `${API_BASE}/api/songs?email=${encodeURIComponent(email)}`,
      );
      if (!res.ok) throw new Error("Failed to load");
      const list = await res.json();
      setSongs(Array.isArray(list) ? list : []);
    } finally {
      setLoading(false);
    }
  }, [email]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    function onRefresh() {
      load();
    }
    window.addEventListener("refresh-songs", onRefresh);
    return () => window.removeEventListener("refresh-songs", onRefresh);
  }, [load]);

  return { songs, loading, reload: load };
}

function shuffleList(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function useFeed(viewerEmail) {
  const [songs, setSongs] = React.useState([]);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const query = viewerEmail
        ? `?viewerEmail=${encodeURIComponent(normalizeEmail(viewerEmail))}`
        : "";
      const res = await fetch(`${API_BASE}/api/feed${query}`);
      if (!res.ok) throw new Error("Failed to load");
      const list = await res.json().catch(() => []);
      setSongs(
        shuffleList(
          Array.isArray(list)
            ? list.filter(
                (song) =>
                  song && typeof song === "object" && typeof song.id === "string" && !song.ownerDeleted,
              )
            : [],
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [viewerEmail]);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    function onRefresh() {
      load();
    }
    window.addEventListener("refresh-songs", onRefresh);
    return () => window.removeEventListener("refresh-songs", onRefresh);
  }, [load]);

  return { songs, loading, reload: load };
}

function formatRelativeTime(value) {
  const date = new Date(value);
  const ms = Date.now() - date.getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  const week = Math.floor(day / 7);
  if (week < 5) return `${week}w ago`;
  return date.toLocaleDateString();
}

function useUserProfile(email, viewerEmail) {
  const [profile, setProfile] = React.useState(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!email) {
        setProfile(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const params = new URLSearchParams({
          email: normalizeEmail(email),
        });
        if (viewerEmail) params.set("viewerEmail", normalizeEmail(viewerEmail));
        const res = await fetch(`${API_BASE}/api/user?${params.toString()}`);
        if (!res.ok) throw new Error("Failed to load");
        const data = await res.json();
        if (!cancelled) setProfile(data);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-profile", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-profile", onRefresh);
    };
  }, [email, viewerEmail]);

  return { profile, loading };
}

function AppTopBar({ onGoHome, onGoForYou, onOpenSearch, activeScreen }) {
  return (
    <div className="topBar topBarHome">
      <div className="topBarHomeInner">
        <div className="topLeftBrand">
          <button
            type="button"
            className="brandHomeButton"
            onClick={onGoHome}
            aria-label="Go to home"
          >
            <AppLogo className="cornerLogo cornerLogoHome" />
          </button>
          <TopBarWalletButton />
        </div>
        <div className="topNavTabs">
          {onOpenSearch ? (
            <button
              type="button"
              className="topNavTab topNavIconButton"
              onClick={onOpenSearch}
              aria-label="Search songs, playlists and artists"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.5" y2="16.5" />
              </svg>
            </button>
          ) : null}
          <button
            type="button"
            className={`topNavTab ${activeScreen === "home" ? "topNavTabActive" : ""}`}
            onClick={onGoHome}
          >
            Home
          </button>
          <button
            type="button"
            className={`topNavTab ${activeScreen === "for-you" ? "topNavTabActive" : ""}`}
            onClick={onGoForYou}
          >
            For you
          </button>
          <button
            type="button"
            className={`topNavTab ${activeScreen === "market" ? "topNavTabActive" : ""}`}
            onClick={() => window.dispatchEvent(new CustomEvent("sc22-open-market"))}
          >
            Market
          </button>
          <NotificationBell />
        </div>
      </div>
    </div>
  );
}

function HomeScreen({
  session,
  onLogout,
  onPlaySong,
  onAddToQueue,
  onPlayFromList,
  onGoForYou,
  onOpenAccount,
  onOpenSearch,
}) {

  return (
    <div className="homeViewport">
      <div className="page pageHome">
        <AppTopBar
          onGoHome={() => {}}
          onGoForYou={onGoForYou}
          onOpenSearch={onOpenSearch}
          activeScreen="home"
        />

        <div className="content contentHome">
          <div className="hero heroHome heroHomeWithAvatar">
            <Avatar3D
              src={getAvatarUrl(session.user.email, session.user.avatarUrl)}
              size={104}
              onClick={onOpenAccount}
              label={`Open ${formatHandle(session.user.name)} personal account`}
            />
            <div className="heroHomeText">
              <div className="heroEyebrow">Main window</div>
              <div className="heroTitle">
                <span className="heroTitleText">Welcome back, </span>
                <button
                  type="button"
                  className="heroNameButton"
                  onClick={onOpenAccount}
                  aria-label={`Open ${formatHandle(session.user.name)} personal account`}
                >
                  {formatHandle(session.user.name)}.
                </button>
              </div>
            </div>
          </div>

          <div className="homeSectionStack">
            <MyCollection onPlaySong={onPlaySong} viewerEmail={session.user.email} />

            <div className="bottomSection homeMainSection">
              <div className="sectionTitleRow">
                <div className="sectionTitle">My songs</div>
                <button
                  className="glassIconButton"
                  data-role="add-song"
                  onClick={() => window.dispatchEvent(new CustomEvent("open-add-song"))}
                >
                  +
                </button>
              </div>
              <SongArea email={session.user.email} onPlaySong={onPlaySong} />
            </div>
          </div>

          <div className="heroActionRow homeLogoutRow">
            <button type="button" className="secondaryButton heroLogoutButton" onClick={onLogout}>
              Log out
            </button>
          </div>
        </div>
        <AddSongModal email={session.user.email} />
      </div>
    </div>
  );
}

// For you: the side bubbles (like, comment, author) behave like weights on springs.
// While the feed moves they trail behind it by an amount that grows with the scroll
// speed; when it stops they swing past and bounce back. So a gentle scroll gives a
// small wobble and a hard flick a big one. Lower bubbles are looser and follow later.
function useGravityBubbles(containerRef) {
  React.useEffect(() => {
    const box = containerRef.current;
    if (!box) return undefined;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return undefined;

    const DRAG = 0.009; // px of trail per px/s of scroll speed (before the soft limit)
    const SOFT = 42; // px: trail approaches this on very hard flicks, never jumps past it
    const HARD = 60; // px: absolute safety limit
    const springs = [380, 290, 220]; // stiffness per bubble, top to bottom
    const state = new WeakMap();
    let raf = 0;
    let last = 0;
    let prevTop = box.scrollTop;
    let prevV = 0;
    let speed = 0;
    let quietSince = 0;

    const groups = () => {
      const out = [];
      box.querySelectorAll(".forYouSide").forEach((side) => {
        const r = side.getBoundingClientRect();
        if (r.bottom < -200 || r.top > window.innerHeight + 200) return; // off screen
        const parts = [];
        side.querySelectorAll(".forYouActionButton").forEach((b) => {
          const count = b.nextElementSibling?.classList.contains("forYouActionCount") ? b.nextElementSibling : null;
          parts.push(count ? [b, count] : [b]);
        });
        const author = side.querySelector(".authorBubble");
        if (author) parts.push([author]);
        parts.forEach((els, i) => out.push({ els, k: springs[Math.min(i, springs.length - 1)] }));
      });
      return out;
    };

    function frame(now) {
      const dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
      last = now;
      const top = box.scrollTop;
      const v = (top - prevTop) / dt;
      prevTop = top;
      prevV = v;
      speed = speed * 0.55 + v * 0.45; // smoothed scroll speed (jittery samples)
      const trail = SOFT * Math.tanh((speed * DRAG) / SOFT); // grows with speed, soft-capped
      if (Math.abs(v) > 1) quietSince = now;

      let moving = false;
      for (const g of groups()) {
        const key = g.els[0];
        const st = state.get(key) || { x: 0, u: 0 };
        const k = g.k;
        const c = 2 * 0.32 * Math.sqrt(k); // under-damped: a couple of soft bounces
        const force = -k * (st.x - trail) - c * st.u;
        st.u += force * dt;
        st.x += st.u * dt;
        if (Math.abs(st.x) > HARD) {
          st.x = Math.sign(st.x) * HARD;
          st.u = 0;
        }
        state.set(key, st);
        const rest = Math.abs(st.x) < 0.05 && Math.abs(st.u) < 0.5;
        const y = rest ? 0 : st.x;
        g.els.forEach((el) => {
          el.style.translate = y ? `0 ${y.toFixed(2)}px` : "";
        });
        if (!rest) moving = true;
      }

      if (moving || now - quietSince < 160) {
        raf = requestAnimationFrame(frame);
      } else {
        raf = 0;
        speed = 0;
        prevV = 0;
      }
    }

    function onScroll() {
      if (raf) return;
      last = performance.now();
      prevTop = box.scrollTop;
      prevV = 0;
      quietSince = last;
      raf = requestAnimationFrame(frame);
    }

    box.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      box.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [containerRef]);
}

function ForYouScreen({
  session,
  nowPlaying,
  onPlaySong,
  onAddToQueue,
  onGoHome,
  onOpenProfile,
  onOpenSearch,
}) {
  const viewerEmail = session.user.email;
  const { songs, loading } = useFeed(viewerEmail);
  const { playlists, addSongToPlaylist } = usePlaylists(viewerEmail);
  const { ownedSongIds } = useHoldings();
  const pagesRef = React.useRef(null);
  useGravityBubbles(pagesRef);

  return (
    <div className="homeViewport">
      <div className="page pageHome pageFeed">
        <AppTopBar
          onGoHome={onGoHome}
          onGoForYou={() => {}}
          onOpenSearch={onOpenSearch}
          activeScreen="for-you"
        />
        <div className="forYouPages" ref={pagesRef}>
          {loading ? <div className="feedEmpty">Loading songs…</div> : null}
          {!loading && !songs.length ? (
            <div className="feedEmpty">No songs from platform users are available yet.</div>
          ) : null}
          {!loading
            ? songs.map((song) => (
                <ForYouCard
                  key={song.id}
                  song={song}
                  viewerEmail={viewerEmail}
                  nowPlaying={nowPlaying}
                  onPlaySong={onPlaySong}
                  onAddToQueue={onAddToQueue}
                  onOpenProfile={onOpenProfile}
                  playlists={playlists}
                  onAddSongToPlaylist={addSongToPlaylist}
                  ownsCopy={ownedSongIds.has(song.id)}
                />
              ))
            : null}
        </div>
        <AddSongModal email={session.user.email} />
      </div>
    </div>
  );
}

// Author bubble in the For you row: shows "@name", or just "@" when the name doesn't
// fit in the space to the right of the centred like/comment buttons.
function AuthorBubble({ name, onClick }) {
  const ref = React.useRef(null);
  const [compact, setCompact] = React.useState(false);
  React.useLayoutEffect(() => {
    const btn = ref.current;
    const row = btn?.parentElement;
    if (!btn || !row) return undefined;
    const measure = () => {
      const rail = row.querySelector(".forYouActionRail");
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const space = (row.clientWidth - (rail ? rail.offsetWidth : 0) - 2 * gap) / 2;
      const text = btn.querySelector(".authorMeasure");
      const cs = getComputedStyle(btn);
      const needed =
        (text ? text.offsetWidth : 0) +
        parseFloat(cs.paddingLeft) +
        parseFloat(cs.paddingRight) +
        parseFloat(cs.borderLeftWidth) +
        parseFloat(cs.borderRightWidth);
      setCompact(needed > space + 0.5);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [name]);
  return (
    <button type="button" ref={ref} className="authorBubble" onClick={onClick} title={`@${name}`} aria-label={`@${name}`}>
      {compact ? "@" : `@${name}`}
      <span className="authorMeasure" aria-hidden="true">
        @{name}
      </span>
    </button>
  );
}

function ForYouCard({
  song,
  viewerEmail,
  nowPlaying,
  onPlaySong,
  onAddToQueue,
  onOpenProfile,
  playlists,
  onAddSongToPlaylist,
  ownsCopy = false,
}) {
  const [liked, setLiked] = React.useState(Boolean(song.likedByViewer));
  const [likeCount, setLikeCount] = React.useState(
    typeof song.likeCount === "number" ? song.likeCount : 0,
  );
  const [likeBusy, setLikeBusy] = React.useState(false);
  const [commentCount, setCommentCount] = React.useState(
    typeof song.commentCount === "number" ? song.commentCount : 0,
  );
  const [commentsOpen, setCommentsOpen] = React.useState(false);
  const [comments, setComments] = React.useState([]);
  const [commentsLoaded, setCommentsLoaded] = React.useState(false);
  const [commentsLoading, setCommentsLoading] = React.useState(false);
  const [commentText, setCommentText] = React.useState("");
  const [commentBusy, setCommentBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [optionsOpen, setOptionsOpen] = React.useState(false);
  const longPress = useLongPress(() => setOptionsOpen(true));

  React.useEffect(() => {
    setLiked(Boolean(song.likedByViewer));
    setLikeCount(typeof song.likeCount === "number" ? song.likeCount : 0);
    setCommentCount(typeof song.commentCount === "number" ? song.commentCount : 0);
  }, [song.id, song.likedByViewer, song.likeCount, song.commentCount]);

  // "Pop" a bubble: restart a short CSS animation (big = with a burst ring).
  const likeBtnRef = React.useRef(null);
  const commentBtnRef = React.useRef(null);
  const commentPopPending = React.useRef(false);
  function popBubble(el, big) {
    if (!el?.animate) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const spring = { easing: "cubic-bezier(0.3, 1.6, 0.5, 1)" };
    el.animate(
      big
        ? [{ scale: 1 }, { scale: 1.32, offset: 0.25 }, { scale: 0.9, offset: 0.5 }, { scale: 1.06, offset: 0.75 }, { scale: 1 }]
        : [{ scale: 1 }, { scale: 1.18, offset: 0.35 }, { scale: 0.94, offset: 0.65 }, { scale: 1 }],
      { duration: big ? 520 : 380, ...spring },
    );
    el.nextElementSibling?.animate([{ scale: 1 }, { scale: 1.35, offset: 0.4 }, { scale: 1 }], { duration: 380, ...spring });
    if (big) {
      // Burst ring that grows out of the bubble and fades.
      const ring = document.createElement("span");
      ring.className = "bubbleBurstRing";
      el.appendChild(ring);
      ring
        .animate([{ opacity: 0.95, scale: 1 }, { opacity: 0, scale: 1.9 }], { duration: 520, easing: "ease-out" })
        .finished.finally(() => ring.remove());
    }
  }
  React.useEffect(() => {
    if (commentsOpen || !commentPopPending.current) return undefined;
    commentPopPending.current = false;
    const t = setTimeout(() => popBubble(commentBtnRef.current, true), 120);
    return () => clearTimeout(t);
  }, [commentsOpen]);

  async function onToggleLike() {
    if (likeBusy) return;
    const prevLiked = liked;
    const prevCount = likeCount;
    popBubble(likeBtnRef.current, !prevLiked);
    setLikeBusy(true);
    setLiked(!prevLiked);
    setLikeCount(prevCount + (prevLiked ? -1 : 1));
    try {
      const res = await fetch(`${API_BASE}/api/likes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: viewerEmail, songId: song.id }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = await res.json().catch(() => null);
      if (data && typeof data === "object") {
        setLiked(Boolean(data.liked));
        setLikeCount(typeof data.likeCount === "number" ? data.likeCount : prevCount);
        window.dispatchEvent(new CustomEvent("refresh-likes"));
      }
    } catch (e) {
      setLiked(prevLiked);
      setLikeCount(prevCount);
      setError(e instanceof Error ? e.message : "Couldn't update like.");
    } finally {
      setLikeBusy(false);
    }
  }

  async function loadComments() {
    setCommentsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/comments?songId=${encodeURIComponent(song.id)}`);
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const list = await res.json().catch(() => []);
      setComments(Array.isArray(list) ? list : []);
      setCommentsLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load comments.");
    } finally {
      setCommentsLoading(false);
    }
  }

  function onToggleComments() {
    const next = !commentsOpen;
    setCommentsOpen(next);
    if (next && !commentsLoaded) void loadComments();
  }

  async function onSubmitComment(e) {
    e.preventDefault();
    const text = commentText.trim();
    if (!text || commentBusy) return;
    setCommentBusy(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/api/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: viewerEmail, songId: song.id, text }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const comment = await res.json().catch(() => null);
      if (comment && typeof comment === "object") {
        setComments((prev) => [...prev, comment]);
        setCommentCount((prev) => prev + 1);
        setCommentText("");
        commentPopPending.current = true; // pops when the comments window closes
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't post comment.");
    } finally {
      setCommentBusy(false);
    }
  }

  return (
    <div className={`forYouPage ${song.edition ? "forYouPageHasEdition" : ""}`}>
      <button
        type="button"
        className="forYouArtworkButton"
        onClick={() => onPlaySong(song, { toggle: song.id === nowPlaying?.id })}
        {...longPress}
      >
        {song.artworkFileId ? (
          <img
            className="forYouArtwork"
            src={`${API_BASE}/api/artwork/${song.artworkFileId}`}
            alt=""
          />
        ) : (
          <div className="forYouArtworkPlaceholder">No artwork</div>
        )}
      </button>
      <div className="forYouOverlay">
        <div className="forYouSongTitle">{song.title}</div>
        {song.description ? <div className="forYouSongDesc">{song.description}</div> : null}
        {Array.isArray(song.tags) && song.tags.length ? (
          <div className="forYouTagRow">
            {song.tags.map((tag) => (
              <span key={tag} className="forYouTagChip">
                #{tag}
              </span>
            ))}
          </div>
        ) : null}
        {song.edition ? (
          <div className="forYouEditionRow">
            <BuyCopyButton
              song={song}
              compact
              owned={ownsCopy}
              isArtist={normalizeEmail(song.ownerEmail) === normalizeEmail(viewerEmail)}
            />
          </div>
        ) : null}
      </div>
      <div className="forYouSide">
      <div className="forYouActionRail">
        <button
          type="button"
          ref={likeBtnRef}
          className={`forYouActionButton ${liked ? "forYouActionButtonActive" : ""}`}
          onClick={onToggleLike}
          disabled={likeBusy}
          aria-pressed={liked}
          aria-label={liked ? "Unlike" : "Like"}
        >
          <span className="forYouActionIcon">{liked ? "♥" : "♡"}</span>
        </button>
        <span className="forYouActionCount">{likeCount}</span>
        <button
          type="button"
          ref={commentBtnRef}
          className={`forYouActionButton ${commentsOpen ? "forYouActionButtonActive" : ""}`}
          onClick={onToggleComments}
          aria-expanded={commentsOpen}
          aria-label="Comments"
        >
          <svg className="forYouActionSvg" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 4c4.7 0 8.5 3.1 8.5 7s-3.8 7-8.5 7c-1 0-2-.1-2.9-.4L5 19.5l1.2-3.6C4.5 14.6 3.5 12.9 3.5 11c0-3.9 3.8-7 8.5-7z" />
          </svg>
        </button>
        <span className="forYouActionCount">{commentCount}</span>
      </div>
      <AuthorBubble name={song.ownerName || song.ownerEmail} onClick={() => onOpenProfile(song.ownerEmail)} />
      </div>
      {commentsOpen ? (
        <ModalPortal>
        <div className="modalBackdrop" onClick={() => setCommentsOpen(false)}>
          <div className="modalCard commentsModalCard" onClick={(e) => e.stopPropagation()}>
            <div className="modalTitle">Comments</div>
            <div className="commentsList">
              {commentsLoading ? <div className="commentsEmpty">Loading comments…</div> : null}
              {!commentsLoading && commentsLoaded && !comments.length ? (
                <div className="commentsEmpty">No comments yet. Be the first to say something.</div>
              ) : null}
              {!commentsLoading
                ? comments.map((comment) => (
                    <div key={comment.id} className="commentRow">
                      <div className="commentRowHead">
                        <span className="commentAuthor">
                          {formatHandle(comment.userName || comment.userEmail)}
                        </span>
                        <span className="commentTime">{formatRelativeTime(comment.createdAt)}</span>
                      </div>
                      <div className="commentText">{comment.text}</div>
                    </div>
                  ))
                : null}
            </div>
            {error ? <div className="error">{error}</div> : null}
            <form className="commentForm" onSubmit={onSubmitComment}>
              <input
                className="commentInput"
                placeholder="Add a comment…"
                value={commentText}
                maxLength={500}
                onChange={(e) => setCommentText(e.target.value)}
              />
              <button className="primaryButton" disabled={commentBusy || !commentText.trim()}>
                {commentBusy ? "Posting…" : "Post"}
              </button>
            </form>
            <div className="modalActions">
              <button type="button" className="secondaryButton" onClick={() => setCommentsOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
        </ModalPortal>
      ) : null}
      {optionsOpen ? (
        <ModalPortal>
        <div className="modalBackdrop" onClick={() => setOptionsOpen(false)}>
          <div className="modalCard songOptionsWindow" onClick={(e) => e.stopPropagation()}>
            <div className="songOptionsHeader">
              <div className="songMiniThumb" aria-hidden="true">
                {song.artworkFileId ? (
                  <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
                ) : (
                  <div className="songMiniThumbPlaceholder" />
                )}
              </div>
              <div className="songMiniMeta">
                <div className="songMiniTitle">{song.title}</div>
                <div className="songMiniOwner">
                  {formatHandle(song.ownerName || song.ownerEmail || "user")}
                </div>
              </div>
            </div>
            <div className="songOptionsTitle">Options</div>
            <button
              type="button"
              className="secondaryButton songOptionsQueueButton"
              onClick={() => {
                setOptionsOpen(false);
                openSongDetails(song);
              }}
            >
              ⓘ Song info
            </button>
            <button
              type="button"
              className="secondaryButton songOptionsQueueButton"
              disabled={!song.audioFileId}
              onClick={() => {
                onAddToQueue?.(song);
                setOptionsOpen(false);
              }}
            >
              ▶ Add to queue
            </button>
            <PlaylistPickerButton
              playlists={playlists}
              onAdd={(playlistId) => onAddSongToPlaylist(playlistId, song.id)}
            />
            <div className="modalActions">
              <button type="button" className="secondaryButton" onClick={() => setOptionsOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

function useSongLibrary(viewerEmail) {
  const [libraryKeys, setLibraryKeys] = React.useState(new Set());
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!viewerEmail) {
        setLibraryKeys(new Set());
        setLoading(false);
        return;
      }
      setLoading(true);
      const res = await fetch(
        `${API_BASE}/api/library?email=${encodeURIComponent(normalizeEmail(viewerEmail))}`,
      );
      if (!res.ok) {
        if (!cancelled) setLoading(false);
        return;
      }
      const data = await res.json().catch(() => ({ songIds: [] }));
      if (cancelled) return;
      const ids = Array.isArray(data?.songIds)
        ? data.songIds.filter((item) => typeof item === "string" && item.trim())
        : [];
      setLibraryKeys(new Set(ids));
      setLoading(false);
    }
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-songs", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-songs", onRefresh);
    };
  }, [viewerEmail]);

  const hasSong = React.useCallback(
    (song) => {
      const key = song && typeof song.id === "string" ? song.id : "";
      return key ? libraryKeys.has(key) : false;
    },
    [libraryKeys],
  );

  const buySong = React.useCallback(
    async (song) => {
      const songId = song && typeof song.id === "string" ? song.id : "";
      if (!songId || !viewerEmail) return;
      const res = await fetch(`${API_BASE}/api/library`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buyerEmail: normalizeEmail(viewerEmail),
          songId,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setLibraryKeys((prev) => {
        if (prev.has(songId)) return prev;
        const next = new Set(prev);
        next.add(songId);
        return next;
      });
      window.dispatchEvent(new CustomEvent("refresh-songs"));
    },
    [viewerEmail],
  );

  const removeSong = React.useCallback(
    async (song) => {
      const songId = song && typeof song.id === "string" ? song.id : "";
      if (!songId || !viewerEmail) return;
      const res = await fetch(
        `${API_BASE}/api/library?buyerEmail=${encodeURIComponent(
          normalizeEmail(viewerEmail),
        )}&songId=${encodeURIComponent(songId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setLibraryKeys((prev) => {
        if (!prev.has(songId)) return prev;
        const next = new Set(prev);
        next.delete(songId);
        return next;
      });
      window.dispatchEvent(new CustomEvent("refresh-songs"));
    },
    [viewerEmail],
  );

  return { libraryKeys, loading, hasSong, buySong, removeSong };
}

function useLibrarySongs(email) {
  const { libraryKeys, loading: libraryLoading } = useSongLibrary(email);
  const [songs, setSongs] = React.useState([]);
  const [loadingSongs, setLoadingSongs] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoadingSongs(true);
      const res = await fetch(`${API_BASE}/api/feed`);
      if (!res.ok) {
        if (!cancelled) {
          setSongs([]);
          setLoadingSongs(false);
        }
        return;
      }
      const list = await res.json().catch(() => []);
      if (cancelled) return;
      setSongs(
        Array.isArray(list)
          ? list.filter((song) => song && typeof song === "object" && typeof song.id === "string")
          : [],
      );
      setLoadingSongs(false);
    }
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-songs", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-songs", onRefresh);
    };
  }, []);

  const ownedSongs = React.useMemo(
    () => songs.filter((song) => libraryKeys.has(song.id)),
    [libraryKeys, songs],
  );

  return { songs: ownedSongs, loading: libraryLoading || loadingSongs };
}

function useLikedSongIds(viewerEmail) {
  const [likedKeys, setLikedKeys] = React.useState(new Set());
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!viewerEmail) {
        setLikedKeys(new Set());
        setLoading(false);
        return;
      }
      setLoading(true);
      const res = await fetch(
        `${API_BASE}/api/likes?email=${encodeURIComponent(normalizeEmail(viewerEmail))}`,
      );
      if (!res.ok) {
        if (!cancelled) setLoading(false);
        return;
      }
      const data = await res.json().catch(() => ({ songIds: [] }));
      if (cancelled) return;
      const ids = Array.isArray(data?.songIds)
        ? data.songIds.filter((item) => typeof item === "string" && item.trim())
        : [];
      setLikedKeys(new Set(ids));
      setLoading(false);
    }
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-likes", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-likes", onRefresh);
    };
  }, [viewerEmail]);

  return { likedKeys, loading };
}

function useAllSongs() {
  const [songs, setSongs] = React.useState([]);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const res = await fetch(`${API_BASE}/api/feed`);
      if (!res.ok) {
        if (!cancelled) {
          setSongs([]);
          setLoading(false);
        }
        return;
      }
      const list = await res.json().catch(() => []);
      if (cancelled) return;
      setSongs(
        Array.isArray(list)
          ? list.filter((song) => song && typeof song === "object" && typeof song.id === "string")
          : [],
      );
      setLoading(false);
    }
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-songs", onRefresh);
    window.addEventListener("refresh-likes", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-songs", onRefresh);
      window.removeEventListener("refresh-likes", onRefresh);
    };
  }, []);

  return { songs, loading };
}

function usePlaylists(email) {
  const [playlists, setPlaylists] = React.useState([]);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    if (!email) {
      setPlaylists([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const res = await fetch(
      `${API_BASE}/api/playlists?email=${encodeURIComponent(normalizeEmail(email))}`,
    );
    if (!res.ok) {
      setPlaylists([]);
      setLoading(false);
      return;
    }
    const data = await res.json().catch(() => []);
    setPlaylists(Array.isArray(data) ? data : []);
    setLoading(false);
  }, [email]);

  React.useEffect(() => {
    let cancelled = false;
    async function loadSafe() {
      await load();
      if (cancelled) return;
    }
    void loadSafe();
    function onRefresh() {
      void load();
    }
    window.addEventListener("refresh-playlists", onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("refresh-playlists", onRefresh);
    };
  }, [load]);

  const createPlaylist = React.useCallback(
    async (name) => {
      const title = String(name || "").trim();
      if (!title || !email) throw new Error("Enter a playlist name.");
      const res = await fetch(`${API_BASE}/api/playlists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerEmail: normalizeEmail(email),
          name: title,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const created = await res.json().catch(() => null);
      setPlaylists((prev) => (created ? [created, ...prev] : prev));
      return created;
    },
    [email],
  );

  const addSongToPlaylist = React.useCallback(
    async (playlistId, songId) => {
      if (!email || !playlistId || !songId) throw new Error("Choose a playlist first.");
      const res = await fetch(`${API_BASE}/api/playlists/song`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerEmail: normalizeEmail(email),
          playlistId,
          songId,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setPlaylists((prev) =>
        prev.map((playlist) =>
          playlist.id !== playlistId
            ? playlist
            : {
                ...playlist,
                songIds: Array.isArray(playlist.songIds)
                  ? Array.from(new Set([...playlist.songIds, songId]))
                  : [songId],
              },
        ),
      );
    },
    [email],
  );

  return { playlists, loading, createPlaylist, addSongToPlaylist };
}

function PersonalAvatarPanel({ user, isOwner, onChangeAvatar }) {
  const inputRef = React.useRef(null);
  const [error, setError] = React.useState("");
  const [editorOpen, setEditorOpen] = React.useState(false);
  const isComic = Boolean(avatarConfigFromUrl(user.avatarUrl));

  function onSelectFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Choose an image file.");
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setError("That image is too large (max 25 MB).");
      return;
    }
    setError("");
    shrinkAvatarImage(file)
      .then((dataUrl) => onChangeAvatar(dataUrl))
      .catch((e) => setError(e?.message || "Could not read that image."));
  }

  return (
    <div className="personalAvatarBlock">
      <img className={`personalAvatar ${isComic ? "personalAvatarComic" : ""}`} src={user.avatarUrl} alt="" />
      {isOwner ? (
        <div className="personalAvatarActions">
          <button
            type="button"
            className="secondaryButton personalMiniButton"
            onClick={() => setEditorOpen(true)}
          >
            Edit avatar
          </button>
          <button
            type="button"
            className="secondaryButton personalMiniButton"
            onClick={() => inputRef.current?.click()}
          >
            Photo
          </button>
          {editorOpen ? (
            <ModalPortal>
              <div className="modalBackdrop" onClick={() => setEditorOpen(false)}>
                <div className="modalCard comicEditorCard" onClick={(e) => e.stopPropagation()}>
                  <div className="modalTitle">Your comic avatar</div>
                  <ComicAvatarEditor
                    email={user.email}
                    currentUrl={user.avatarUrl}
                    onSave={(url) => onChangeAvatar(url)}
                    onClose={() => setEditorOpen(false)}
                  />
                </div>
              </div>
            </ModalPortal>
          ) : null}
          {error ? <div className="heroAvatarError">{error}</div> : null}
          <input
            ref={inputRef}
            className="srOnlyInput"
            type="file"
            accept="image/*"
            onChange={onSelectFile}
          />
        </div>
      ) : null}
    </div>
  );
}

function PersonalAccountLayout({
  viewerEmail,
  user,
  songs,
  loading,
  isOwner,
  footer = null,
  onBack,
  nowPlaying,
  onPlaySong,
  onChangeAvatar,
}) {
  const { hasSong, buySong, removeSong } = useSongLibrary(viewerEmail);
  const [profileTab, setProfileTab] = React.useState("songs");
  const collection = useProfileCollection(user?.email);
  React.useEffect(() => setProfileTab("songs"), [user?.email]);
  const { ownedSongIds } = useHoldings();
  const [subscribed, setSubscribed] = React.useState(Boolean(user?.isSubscribed));
  const [subscriberCount, setSubscriberCount] = React.useState(
    typeof user?.subscriberCount === "number" ? user.subscriberCount : getBaseSubscriberCount(user?.email),
  );
  const [actionError, setActionError] = React.useState("");
  const [confirmDeleteId, setConfirmDeleteId] = React.useState("");
  const [deletingId, setDeletingId] = React.useState("");
  const [busyLibraryId, setBusyLibraryId] = React.useState("");

  async function handleDeleteSong(song) {
    setActionError("");
    setDeletingId(song.id);
    try {
      await requestDeleteSong({ email: user.email, songId: song.id });
      setConfirmDeleteId("");
      window.dispatchEvent(new CustomEvent("refresh-profile"));
      window.dispatchEvent(new CustomEvent("refresh-songs"));
      window.dispatchEvent(new CustomEvent("refresh-playlists"));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not delete song.");
    } finally {
      setDeletingId("");
    }
  }

  React.useEffect(() => {
    setSubscribed(Boolean(user?.isSubscribed));
    setSubscriberCount(
      typeof user?.subscriberCount === "number"
        ? user.subscriberCount
        : getBaseSubscriberCount(user?.email),
    );
  }, [user?.email, user?.isSubscribed, user?.subscriberCount]);

  const onToggleSubscription = React.useCallback(async () => {
    if (isOwner || !viewerEmail || !user?.email) return;
    setActionError("");
    try {
      const res = await fetch(`${API_BASE}/api/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewerEmail: normalizeEmail(viewerEmail),
          targetEmail: normalizeEmail(user.email),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = await res.json().catch(() => null);
      setSubscribed(Boolean(data?.subscribed));
      setSubscriberCount(
        typeof data?.subscriberCount === "number"
          ? data.subscriberCount
          : getBaseSubscriberCount(user.email),
      );
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Action failed.");
    }
  }, [isOwner, user?.email, viewerEmail]);

  return (
    <div className="homeViewport">
      <div className="page pageHome pageProfile">
        <div className="topBar topBarHome">
          <div className="topBarHomeInner">
            <button type="button" className="topNavTab topNavTabActive" onClick={onBack}>
              Back
            </button>
          </div>
        </div>
        <div className="content contentHome">
          <div className="profileCard personalAccountCard">
            <div className="heroEyebrow">Personal account</div>
            <div className="personalAccountHeader">
              <PersonalAvatarPanel
                user={user}
                isOwner={isOwner}
                onChangeAvatar={onChangeAvatar}
              />
              <div className="personalAccountNameWrap">
                <div className="personalAccountName">{formatHandle(user.name)}</div>
                <div className="personalAccountUnderline" />
                <div className="profileEmailText">{user.email}</div>
              </div>
              <div className="personalAccountSocial">
                <div className="personalSubscribers">{subscriberCount} subscribers</div>
                {!isOwner ? (
                  <button
                    type="button"
                    className={`secondaryButton personalSubscribeButton ${subscribed ? "personalSubscribeButtonActive" : ""}`}
                    onClick={() => {
                      void onToggleSubscription();
                    }}
                  >
                    {subscribed ? "Subscribed" : "Subscribe"}
                  </button>
                ) : null}
              </div>
            </div>
            {actionError ? <div className="heroAvatarError">{actionError}</div> : null}

            <div className="sectionTitleRow profileSectionRow">
              <SwipeSwitch
                label="Profile sections"
                role="tab"
                className="profileTabs"
                buttonClassName="profileTab"
                pillClassName="profileTabPill"
                value={profileTab}
                onChange={setProfileTab}
                options={[
                  ["songs", "Songs", loading ? null : songs.length],
                  ["collection", "Collection", collection.loading ? null : collection.items.length],
                ].map(([value, label, count]) => [
                  value,
                  <>
                    {label}
                    {count != null ? <span className="profileTabCount">{count}</span> : null}
                  </>,
                ])}
              />
              {isOwner && profileTab === "songs" ? (
                <button
                  className="glassIconButton"
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent("open-add-song"))}
                >
                  +
                </button>
              ) : null}
            </div>

            {profileTab === "collection" ? (
              <ProfileCollection data={collection} isOwner={isOwner} viewerEmail={viewerEmail} onPlaySong={onPlaySong} />
            ) : (
            <div className="profileSongList">
              {loading ? <div className="emptyState">Loading songs…</div> : null}
              {!loading && !songs.length ? (
                <div className="emptyState">
                  {isOwner ? "No songs yet. Add one with the + button." : "No songs on this profile yet."}
                </div>
              ) : null}
              {!loading
                ? songs.map((song) => {
                    const inLibrary = hasSong(song);
                    const libraryBusy = busyLibraryId === song.id;
                    const disabled = isOwner || libraryBusy;
                    const confirming = confirmDeleteId === song.id;
                    return (
                      <div key={song.id} className="personalSongRow">
                        <div
                          className="personalSongMain songPlayRow"
                          {...songPlayRowProps(song, () => onPlaySong(song, { toggle: song.id === nowPlaying?.id }))}
                        >
                          {song.artworkFileId ? (
                            <img
                              className="profileSongArtwork"
                              src={`${API_BASE}/api/artwork/${song.artworkFileId}`}
                              alt=""
                            />
                          ) : (
                            <div className="profileSongArtwork profileSongArtworkPlaceholder" />
                          )}
                          <div className="profileSongText">
                            <div className="profileSongTitle">{song.title}</div>
                            {song.description ? <div className="profileSongDesc">{song.description}</div> : null}
                            {Array.isArray(song.tags) && song.tags.length ? (
                              <div className="profileSongTagRow">
                                {song.tags.map((tag) => (
                                  <span key={tag} className="profileSongTagChip">
                                    #{tag}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          <span className="songRowButtons">
                            <AddToQueueButton song={song} />
                            <SongInfoButton song={song} />
                          </span>
                        </div>
                        {isOwner && confirming ? (
                          <div className="personalSongDeleteConfirm">
                            <button
                              type="button"
                              className="secondaryButton dangerButton"
                              disabled={deletingId === song.id}
                              onClick={() => void handleDeleteSong(song)}
                            >
                              {deletingId === song.id ? "Deleting…" : "Confirm delete"}
                            </button>
                            <button
                              type="button"
                              className="secondaryButton"
                              disabled={deletingId === song.id}
                              onClick={() => setConfirmDeleteId("")}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="personalSongActions">
                            {isOwner ? (
                              <SellCopiesButton song={song} />
                            ) : (
                              <BuyCopyButton song={song} owned={ownedSongIds.has(song.id)} />
                            )}
                            <button
                              type="button"
                              className={`secondaryButton personalBuyButton ${
                                isOwner ? "personalBuyButtonDisabled" : ""
                              } ${inLibrary ? "personalBuyButtonInLibrary" : ""}`}
                              disabled={disabled}
                              title={
                                !isOwner && inLibrary ? "Click to remove from your library" : undefined
                              }
                              onClick={() => {
                                if (isOwner || libraryBusy) return;
                                setActionError("");
                                setBusyLibraryId(song.id);
                                const action = inLibrary ? removeSong(song) : buySong(song);
                                void action
                                  .catch((e) => {
                                    setActionError(
                                      e instanceof Error ? e.message : "Action failed.",
                                    );
                                  })
                                  .finally(() => setBusyLibraryId(""));
                              }}
                            >
                              {isOwner
                                ? "Owned"
                                : libraryBusy
                                  ? inLibrary
                                    ? "Removing…"
                                    : "Adding…"
                                  : inLibrary
                                    ? "In library"
                                    : "Save"}
                            </button>
                            {isOwner ? (
                              <button
                                type="button"
                                className="secondaryButton dangerButtonOutline"
                                aria-label={`Delete ${song.title}`}
                                onClick={() => setConfirmDeleteId(song.id)}
                              >
                                Delete
                              </button>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })
                : null}
            </div>
            )}
          </div>
          {isOwner ? (
            <div className="profileCard personalAccountCard copiesCard">
              <CopiesPanel />
              <div className="studioAlbumRow">
                <span className="copiesMuted">Artist Studio: sell several of your songs together as one album.</span>
                <ReleaseAlbumButton email={user.email} />
              </div>
            </div>
          ) : null}
          {footer}
        </div>
        {isOwner ? <AddSongModal email={user.email} /> : null}
      </div>
    </div>
  );
}

function ProfileScreen({
  email,
  viewerEmail,
  onBack,
  nowPlaying,
  onPlaySong,
  onChangeAvatar,
}) {
  const { profile, loading } = useUserProfile(email, viewerEmail);
  const user = React.useMemo(() => {
    if (!profile || typeof profile !== "object") return null;
    return normalizeUser(profile);
  }, [profile]);

  if (loading) {
    return (
      <div className="homeViewport">
        <div className="page pageHome pageProfile">
          <div className="topBar topBarHome">
            <div className="topBarHomeInner">
              <button type="button" className="topNavTab topNavTabActive" onClick={onBack}>
                Back
              </button>
            </div>
          </div>
          <div className="content contentHome">
            <div className="feedEmpty">Loading profile…</div>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="homeViewport">
        <div className="page pageHome pageProfile">
          <div className="topBar topBarHome">
            <div className="topBarHomeInner">
              <button type="button" className="topNavTab topNavTabActive" onClick={onBack}>
                Back
              </button>
            </div>
          </div>
          <div className="content contentHome">
            <div className="feedEmpty">Profile not found.</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PersonalAccountLayout
      viewerEmail={viewerEmail}
      user={user}
      songs={Array.isArray(profile?.songs) ? profile.songs : []}
      loading={false}
      isOwner={normalizeEmail(viewerEmail) === user.email}
      onBack={onBack}
      nowPlaying={nowPlaying}
      onPlaySong={onPlaySong}
      onChangeAvatar={onChangeAvatar}
    />
  );
}

// "Delete account" at the bottom of the user's own page: shows exactly what goes and what
// stays, then asks for the password.
function DeleteAccountButton({ token, onDeleted }) {
  const [open, setOpen] = React.useState(false);
  const [info, setInfo] = React.useState(null);
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  const request = React.useCallback(
    async (options = {}) => {
      const res = await fetch(`${API_BASE}/api/account/deletion`, {
        ...options,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || ""}` },
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      return res.json();
    },
    [token],
  );

  React.useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setInfo(null);
    setPassword("");
    setError("");
    request()
      .then((data) => !cancelled && setInfo(data))
      .catch((e) => !cancelled && setError(e?.message || "Could not check your account."));
    return () => {
      cancelled = true;
    };
  }, [open, request]);

  function close() {
    if (!busy) setOpen(false);
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError("");
    try {
      await request({ method: "POST", body: JSON.stringify({ password }) });
      onDeleted();
    } catch (err) {
      setError(err?.message || "Could not delete your account.");
      setBusy(false);
    }
  }

  const songs = (n) => `${n} song${n === 1 ? "" : "s"}`;
  const copies = (n) => `${n} ${n === 1 ? "copy" : "copies"}`;
  const blocked = Boolean(info?.blockers?.length);

  return (
    <div className="deleteAccountRow">
      <button type="button" className="secondaryButton dangerButtonOutline" onClick={() => setOpen(true)}>
        Delete account
      </button>
      {open ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={close}>
            <form
              className="modalCard songOptionsWindow deleteAccountWindow"
              role="dialog"
              aria-modal="true"
              aria-label="Delete account"
              onClick={(e) => e.stopPropagation()}
              onSubmit={onSubmit}
            >
              <div className="deleteAccountTitle">Delete account</div>
              {!info && !error ? <div className="emptyState">Checking your account…</div> : null}
              {blocked ? (
                <>
                  <div className="songDeleteWarning">Before you can delete your account:</div>
                  <ul className="deleteAccountList">
                    {info.blockers.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </>
              ) : null}
              {info && !blocked ? (
                <>
                  <div className="songDeleteWarning">This can’t be undone.</div>
                  <ul className="deleteAccountList">
                    <li>
                      Your profile, playlists, likes and comments
                      {info.songsDeleted ? ` and ${songs(info.songsDeleted)}` : ""} will be deleted.
                    </li>
                    {info.songsKept ? (
                      <li>
                        {songs(info.songsKept)} with sold copies will stay for the people who bought them, without your
                        name. New sales stop.
                      </li>
                    ) : null}
                    {info.copiesOwned ? (
                      <li>
                        {info.copiesOnChain
                          ? `The ${copies(info.copiesOwned)} you own will stay in your wallet, but you won’t be able to play them here.`
                          : `You will lose the ${copies(info.copiesOwned)} you own.`}
                      </li>
                    ) : null}
                    {info.withdrawableEth ? (
                      <li>You still have {info.withdrawableEth} ETH from sales to withdraw. Do that first.</li>
                    ) : null}
                    {info.owedPln ? <li>You are still owed {info.owedPln.toFixed(2)} zł from card sales.</li> : null}
                    <li>If you bought or sold anything, we keep those sales records and your email.</li>
                    {info.copiesOnChain ? <li>Your Privy wallet is not deleted. It stays yours.</li> : null}
                  </ul>
                  <Field label="Your password">
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      disabled={busy}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </Field>
                </>
              ) : null}
              {error ? (
                <div className="heroAvatarError" role="alert">
                  {error}
                </div>
              ) : null}
              <div className="modalActions">
                <button type="button" className="secondaryButton" disabled={busy} onClick={close}>
                  {blocked ? "Close" : "Keep account"}
                </button>
                {info && !blocked ? (
                  <button type="submit" className="secondaryButton dangerButton" disabled={busy || !password}>
                    {busy ? "Deleting…" : "Delete for good"}
                  </button>
                ) : null}
              </div>
            </form>
          </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

function AccountScreen({
  viewerEmail,
  user,
  token,
  onAccountDeleted,
  onBack,
  nowPlaying,
  onPlaySong,
  onChangeAvatar,
}) {
  const { profile, loading } = useUserProfile(user.email, viewerEmail);
  const resolvedUser = React.useMemo(
    () => normalizeUser(profile && typeof profile === "object" ? profile : user),
    [profile, user],
  );
  const songs = Array.isArray(profile?.songs) ? profile.songs : [];

  return (
    <PersonalAccountLayout
      viewerEmail={viewerEmail}
      user={resolvedUser || user}
      songs={songs}
      loading={loading}
      isOwner
      footer={<DeleteAccountButton token={token} onDeleted={onAccountDeleted} />}
      onBack={onBack}
      nowPlaying={nowPlaying}
      onPlaySong={onPlaySong}
      onChangeAvatar={onChangeAvatar}
    />
  );
}

function formatPlayerTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Live state of the shared <audio> element: play/pause, time, length, and seeking.
function usePlayerState(audioRef, src) {
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const [scrub, setScrub] = React.useState(null);

  React.useEffect(() => {
    const audio = audioRef?.current;
    if (!audio) return undefined;
    const sync = () => {
      setPlaying(!audio.paused && !audio.ended);
      setTime(audio.currentTime || 0);
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    };
    sync();
    const events = ["play", "pause", "ended", "timeupdate", "durationchange", "loadedmetadata", "emptied", "seeked"];
    events.forEach((e) => audio.addEventListener(e, sync));
    return () => events.forEach((e) => audio.removeEventListener(e, sync));
  }, [audioRef, src]);

  const shown = scrub ?? time;
  return {
    playing,
    shown,
    duration,
    pct: duration > 0 ? Math.min(100, (shown / duration) * 100) : 0,
    canPlay: Boolean(src),
    togglePlay() {
      const audio = audioRef?.current;
      if (!audio) return;
      if (audio.paused) audio.play().catch(() => {});
      else audio.pause();
    },
    scrubTo(v) {
      setScrub(v);
      if (audioRef?.current) audioRef.current.currentTime = v;
    },
    commitSeek(v) {
      if (audioRef?.current && Number.isFinite(v)) audioRef.current.currentTime = v;
      setTime(v);
      setScrub(null);
    },
    cancelScrub() {
      setScrub(null);
    },
  };
}

function PlayerSeek({ player, className = "" }) {
  return (
    <input
      type="range"
      className={`playerSeek ${className}`}
      min={0}
      max={player.duration || 0}
      step="any"
      value={Math.min(player.shown, player.duration || 0)}
      disabled={!player.duration}
      style={{ "--seek": `${player.pct}%` }}
      aria-label="Seek"
      onChange={(e) => player.scrubTo(Number(e.target.value))}
      onPointerUp={(e) => player.commitSeek(Number(e.currentTarget.value))}
      onKeyUp={(e) => player.commitSeek(Number(e.currentTarget.value))}
      onBlur={player.cancelScrub}
    />
  );
}

const PlayerIcon = {
  play: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.4C8.9 4.3 8 4.8 8 5.6z" /></svg>
  ),
  pause: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.4" /><rect x="14" y="5" width="4" height="14" rx="1.4" /></svg>
  ),
  next: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6.7v10.6c0 .8.9 1.3 1.6.8l7.4-5.3c.6-.4.6-1.2 0-1.6L6.6 5.9C5.9 5.4 5 5.9 5 6.7z" /><rect x="16" y="5.5" width="3" height="13" rx="1.2" /></svg>
  ),
  prev: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.7v10.6c0 .8-.9 1.3-1.6.8L10 12.8c-.6-.4-.6-1.2 0-1.6l7.4-5.3c.7-.5 1.6 0 1.6.8z" /><rect x="5" y="5.5" width="3" height="13" rx="1.2" /></svg>
  ),
  queue: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="2.4" rx="1.2" /><rect x="4" y="10.8" width="16" height="2.4" rx="1.2" /><rect x="4" y="15.6" width="10" height="2.4" rx="1.2" /></svg>
  ),
  dots: (
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="playerIconStroke"><path d="M6 9.5l6 6 6-6" /></svg>
  ),
};

function QueueButton({ queueCount, onOpenQueue, className = "nowPlayingQueueBtn" }) {
  return (
    <button
      type="button"
      className={className}
      onClick={onOpenQueue}
      aria-label={`Show queue (${queueCount} song${queueCount === 1 ? "" : "s"})`}
      title="Show queue"
    >
      {PlayerIcon.queue}
      {queueCount > 0 ? <span className="nowPlayingQueueCount">{queueCount}</span> : null}
    </button>
  );
}

// Thin progress line along the bottom of the small player bar.
function MiniProgress({ audioRef, src }) {
  const player = usePlayerState(audioRef, src);
  return (
    <div
      className="nowPlayingMiniProgress"
      role="progressbar"
      aria-label="Song progress"
      aria-valuemin={0}
      aria-valuemax={Math.round(player.duration) || 0}
      aria-valuenow={Math.round(player.shown) || 0}
      aria-valuetext={`${formatPlayerTime(player.shown)} of ${formatPlayerTime(player.duration)}`}
    >
      <div className="nowPlayingMiniProgressFill" style={{ width: `${player.pct}%` }} />
    </div>
  );
}

// Play/pause in the small player bar.
function MiniPlayButton({ audioRef, src }) {
  const player = usePlayerState(audioRef, src);
  return (
    <button
      type="button"
      className="playerPlayBtn nowPlayingMiniPlay"
      onClick={player.togglePlay}
      disabled={!player.canPlay}
      aria-label={player.playing ? "Pause" : "Play"}
      title={player.playing ? "Pause" : "Play"}
    >
      {player.playing ? PlayerIcon.pause : PlayerIcon.play}
    </button>
  );
}

// Full-screen player: rolls up from the bottom when you tap the song in the player bar.
// Big cover, seek bar, previous / play / next, queue, ⋯ for song details, and a
// chevron (or a swipe down) to roll it back down.
function FullPlayer({ song, audioRef, src, preview, onClose, onSkipNext, onSkipPrev, nextInQueue, queueCount, onOpenQueue }) {
  const player = usePlayerState(audioRef, src);
  const [closing, setClosing] = React.useState(false);
  const [drag, setDrag] = React.useState(0);
  const dragRef = React.useRef(null);

  const close = React.useCallback(() => setClosing(true), []);
  React.useEffect(() => {
    if (!closing) return undefined;
    const t = setTimeout(onClose, 450); // in case the transition end never fires
    return () => clearTimeout(t);
  }, [closing, onClose]);

  React.useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !document.querySelector(".modalBackdrop")) close();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [close]);

  // Swipe down anywhere outside the controls to roll the player down.
  function onPointerDown(e) {
    if (e.target.closest("button, input, a")) return;
    dragRef.current = { y: e.clientY, t: performance.now() };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // pointer already gone; the drag still works without capture
    }
  }
  function onPointerMove(e) {
    if (!dragRef.current) return;
    setDrag(Math.max(0, e.clientY - dragRef.current.y));
  }
  function onPointerUp(e) {
    if (!dragRef.current) return;
    const dy = Math.max(0, e.clientY - dragRef.current.y);
    const speed = dy / Math.max(1, performance.now() - dragRef.current.t);
    dragRef.current = null;
    if (dy > 140 || (dy > 40 && speed > 0.6)) close();
    else setDrag(0);
  }

  const artwork = song.artworkFileId ? `${API_BASE}/api/artwork/${song.artworkFileId}` : "";
  return (
    <ModalPortal>
      <div
        className={`fullPlayer ${closing ? "fullPlayerClosing" : ""} ${drag && !closing ? "fullPlayerDragging" : ""}`}
        style={drag ? { transform: `translateY(${drag}px)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={`Now playing: ${song.title}`}
        onTransitionEnd={(e) => {
          if (closing && e.target === e.currentTarget && e.propertyName === "transform") onClose();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {artwork ? <div className="fullPlayerBackdrop" style={{ backgroundImage: `url(${artwork})` }} aria-hidden="true" /> : null}
        <div className="fullPlayerInner">
          <div className="fullPlayerTop">
            <button type="button" className="fullPlayerIconBtn" onClick={close} aria-label="Roll down player" title="Roll down">
              {PlayerIcon.down}
            </button>
            <div className="fullPlayerLabel">Now playing</div>
            <button
              type="button"
              className="fullPlayerIconBtn"
              onClick={() => openSongDetails(song)}
              aria-label={`Song details: ${song.title}`}
              title="Song details"
            >
              {PlayerIcon.dots}
            </button>
          </div>

          <div className="fullPlayerCoverWrap">
            {artwork ? (
              <img className={`fullPlayerCover ${player.playing ? "" : "fullPlayerCoverPaused"}`} src={artwork} alt="" draggable="false" />
            ) : (
              <div className="fullPlayerCover fullPlayerCoverEmpty">♪</div>
            )}
          </div>

          <div className="fullPlayerMeta">
            <div className="fullPlayerTitle">{song.title}</div>
            {song.ownerEmail ? (
              <button
                type="button"
                className="fullPlayerArtist fullPlayerArtistLink"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("sc22-open-profile", { detail: { email: song.ownerEmail } }));
                  close();
                }}
                aria-label={`Open profile of ${song.ownerName || song.ownerEmail}`}
              >
                {formatHandle(song.ownerName || String(song.ownerEmail).split("@")[0])}
              </button>
            ) : (
              <div className="fullPlayerArtist">{formatHandle(song.ownerName || "")}</div>
            )}
          </div>

          <div className="fullPlayerSeekRow">
            <PlayerSeek player={player} className="fullPlayerSeek" />
            <div className="fullPlayerTimes">
              <span>{formatPlayerTime(player.shown)}</span>
              <span>{formatPlayerTime(player.duration)}</span>
            </div>
          </div>

          <div className="fullPlayerControls">
            <QueueButton queueCount={queueCount} onOpenQueue={onOpenQueue} className="fullPlayerSideBtn" />
            <button type="button" className="fullPlayerSkipBtn" onClick={() => onSkipPrev?.()} aria-label="Previous song (or back to the start)" title="Previous">
              {PlayerIcon.prev}
            </button>
            <button
              type="button"
              className="fullPlayerPlayBtn"
              onClick={player.togglePlay}
              disabled={!player.canPlay}
              aria-label={player.playing ? "Pause" : "Play"}
            >
              {player.playing ? PlayerIcon.pause : PlayerIcon.play}
            </button>
            <button
              type="button"
              className="fullPlayerSkipBtn"
              onClick={() => onSkipNext?.()}
              disabled={queueCount === 0}
              aria-label={nextInQueue ? `Skip to next: ${nextInQueue.title}` : "Skip to next (queue empty)"}
              title={nextInQueue ? `Next: ${nextInQueue.title}` : "Queue is empty"}
            >
              {PlayerIcon.next}
            </button>
            <span className="fullPlayerSideBtn fullPlayerSpacer" aria-hidden="true" />
          </div>

          {nextInQueue ? <div className="fullPlayerNext">Next: {nextInQueue.title}</div> : null}
          {preview ? (
            <div className="nowPlayingPreview fullPlayerPreview">
              <span>30-second preview</span>
              <BuyCopyButton song={song} compact />
            </div>
          ) : null}
        </div>
      </div>
    </ModalPortal>
  );
}

function NowPlayingDock({
  song,
  onPlaySong,
  onClear,
  onSkipNext,
  onSkipPrev,
  audioRef,
  nextInQueue = null,
  queueCount = 0,
  queue = [],
  onMoveQueueItem,
  onRemoveQueueItem,
  onPlayQueueItem,
}) {
  const [queueOpen, setQueueOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const stream = useStreamSource(song);

  React.useEffect(() => {
    if (!song) {
      setQueueOpen(false);
      setExpanded(false);
    }
  }, [song]);

  // The stream URL (signed full track or preview) resolves asynchronously.
  React.useEffect(() => {
    if (stream.src && audioRef?.current) audioRef.current.play().catch(() => {});
  }, [stream.src]); // eslint-disable-line react-hooks/exhaustive-deps

  // Publish the player's height (--player-space) so pages like For you keep clear of it.
  const dockRef = React.useRef(null);
  const hasSong = Boolean(song);
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    const el = dockRef.current;
    if (!el) {
      root.style.setProperty("--player-space", "0px");
      return undefined;
    }
    const update = () => {
      const top = el.getBoundingClientRect().top;
      root.style.setProperty("--player-space", `${Math.max(0, Math.ceil(window.innerHeight - top))}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      root.style.setProperty("--player-space", "0px");
    };
  }, [hasSong]);

  // Swipe the bar down to close the player (a drag never counts as a tap).
  const swipeRef = React.useRef(null);
  // React passes events from the full-screen player and the queue window (portals)
  // up through the bar too: only touches that start on the bar itself count.
  const onBar = (e) => Boolean(dockRef.current?.contains(e.target));
  function onDockPointerDown(e) {
    if (!onBar(e) || e.target.closest(".nowPlayingMiniPlay")) return;
    swipeRef.current = { y: e.clientY, dy: 0 };
  }
  function onDockPointerMove(e) {
    const sw = swipeRef.current;
    if (!sw) return;
    sw.dy = Math.max(0, e.clientY - sw.y);
    if (dockRef.current) {
      dockRef.current.style.transition = "none";
      dockRef.current.style.transform = sw.dy ? `translateY(${sw.dy}px)` : "";
      dockRef.current.style.opacity = String(Math.max(0.3, 1 - sw.dy / 160));
    }
  }
  function onDockPointerUp() {
    const sw = swipeRef.current;
    if (!sw) return;
    const el = dockRef.current;
    if (el) el.style.transition = "transform 200ms ease-out, opacity 200ms ease-out";
    if (sw.dy > 60) {
      if (el) {
        el.style.transform = "translateY(140%)";
        el.style.opacity = "0";
      }
      setTimeout(onClear, 200);
    } else if (el) {
      el.style.transform = "";
      el.style.opacity = "";
    }
    if (sw.dy <= 8) swipeRef.current = null;
    else setTimeout(() => (swipeRef.current = null), 0);
  }

  if (!song) return null;
  return (
    <div
      className="nowPlayingDock"
      ref={dockRef}
      onPointerDown={onDockPointerDown}
      onPointerMove={onDockPointerMove}
      onPointerUp={onDockPointerUp}
      onPointerCancel={onDockPointerUp}
      onClickCapture={(e) => {
        if (onBar(e) && swipeRef.current && swipeRef.current.dy > 8) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      <button
        type="button"
        className="nowPlayingArtworkButton"
        onClick={() => setExpanded(true)}
        aria-label={`Open full-screen player: ${song.title}`}
      >
        {song.artworkFileId ? (
          <img className="nowPlayingArtwork" src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
        ) : (
          <div className="nowPlayingArtworkPlaceholder" />
        )}
      </button>
      <div
        className="nowPlayingMeta nowPlayingMetaOpen"
        role="button"
        tabIndex={0}
        aria-label={`Open full-screen player: ${song.title}`}
        onClick={() => setExpanded(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded(true);
          }
        }}
      >
        <div className="nowPlayingTitle">{song.title}</div>
        {stream.preview ? <div className="nowPlayingMiniPreview">30-second preview</div> : null}
      </div>
      <audio ref={audioRef} className="nowPlayingAudio" preload="metadata" src={stream.src || undefined} />
      <MiniPlayButton audioRef={audioRef} src={stream.src} />
      <MiniProgress audioRef={audioRef} src={stream.src} />
      {expanded ? (
        <FullPlayer
          song={song}
          audioRef={audioRef}
          src={stream.src}
          preview={stream.preview}
          onClose={() => setExpanded(false)}
          onSkipNext={onSkipNext}
          onSkipPrev={onSkipPrev}
          nextInQueue={nextInQueue}
          queueCount={queueCount}
          onOpenQueue={() => setQueueOpen(true)}
        />
      ) : null}
      {queueOpen ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={() => setQueueOpen(false)}>
            <div
              className="modalCard queueWindowCard"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="playlistWindowHeader">
                <div className="playlistContentsTitle">
                  Queue{queue.length ? ` (${queue.length})` : ""}
                </div>
                <button
                  type="button"
                  className="secondaryButton playlistWindowClose"
                  onClick={() => setQueueOpen(false)}
                >
                  Close
                </button>
              </div>

              <div className="queueNowRow">
                <div className="queueArtwork" aria-hidden="true">
                  {song.artworkFileId ? (
                    <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
                  ) : (
                    <div className="queueArtworkPlaceholder" />
                  )}
                </div>
                <div className="queueNowMeta">
                  <div className="queueNowLabel">Now playing</div>
                  <div className="queueItemTitle">{song.title}</div>
                </div>
              </div>

              {!queue.length ? (
                <div className="mutedText">
                  Queue is empty. Use “Add to queue” from a song’s ••• menu.
                </div>
              ) : (
                <div className="queueList">
                  {queue.map((item, index) => (
                    <div className="queueItem" key={`${item.id}-${index}`}>
                      <button
                        type="button"
                        className="queueItemMain"
                        onClick={() => onPlayQueueItem?.(index)}
                        title="Play now"
                      >
                        <span className="queueItemIndex">{index + 1}</span>
                        <span className="queueArtwork" aria-hidden="true">
                          {item.artworkFileId ? (
                            <img src={`${API_BASE}/api/artwork/${item.artworkFileId}`} alt="" />
                          ) : (
                            <span className="queueArtworkPlaceholder" />
                          )}
                        </span>
                        <span className="queueItemTitle">{item.title}</span>
                      </button>
                      <div className="queueItemActions">
                        <button
                          type="button"
                          className="queueMiniBtn"
                          onClick={() => onMoveQueueItem?.(index, -1)}
                          disabled={index === 0}
                          aria-label="Move up"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="queueMiniBtn"
                          onClick={() => onMoveQueueItem?.(index, 1)}
                          disabled={index === queue.length - 1}
                          aria-label="Move down"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          className="queueMiniBtn queueMiniBtnRemove"
                          onClick={() => onRemoveQueueItem?.(index)}
                          aria-label="Remove from queue"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

// Duration lets the server cut an accurate 30-second preview for songs on sale.
function readAudioDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = new Audio();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) ? value : 0);
    };
    el.preload = "metadata";
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    setTimeout(() => done(el.duration), 5000);
    el.src = url;
  });
}

let albumTrackKey = 0;
const newAlbumTrack = () => ({ key: ++albumTrackKey, title: "", file: null });

function AddSongModal({ email }) {
  const [open, setOpen] = React.useState(false);
  const [releaseType, setReleaseType] = React.useState("single");
  const [tracks, setTracks] = React.useState(() => [newAlbumTrack(), newAlbumTrack()]);
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [tags, setTags] = React.useState("");
  const [artwork, setArtwork] = React.useState(null);
  const [audio, setAudio] = React.useState(null);
  const [pricePln, setPricePln] = React.useState("19");
  const [priceEth, setPriceEth] = React.useState("0.002");
  const [copies, setCopies] = React.useState("100");
  const [royalty, setRoyalty] = React.useState("5");
  const [rights, setRights] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const config = useNftConfig();
  const chain = config?.mode === "chain";

  React.useEffect(() => {
    function onOpen() {
      setOpen(true);
      setError("");
      setReleaseType("single");
      setTracks([newAlbumTrack(), newAlbumTrack()]);
      setTitle("");
      setDescription("");
      setTags("");
      setArtwork(null);
      setAudio(null);
      setPricePln("19");
      setPriceEth("0.002");
      setCopies("100");
      setRoyalty("5");
      setRights(false);
    }
    window.addEventListener("open-add-song", onOpen);
    return () => window.removeEventListener("open-add-song", onOpen);
  }, []);

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    const isAlbum = releaseType === "album";
    if (!title.trim()) {
      setError(isAlbum ? "Enter the album title." : "Enter a title.");
      return;
    }
    if (isAlbum) {
      if (tracks.length < 2) {
        setError("An album needs at least two tracks.");
        return;
      }
      const missing = tracks.findIndex((t) => !t.title.trim() || !t.file);
      if (missing >= 0) {
        setError(`Track ${missing + 1} needs a title and an audio file.`);
        return;
      }
    } else if (!audio) {
      setError("Select a WAV/MP3 file.");
      return;
    }
    const price = Number(String(pricePln).replace(",", "."));
    if (!Number.isFinite(price) || price < 2 || price > 10000) {
      setError("Price must be between 2 and 10 000 zł.");
      return;
    }
    const copyCount = Number(copies);
    if (!Number.isInteger(copyCount) || copyCount < 1 || copyCount > 1000000) {
      setError("Number of copies must be a whole number from 1 to 1 000 000.");
      return;
    }
    const royaltyPct = Number(String(royalty).replace(",", "."));
    if (!Number.isFinite(royaltyPct) || royaltyPct < 0 || royaltyPct > 10) {
      setError("Resale royalty must be between 0% and 10%.");
      return;
    }
    if (!rights) {
      setError("Confirm you hold the rights to this music.");
      return;
    }
    setBusy(true);
    try {
      await ensureWalletReady(); // sales are paid to it
      const fd = new FormData();
      fd.set("email", email);
      fd.set("title", title.trim());
      fd.set("description", description.trim());
      fd.set("tags", tags.trim());
      fd.set("pricePln", String(price));
      fd.set("maxSupply", String(copyCount));
      fd.set("royaltyBps", String(Math.round(royaltyPct * 100)));
      if (chain) fd.set("priceEth", String(priceEth).replace(",", ".").trim());
      fd.set("acceptTerms", "true");
      if (artwork) fd.set("artwork", artwork);
      if (isAlbum) {
        fd.set("releaseType", "album");
        for (const [i, t] of tracks.entries()) {
          fd.set(`track_${i}_title`, t.title.trim());
          const d = await readAudioDuration(t.file);
          if (d) fd.set(`track_${i}_duration`, String(Math.round(d)));
        }
        // Files last, so the server has every track's fields when the uploads arrive.
        tracks.forEach((t, i) => fd.set(`track_${i}_audio`, t.file));
      } else {
        const durationSec = await readAudioDuration(audio);
        if (durationSec) fd.set("durationSec", String(Math.round(durationSec)));
        fd.set("audio", audio);
      }
      const res = await fetch(`${API_BASE}/api/songs`, { method: "POST", body: fd });
      if (!res.ok) {
        const msg = await readErrorMessage(res);
        setError(msg || "Upload failed.");
        return;
      }
      setOpen(false);
      window.dispatchEvent(new CustomEvent("refresh-songs"));
      emitNftRefresh();
    } catch (err) {
      setError(walletErrorText(err, "Upload failed."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  return (
    <ModalPortal>
    <div className="modalBackdrop" onClick={() => setOpen(false)}>
      <div className="modalCard" onClick={(e) => e.stopPropagation()}>
        <div className="modalTitle">{releaseType === "album" ? "Add album" : "Add song"}</div>
        <form className="form" onSubmit={onSubmit}>
          <div className="releaseTypeSwitch" role="radiogroup" aria-label="Release type">
            {[
              ["single", "Single", "One song, one NFT"],
              ["album", "Album", "Several songs, one NFT"],
            ].map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={releaseType === value}
                className={`releaseTypeOption ${releaseType === value ? "isActive" : ""}`}
                onClick={() => setReleaseType(value)}
              >
                <span className="releaseTypeLabel">{label}</span>
                <span className="releaseTypeHint">{hint}</span>
              </button>
            ))}
          </div>
          <Field label={releaseType === "album" ? "Album title" : "Title"}>
            <input
              placeholder={releaseType === "album" ? "Album title" : "Song title"}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <Field label="Description">
            <textarea placeholder="Short description" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label="Tags">
            <input
              placeholder="#chill #lofi #demo"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </Field>
          <Field label={releaseType === "album" ? "Album cover" : "Artwork"}>
            <input type="file" accept="image/*" onChange={(e) => setArtwork(e.target.files?.[0] || null)} />
          </Field>
          {releaseType === "album" ? (
            <div className="albumTracks">
              <div className="albumTracksHeading">
                Tracks <span className="albumTracksCount">{tracks.length}</span>
              </div>
              <ol className="albumTrackList">
                {tracks.map((t, i) => (
                  <li key={t.key} className="albumTrackItem">
                    <span className="albumTrackNo">{i + 1}</span>
                    <div className="albumTrackFields">
                      <input
                        placeholder={`Track ${i + 1} title`}
                        aria-label={`Track ${i + 1} title`}
                        value={t.title}
                        onChange={(e) =>
                          setTracks((all) => all.map((x) => (x.key === t.key ? { ...x, title: e.target.value } : x)))
                        }
                      />
                      <input
                        type="file"
                        accept="audio/wav,audio/mpeg"
                        aria-label={`Track ${i + 1} audio`}
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null;
                          setTracks((all) =>
                            all.map((x) =>
                              x.key === t.key
                                ? { ...x, file, title: x.title || (file ? file.name.replace(/\.[^.]+$/, "") : "") }
                                : x,
                            ),
                          );
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="albumTrackRemove"
                      aria-label={`Remove track ${i + 1}`}
                      disabled={tracks.length <= 2}
                      onClick={() => setTracks((all) => all.filter((x) => x.key !== t.key))}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="secondaryButton albumAddTrack"
                disabled={tracks.length >= 50}
                onClick={() => setTracks((all) => [...all, newAlbumTrack()])}
              >
                + Add track
              </button>
            </div>
          ) : (
            <Field label="Audio (wav/mp3)">
              <input type="file" accept="audio/wav,audio/mpeg" onChange={(e) => setAudio(e.target.files?.[0] || null)} />
            </Field>
          )}
          <div className="addSongNftHeading">NFT edition</div>
          <div className="albumFieldsRow">
            <Field label="Price (zł)">
              <input inputMode="decimal" value={pricePln} onChange={(e) => setPricePln(e.target.value)} />
            </Field>
            <Field label="Number of copies">
              <input inputMode="numeric" value={copies} onChange={(e) => setCopies(e.target.value.replace(/[^0-9]/g, ""))} />
            </Field>
          </div>
          <div className="albumFieldsRow">
            {chain ? (
              <Field label="Price in ETH">
                <input inputMode="decimal" value={priceEth} onChange={(e) => setPriceEth(e.target.value)} />
              </Field>
            ) : null}
            <Field label="Resale royalty (%, max 10)">
              <input inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} />
            </Field>
          </div>
          <div className="purchaseNote">
            {releaseType === "album" ? (
              <>
                The whole album is one NFT: only {copies || "…"} copies will ever exist, and one copy unlocks all{" "}
                {tracks.length} tracks. Everyone else hears a {config?.previewSeconds ?? 30}-second preview of each track.
                Once a copy is sold, the album&apos;s tracks can&apos;t be deleted.
              </>
            ) : (
              <>
                Every song is released as an NFT: only {copies || "…"} copies will ever exist. Buyers own a copy and get the
                full track; everyone else hears a {config?.previewSeconds ?? 30}-second preview. Once a copy is sold, the song
                can&apos;t be deleted.
              </>
            )}
          </div>
          <label className="purchaseConsent">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
            <span>I own the rights to this recording and composition (or have a licence to sell it).</span>
          </label>
          {error ? <div className="error">{error}</div> : null}
          <div className="modalActions">
            <button type="button" className="secondaryButton" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="primaryButton" disabled={busy}>
              {busy ? "Publishing…" : releaseType === "album" ? "Publish album NFT" : "Publish NFT"}
            </button>
          </div>
        </form>
      </div>
    </div>
    </ModalPortal>
  );
}

function SongArea({ email, onPlaySong }) {
  return <OwnSongList email={email} onPlaySong={onPlaySong} />;
}

function OwnSongList({ email, onPlaySong }) {
  const { songs, loading, reload } = useSongs(email);
  const [menuSongId, setMenuSongId] = React.useState("");
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState("");
  const menuSong = songs.find((x) => x.id === menuSongId) || null;

  function closeMenu() {
    if (deleting) return;
    setMenuSongId("");
    setConfirmDelete(false);
    setError("");
  }

  async function handleDelete(song) {
    setError("");
    setDeleting(true);
    try {
      await requestDeleteSong({ email, songId: song.id });
      setMenuSongId("");
      setConfirmDelete(false);
      await reload();
      window.dispatchEvent(new CustomEvent("refresh-songs"));
      window.dispatchEvent(new CustomEvent("refresh-playlists"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete song.");
    } finally {
      setDeleting(false);
    }
  }

  if (loading) return <div className="emptyState">Loading…</div>;
  if (!songs.length) return <div className="emptyState">No songs yet.</div>;

  return (
    <div className="songMiniList">
      {songs.map((s) => (
        <div
          key={s.id}
          className="songMiniItem songMiniMainButton songPlayRow"
          {...songPlayRowProps(s, () => onPlaySong(s, { toggle: true }))}
        >
          <div className="songMiniThumb" aria-hidden="true">
            {s.artworkFileId ? (
              <img src={`${API_BASE}/api/artwork/${s.artworkFileId}`} alt="" />
            ) : (
              <div className="songMiniThumbPlaceholder" />
            )}
          </div>
          <div className="songMiniTitle">{s.title}</div>
          <span className="songRowButtons">
            <AddToQueueButton song={s} />
            <button
              type="button"
              className="songInfoButton"
              aria-label={`Options: ${s.title}`}
              title="Options"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDelete(false);
                setError("");
                setMenuSongId(s.id);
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
          </span>
        </div>
      ))}
      {menuSong ? (
        <ModalPortal>
          <div className="modalBackdrop" onClick={closeMenu}>
            <div className="modalCard songOptionsWindow" onClick={(e) => e.stopPropagation()}>
              <div className="songOptionsHeader">
                <div className="songMiniThumb" aria-hidden="true">
                  {menuSong.artworkFileId ? (
                    <img src={`${API_BASE}/api/artwork/${menuSong.artworkFileId}`} alt="" />
                  ) : (
                    <div className="songMiniThumbPlaceholder" />
                  )}
                </div>
                <div className="songMiniMeta">
                  <div className="songMiniTitle">{menuSong.title}</div>
                  <div className="songMiniOwner">Your song</div>
                </div>
              </div>
              <div className="songOptionsTitle">Options</div>
              {confirmDelete ? (
                <>
                  <div className="songDeleteWarning">
                    Delete “{menuSong.title}” for good? This can’t be undone.
                  </div>
                  <button
                    type="button"
                    className="secondaryButton dangerButton songOptionsQueueButton"
                    disabled={deleting}
                    onClick={() => void handleDelete(menuSong)}
                  >
                    {deleting ? "Deleting…" : "Yes, delete song"}
                  </button>
                  <button
                    type="button"
                    className="secondaryButton songOptionsQueueButton"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    Keep it
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="secondaryButton songOptionsQueueButton"
                    onClick={() => {
                      const song = menuSong;
                      closeMenu();
                      openSongDetails(song);
                    }}
                  >
                    ⓘ Song info
                  </button>
                  <button
                    type="button"
                    className="secondaryButton songOptionsQueueButton"
                    disabled={!menuSong.audioFileId}
                    onClick={() => {
                      addToQueue(menuSong);
                      closeMenu();
                    }}
                  >
                    ▶ Add to queue
                  </button>
                  <button
                    type="button"
                    className="secondaryButton dangerButtonOutline songOptionsQueueButton"
                    onClick={() => setConfirmDelete(true)}
                  >
                    Delete song
                  </button>
                </>
              )}
              {error ? <div className="heroAvatarError">{error}</div> : null}
              <div className="modalActions">
                <button type="button" className="secondaryButton" disabled={deleting} onClick={closeMenu}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

function useLongPress(onLongPress, { delay = 480 } = {}) {
  const timerRef = React.useRef(null);
  const firedRef = React.useRef(false);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const start = React.useCallback(() => {
    firedRef.current = false;
    clearTimer();
    timerRef.current = setTimeout(() => {
      firedRef.current = true;
      onLongPress();
    }, delay);
  }, [clearTimer, delay, onLongPress]);

  const cancel = React.useCallback(() => {
    clearTimer();
  }, [clearTimer]);

  const onClickCapture = React.useCallback((e) => {
    if (firedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      firedRef.current = false;
    }
  }, []);

  return {
    onPointerDown: start,
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e) => e.preventDefault(),
    onClickCapture,
  };
}

// "Add to playlist" button that expands into a tappable list of every playlist.
// `onAdd(playlistId)` should return a promise.
function PlaylistPickerButton({ playlists = [], onAdd }) {
  const [open, setOpen] = React.useState(false);
  const [busyId, setBusyId] = React.useState("");
  const [doneName, setDoneName] = React.useState("");
  const [error, setError] = React.useState("");

  async function pick(playlist) {
    if (busyId) return;
    setBusyId(playlist.id);
    setError("");
    try {
      await onAdd(playlist.id);
      setDoneName(playlist.name);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add song.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="playlistPicker">
      <button
        type="button"
        className="secondaryButton playlistPickerToggle"
        onClick={() => {
          setDoneName("");
          setError("");
          setOpen((v) => !v);
        }}
      >
        Add to playlist <span aria-hidden="true">{open ? "▲" : "▾"}</span>
      </button>
      {doneName ? (
        <div className="playlistPickerDone">Added to “{doneName}” ✓</div>
      ) : null}
      {error ? <div className="error">{error}</div> : null}
      {open ? (
        playlists.length ? (
          <div className="playlistPickerList">
            {playlists.map((playlist) => (
              <button
                key={playlist.id}
                type="button"
                className="playlistPickerItem"
                disabled={Boolean(busyId)}
                onClick={() => void pick(playlist)}
              >
                <span className="playlistPickerItemName">{playlist.name}</span>
                <span className="playlistPickerItemCount">
                  {busyId === playlist.id
                    ? "Adding…"
                    : Array.isArray(playlist.songIds)
                      ? playlist.songIds.length
                      : 0}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="mutedText">Create a playlist first.</div>
        )
      ) : null}
    </div>
  );
}

function LibrarySongRow({
  song,
  playlists,
  isMenuOpen,
  onPlaySong,
  onAddToQueue,
  onToggleMenu,
  onOpenMenu,
  onCloseMenu,
  onAddToPlaylist,
}) {
  const longPress = useLongPress(onOpenMenu);

  return (
    <div className="songLibraryRow">
      <div className="songLibraryCard">
        <div
          className="songMiniItem songLibraryItem songPlayRow"
          {...songPlayRowProps(song, () => onPlaySong(song, { toggle: true }))}
          {...longPress}
        >
          <div className="songMiniThumb" aria-hidden="true">
            {song.artworkFileId ? (
              <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
            ) : (
              <div className="songMiniThumbPlaceholder" />
            )}
          </div>
          <div className="songMiniMeta">
            <div className="songMiniTitle">{song.title}</div>
            <div className="songMiniOwner">
              {formatHandle(song.ownerName || song.ownerEmail || "user")}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="secondaryButton songMenuTrigger"
          onClick={onToggleMenu}
          aria-label="Song options"
        >
          ...
        </button>
      </div>
      {isMenuOpen ? (
        <ModalPortal>
        <div className="modalBackdrop" onClick={onCloseMenu}>
          <div className="modalCard songOptionsWindow" onClick={(e) => e.stopPropagation()}>
            <div className="songOptionsHeader">
              <div className="songMiniThumb" aria-hidden="true">
                {song.artworkFileId ? (
                  <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
                ) : (
                  <div className="songMiniThumbPlaceholder" />
                )}
              </div>
              <div className="songMiniMeta">
                <div className="songMiniTitle">{song.title}</div>
                <div className="songMiniOwner">
                  {formatHandle(song.ownerName || song.ownerEmail || "user")}
                </div>
              </div>
            </div>
            <div className="songOptionsTitle">Options</div>
            <button
              type="button"
              className="secondaryButton songOptionsQueueButton"
              onClick={() => {
                onCloseMenu();
                openSongDetails(song);
              }}
            >
              ⓘ Song info
            </button>
            <button
              type="button"
              className="secondaryButton songOptionsQueueButton"
              disabled={!song.audioFileId}
              onClick={() => {
                onAddToQueue?.(song);
                onCloseMenu();
              }}
            >
              ▶ Add to queue
            </button>
            <PlaylistPickerButton playlists={playlists} onAdd={onAddToPlaylist} />
            <div className="modalActions">
              <button type="button" className="secondaryButton" onClick={onCloseMenu}>
                Close
              </button>
            </div>
          </div>
        </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

const LIKED_PLAYLIST_ID = "__liked__";

function LibraryArea({
  songs,
  loading,
  playlists,
  playlistsLoading,
  likedSongs = [],
  likedLoading = false,
  allSongs = [],
  allSongsLoading = false,
  onPlaySong,
  onAddToQueue,
  onPlayFromList,
  onCreatePlaylist,
  onAddSongToPlaylist,
}) {
  const [draftName, setDraftName] = React.useState("");
  const [busyCreate, setBusyCreate] = React.useState(false);
  const [openMenuSongId, setOpenMenuSongId] = React.useState("");
  const [openPlaylistId, setOpenPlaylistId] = React.useState("");
  const [playlistsIndexOpen, setPlaylistsIndexOpen] = React.useState(false);
  const [playlistFromIndex, setPlaylistFromIndex] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    if (!Array.isArray(playlists) || !playlists.length) {
      setOpenMenuSongId("");
    }
  }, [playlists]);

  async function handleCreatePlaylist() {
    setError("");
    setBusyCreate(true);
    try {
      const created = await onCreatePlaylist(draftName);
      setDraftName("");
      if (created?.id) setOpenPlaylistId(created.id);
      setOpenMenuSongId("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create playlist.");
    } finally {
      setBusyCreate(false);
    }
  }

  function closePlaylistWindow() {
    setOpenPlaylistId("");
    if (playlistFromIndex) {
      setPlaylistFromIndex(false);
      setPlaylistsIndexOpen(true);
    }
  }

  const isLikedView = openPlaylistId === LIKED_PLAYLIST_ID;

  const openPlaylist = React.useMemo(
    () =>
      isLikedView ? null : playlists.find((playlist) => playlist.id === openPlaylistId) || null,
    [isLikedView, openPlaylistId, playlists],
  );

  const openPlaylistSongs = React.useMemo(() => {
    if (isLikedView) return likedSongs;
    if (!openPlaylist || !Array.isArray(openPlaylist.songIds)) return [];
    const ids = new Set(openPlaylist.songIds);
    return allSongs.filter((song) => ids.has(song.id));
  }, [isLikedView, likedSongs, openPlaylist, allSongs]);

  return (
    <div className="librarySection">
      <div className="sectionTitleRow">
        <div className="sectionTitle">My library</div>
        <button
          type="button"
          className="secondaryButton libraryCreateButton"
          onClick={() => {
            void handleCreatePlaylist();
          }}
          disabled={busyCreate}
        >
          {busyCreate ? "Creating…" : "Create playlist"}
        </button>
      </div>

      <div className="libraryCreateRow">
        <input
          className="libraryPlaylistInput"
          placeholder="Playlist name"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
        />
      </div>

      <div className="libraryPlaylistSummary">
        <button
          type="button"
          className={`playlistChip playlistChipLiked ${isLikedView ? "playlistChipActive" : ""}`}
          onClick={() => setOpenPlaylistId(LIKED_PLAYLIST_ID)}
        >
          <span className="playlistChipIcon">♥</span> Liked ({likedSongs.length})
          <span className="playlistChipEnter" aria-hidden="true">→</span>
        </button>
        <button
          type="button"
          className={`playlistChip ${playlistsIndexOpen ? "playlistChipActive" : ""}`}
          onClick={() => setPlaylistsIndexOpen(true)}
        >
          Playlists ({playlists.length})
          <span className="playlistChipEnter" aria-hidden="true">→</span>
        </button>
      </div>

      {error ? <div className="heroAvatarError">{error}</div> : null}
      {loading ? <div className="emptyState">Loading…</div> : null}
      {!loading && !songs.length ? <div className="emptyState">No owned songs in your library yet.</div> : null}

      {!loading && songs.length ? (
        <div className="songMiniList songLibraryList">
          {songs.map((song) => (
            <LibrarySongRow
              key={song.id}
              song={song}
              playlists={playlists}
              isMenuOpen={openMenuSongId === song.id}
              onPlaySong={onPlaySong}
              onAddToQueue={onAddToQueue}
              onToggleMenu={() =>
                setOpenMenuSongId((prev) => (prev === song.id ? "" : song.id))
              }
              onOpenMenu={() => setOpenMenuSongId(song.id)}
              onCloseMenu={() => setOpenMenuSongId("")}
              onAddToPlaylist={(playlistId) => onAddSongToPlaylist(playlistId, song.id)}
            />
          ))}
        </div>
      ) : null}

      {playlistsIndexOpen ? (
        <ModalPortal>
        <div className="modalBackdrop" onClick={() => setPlaylistsIndexOpen(false)}>
          <div className="modalCard playlistWindowCard" onClick={(e) => e.stopPropagation()}>
            <div className="playlistWindowHeader">
              <div className="playlistContentsTitle">Playlists</div>
              <button
                type="button"
                className="secondaryButton playlistWindowClose"
                onClick={() => setPlaylistsIndexOpen(false)}
              >
                ← Back
              </button>
            </div>
            {playlistsLoading ? (
              <div className="mutedText">Loading playlists…</div>
            ) : !playlists.length ? (
              <div className="mutedText">Create your first playlist to organize songs.</div>
            ) : (
              <div className="playlistContentsList">
                {playlists.map((playlist) => (
                  <button
                    key={playlist.id}
                    type="button"
                    className="playlistChip playlistIndexItem"
                    onClick={() => {
                      setOpenPlaylistId(playlist.id);
                      setPlaylistFromIndex(true);
                      setPlaylistsIndexOpen(false);
                    }}
                  >
                    <span className="playlistIndexItemName">{playlist.name}</span>
                    <span className="playlistIndexItemCount">
                      {Array.isArray(playlist.songIds) ? playlist.songIds.length : 0}
                    </span>
                    <span className="playlistChipEnter" aria-hidden="true">→</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        </ModalPortal>
      ) : null}

      {openPlaylist || isLikedView ? (
        <ModalPortal>
        <div className="modalBackdrop" onClick={closePlaylistWindow}>
          <div className="modalCard playlistWindowCard" onClick={(e) => e.stopPropagation()}>
            <div className="playlistWindowHeader">
              <div className="playlistContentsTitle">
                {isLikedView ? "♥ Liked" : openPlaylist.name}
              </div>
              <button
                type="button"
                className="secondaryButton playlistWindowClose"
                onClick={closePlaylistWindow}
              >
                ← Back
              </button>
            </div>
            {isLikedView && likedLoading ? (
              <div className="mutedText">Loading liked songs…</div>
            ) : !isLikedView && allSongsLoading ? (
              <div className="mutedText">Loading playlist…</div>
            ) : !openPlaylistSongs.length ? (
              <div className="mutedText">
                {isLikedView ? "You haven't liked any songs yet." : "This playlist is empty."}
              </div>
            ) : (
              <div className="playlistContentsList">
                {openPlaylistSongs.map((song, songIndex) => (
                  <div
                    key={song.id}
                    className="songMiniItem playlistContentsItem songPlayRow"
                    {...songPlayRowProps(song, () =>
                      onPlayFromList
                        ? onPlayFromList(openPlaylistSongs, songIndex)
                        : onPlaySong(song, { toggle: true }),
                    )}
                  >
                    <div className="songMiniThumb" aria-hidden="true">
                      {song.artworkFileId ? (
                        <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
                      ) : (
                        <div className="songMiniThumbPlaceholder" />
                      )}
                    </div>
                    <div className="songMiniMeta">
                      <div className="songMiniTitle">{song.title}</div>
                      <div className="songMiniOwner">
                        {formatHandle(song.ownerName || song.ownerEmail || "user")}
                      </div>
                    </div>
                    <span className="songRowButtons">
                      <AddToQueueButton song={song} />
                      <SongInfoButton song={song} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        </ModalPortal>
      ) : null}
    </div>
  );
}

function SearchResultSong({ song, onPlay, onAddToQueue }) {
  return (
    <div className="searchResultRow">
      <button
        type="button"
        className="songMiniItem playlistContentsItem searchResultPlay"
        onClick={() => onPlay(song)}
      >
        <div className="songMiniThumb" aria-hidden="true">
          {song.artworkFileId ? (
            <img src={`${API_BASE}/api/artwork/${song.artworkFileId}`} alt="" />
          ) : (
            <div className="songMiniThumbPlaceholder" />
          )}
        </div>
        <div className="songMiniMeta">
          <div className="songMiniTitle">{song.title}</div>
          <div className="songMiniOwner">
            {formatHandle(song.ownerName || song.ownerEmail || "user")}
          </div>
        </div>
      </button>
      {onAddToQueue ? (
        <button
          type="button"
          className="secondaryButton searchResultQueue"
          title="Add to queue"
          aria-label={`Add ${song.title} to queue`}
          disabled={!song.audioFileId}
          onClick={() => onAddToQueue(song)}
        >
          ＋
        </button>
      ) : null}
    </div>
  );
}

function SearchOverlay({
  viewerEmail,
  onPlaySong,
  onAddToQueue,
  onPlayFromList,
  onOpenProfile,
  onClose,
}) {
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState({ artists: [], songs: [], playlists: [] });
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [expandedPlaylistId, setExpandedPlaylistId] = React.useState("");
  const { songs: allSongs } = useAllSongs();

  React.useEffect(() => {
    const term = query.trim();
    if (!term) {
      setResults({ artists: [], songs: [], playlists: [] });
      setLoading(false);
      setError("");
      return;
    }
    let cancelled = false;
    setLoading(true);
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/search?q=${encodeURIComponent(term)}&viewerEmail=${encodeURIComponent(
            viewerEmail || "",
          )}`,
        );
        if (!res.ok) throw new Error(await readErrorMessage(res));
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        setResults({
          artists: Array.isArray(data?.artists) ? data.artists : [],
          songs: Array.isArray(data?.songs) ? data.songs : [],
          playlists: Array.isArray(data?.playlists) ? data.playlists : [],
        });
        setError("");
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Search failed.");
        setResults({ artists: [], songs: [], playlists: [] });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, viewerEmail]);

  React.useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const songsById = React.useMemo(() => {
    const map = new Map();
    for (const song of allSongs) map.set(song.id, song);
    return map;
  }, [allSongs]);

  function playAndClose(song) {
    onPlaySong(song, { toggle: true });
    onClose();
  }

  function playListAndClose(list, index) {
    if (onPlayFromList) onPlayFromList(list, index);
    else onPlaySong(list[index], { toggle: true });
    onClose();
  }

  function openProfileAndClose(email) {
    if (email && onOpenProfile) onOpenProfile(email);
    onClose();
  }

  const term = query.trim();
  const hasResults =
    results.artists.length || results.songs.length || results.playlists.length;

  return (
    <ModalPortal>
    <div className="modalBackdrop searchBackdrop" onClick={onClose}>
      <div className="modalCard searchCard" onClick={(e) => e.stopPropagation()}>
        <div className="searchHeader">
          <div className="searchInputWrap">
            <span className="searchInputIcon" aria-hidden="true">⌕</span>
            <input
              className="searchInput"
              placeholder="Search songs, playlists, artists…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          <button
            type="button"
            className="secondaryButton playlistWindowClose"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className="searchResults">
          {!term ? (
            <div className="mutedText">
              Find any song, playlist, or artist across the app.
            </div>
          ) : null}
          {loading ? <div className="mutedText">Searching…</div> : null}
          {error ? <div className="heroAvatarError">{error}</div> : null}
          {!loading && !error && term && !hasResults ? (
            <div className="mutedText">No matches for “{term}”.</div>
          ) : null}

          {results.artists.length ? (
            <div className="searchGroup">
              <div className="searchGroupTitle">Artists</div>
              <div className="playlistContentsList">
                {results.artists.map((artist) => (
                  <button
                    key={artist.email}
                    type="button"
                    className="songMiniItem playlistContentsItem"
                    onClick={() => openProfileAndClose(artist.email)}
                  >
                    <div className="songMiniThumb searchArtistThumb" aria-hidden="true">
                      <img src={getAvatarUrl(artist.email, artist.avatarUrl)} alt="" />
                    </div>
                    <div className="songMiniMeta">
                      <div className="songMiniTitle">
                        {formatHandle(artist.name || artist.email || "user")}
                      </div>
                      <div className="songMiniOwner">
                        {typeof artist.songCount === "number" ? artist.songCount : 0}
                        {artist.songCount === 1 ? " song" : " songs"} · View profile
                      </div>
                    </div>
                    <span className="playlistChipEnter" aria-hidden="true">→</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {results.songs.length ? (
            <div className="searchGroup">
              <div className="searchGroupTitle">Songs</div>
              <div className="playlistContentsList">
                {results.songs.map((song) => (
                  <SearchResultSong
                    key={song.id}
                    song={song}
                    onPlay={playAndClose}
                    onAddToQueue={onAddToQueue}
                  />
                ))}
              </div>
            </div>
          ) : null}

          {results.playlists.length ? (
            <div className="searchGroup">
              <div className="searchGroupTitle">Playlists</div>
              <div className="playlistContentsList">
                {results.playlists.map((playlist) => {
                  const expanded = expandedPlaylistId === playlist.id;
                  const playlistSongs = (playlist.songIds || [])
                    .map((id) => songsById.get(id))
                    .filter(Boolean);
                  return (
                    <div key={playlist.id} className="searchPlaylist">
                      <button
                        type="button"
                        className="playlistChip playlistIndexItem"
                        onClick={() =>
                          setExpandedPlaylistId((prev) =>
                            prev === playlist.id ? "" : playlist.id,
                          )
                        }
                      >
                        <span className="playlistIndexItemName">
                          {playlist.name}
                          <span className="searchPlaylistOwner">
                            {" · "}
                            {formatHandle(playlist.ownerName || playlist.ownerEmail || "user")}
                          </span>
                        </span>
                        <span className="playlistIndexItemCount">
                          {typeof playlist.songCount === "number"
                            ? playlist.songCount
                            : (playlist.songIds || []).length}
                        </span>
                        <span className="playlistChipEnter" aria-hidden="true">
                          {expanded ? "▾" : "▸"}
                        </span>
                      </button>
                      {expanded ? (
                        playlistSongs.length ? (
                          <div className="playlistContentsList searchPlaylistSongs">
                            {playlistSongs.map((song, songIndex) => (
                              <SearchResultSong
                                key={song.id}
                                song={song}
                                onPlay={() => playListAndClose(playlistSongs, songIndex)}
                                onAddToQueue={onAddToQueue}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="mutedText searchPlaylistSongs">
                            This playlist is empty.
                          </div>
                        )
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
    </ModalPortal>
  );
}

export default function App() {
  const [session, setSession] = React.useState(() => readSession());
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [screen, setScreen] = React.useState("for-you");
  React.useEffect(() => {
    const open = () => setScreen("market");
    window.addEventListener("sc22-open-market", open);
    return () => window.removeEventListener("sc22-open-market", open);
  }, []);
  const [profileEmail, setProfileEmail] = React.useState("");
  React.useEffect(() => {
    // Names in the marketplace (history, offers, artist) open profiles through this event.
    const open = (e) => {
      const email = e?.detail?.email;
      if (!email) return;
      setProfileEmail(email);
      setScreen("profile");
      window.scrollTo?.(0, 0);
    };
    window.addEventListener("sc22-open-profile", open);
    return () => window.removeEventListener("sc22-open-profile", open);
  }, []);
  const [nowPlaying, setNowPlaying] = React.useState(null);
  const [queue, setQueue] = React.useState([]);
  const audioRef = React.useRef(null);
  const queueRef = React.useRef([]);

  React.useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const onPlaySong = React.useCallback(
    (song, options) => {
      if (!song || typeof song !== "object" || !song.audioFileId) return;
      const audio = audioRef.current;
      const same = nowPlaying && song.id === nowPlaying.id;
      if (same && options && options.toggle && audio) {
        if (audio.paused) void audio.play();
        else audio.pause();
        return;
      }
      setNowPlaying(song);
    },
    [nowPlaying],
  );

  const onAddToQueue = React.useCallback(
    (song) => {
      if (!song || typeof song !== "object" || !song.audioFileId) return;
      if (!nowPlaying) {
        setNowPlaying(song);
        return;
      }
      // No length limit and duplicates are allowed — queue as many songs
      // (including repeats) as you like.
      setQueue((prev) => [...prev, song]);
    },
    [nowPlaying],
  );

  // Queue buttons anywhere in the app (song rows, song details) send this event.
  React.useEffect(() => {
    function onQueueEvent(e) {
      const song = e.detail?.song;
      if (!song?.audioFileId) return;
      const startsNow = !nowPlaying;
      onAddToQueue(song);
      window.dispatchEvent(
        new CustomEvent("sc22-toast", {
          detail: { text: startsNow ? `Playing “${song.title}”` : `Added “${song.title}” to queue` },
        }),
      );
    }
    window.addEventListener("sc22-add-to-queue", onQueueEvent);
    return () => window.removeEventListener("sc22-add-to-queue", onQueueEvent);
  }, [nowPlaying, onAddToQueue]);

  const onClearNowPlaying = React.useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    setNowPlaying(null);
    setQueue([]);
  }, []);

  const playNextInQueue = React.useCallback(() => {
    const pending = queueRef.current;
    if (!pending.length) return false;
    const [next, ...rest] = pending;
    setQueue(rest);
    setNowPlaying(next);
    return true;
  }, []);

  // Songs played before the current one, for "previous" in the full-screen player.
  const historyRef = React.useRef([]);
  const prevPlayingRef = React.useRef(null);
  const goingBackRef = React.useRef(false);
  React.useEffect(() => {
    const prev = prevPlayingRef.current;
    prevPlayingRef.current = nowPlaying;
    if (!nowPlaying) {
      historyRef.current = [];
      return;
    }
    if (goingBackRef.current) {
      goingBackRef.current = false;
      return;
    }
    if (prev && prev !== nowPlaying) historyRef.current = [...historyRef.current.slice(-49), prev];
  }, [nowPlaying]);

  // Previous: back to the start if more than 3 s in (or nothing before), else the
  // song before; the current one goes back to the front of the queue.
  const playPrevious = React.useCallback(() => {
    const audio = audioRef.current;
    const past = historyRef.current;
    if (!past.length || (audio && audio.currentTime > 3)) {
      if (audio) audio.currentTime = 0;
      return;
    }
    const prev = past[past.length - 1];
    historyRef.current = past.slice(0, -1);
    goingBackRef.current = true;
    setQueue((q) => (nowPlaying ? [nowPlaying, ...q] : q));
    setNowPlaying(prev);
  }, [nowPlaying]);

  const moveQueueItem = React.useCallback((index, direction) => {
    setQueue((prev) => {
      const target = index + direction;
      if (index < 0 || index >= prev.length || target < 0 || target >= prev.length) {
        return prev;
      }
      const next = prev.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }, []);

  const removeQueueItem = React.useCallback((index) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const playQueueItem = React.useCallback((index) => {
    const pending = queueRef.current;
    if (index < 0 || index >= pending.length) return;
    setNowPlaying(pending[index]);
    setQueue(pending.filter((_, i) => i !== index));
  }, []);

  // Play a song from a list (playlist / liked) and queue everything after it.
  const playFromList = React.useCallback((songs, startIndex = 0) => {
    if (!Array.isArray(songs) || !songs.length) return;
    const idx = Math.max(0, Math.min(startIndex, songs.length - 1));
    const target = songs[idx];
    if (!target || !target.audioFileId) return;
    setNowPlaying(target);
    setQueue(songs.slice(idx + 1).filter((s) => s && s.audioFileId));
  }, []);

  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !nowPlaying?.audioFileId) return;
    audio.play().catch(() => {});

    function handleEnded() {
      playNextInQueue();
    }
    audio.addEventListener("ended", handleEnded);
    return () => audio.removeEventListener("ended", handleEnded);
  }, [nowPlaying?.audioFileId, playNextInQueue]);

  // Keep your own avatar in sync with the database (e.g. changed on another device).
  const sessionEmail = session?.user?.email;
  React.useEffect(() => {
    if (!sessionEmail) return undefined;
    clearStoredAvatar(sessionEmail);
    let cancelled = false;
    const sync = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/user?email=${encodeURIComponent(normalizeEmail(sessionEmail))}`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || typeof data?.avatarUrl !== "string") return;
        setSession((prev) => {
          if (!prev?.user?.email || (prev.user.avatarUrl || "") === data.avatarUrl) return prev;
          const user = normalizeUser({ ...prev.user, avatarUrl: data.avatarUrl });
          if (!user) return prev;
          const next = { ...prev, user };
          writeSession(next);
          return next;
        });
      } catch {
        /* offline: keep what we have */
      }
    };
    void sync();
    window.addEventListener("focus", sync);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", sync);
    };
  }, [sessionEmail]);

  const onChangeAvatar = React.useCallback(async (avatarUrl) => {
    if (!session?.user?.email) return;
    const res = await fetch(`${API_BASE}/api/avatar`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: JSON.stringify({
        email: normalizeEmail(session.user.email),
        avatarUrl,
      }),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    const data = await res.json().catch(() => null);
    setSession((prev) => {
      if (!prev?.user?.email) return prev;
      const user = normalizeUser({
        ...prev.user,
        avatarUrl: data && typeof data.avatarUrl === "string" ? data.avatarUrl : avatarUrl,
      });
      if (!user) return prev;
      const next = { ...prev, user };
      writeSession(next);
      return next;
    });
    window.dispatchEvent(new CustomEvent("refresh-profile"));
  }, [session?.user?.email, session?.token]);

  function onLogout() {
    clearSession();
    setSession(null);
  }

  function onAccountDeleted() {
    onClearNowPlaying();
    setScreen("home");
    onLogout();
  }

  if (!session) return <AuthScreen onLoggedIn={setSession} />;
  if (screen === "for-you") {
    return (
      <div className="appShellPersistentPlayer">
        <PurchaseReturnBanner />
        <SongDetailsHost viewerEmail={session?.user?.email} onPlaySong={onPlaySong} />
        <QueueToast />
        <SongHoldMenuHost />
        <ForYouScreen
          session={session}
          nowPlaying={nowPlaying}
          onPlaySong={onPlaySong}
          onAddToQueue={onAddToQueue}
          onGoHome={() => setScreen("home")}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenProfile={(email) => {
            setProfileEmail(email);
            setScreen("profile");
          }}
        />
        <div className="globalNowPlayingShell">
          <NowPlayingDock
            song={nowPlaying}
            onPlaySong={onPlaySong}
            onClear={onClearNowPlaying}
            audioRef={audioRef}
            nextInQueue={queue[0] || null}
            queueCount={queue.length}
            onSkipNext={playNextInQueue}
            onSkipPrev={playPrevious}
            queue={queue}
            onMoveQueueItem={moveQueueItem}
            onRemoveQueueItem={removeQueueItem}
            onPlayQueueItem={playQueueItem}
          />
        </div>
        {searchOpen ? (
          <SearchOverlay
            viewerEmail={session.user.email}
            onPlaySong={onPlaySong}
            onAddToQueue={onAddToQueue}
          onPlayFromList={playFromList}
            onOpenProfile={(email) => {
              setProfileEmail(email);
              setScreen("profile");
            }}
            onClose={() => setSearchOpen(false)}
          />
        ) : null}
      </div>
    );
  }
  if (screen === "profile") {
    return (
      <div className="appShellPersistentPlayer">
        <PurchaseReturnBanner />
        <SongDetailsHost viewerEmail={session?.user?.email} onPlaySong={onPlaySong} />
        <QueueToast />
        <SongHoldMenuHost />
        <ProfileScreen
          email={profileEmail}
          viewerEmail={session.user.email}
          onBack={() => setScreen("for-you")}
          nowPlaying={nowPlaying}
          onPlaySong={onPlaySong}
          onAddToQueue={onAddToQueue}
          onChangeAvatar={onChangeAvatar}
        />
        <div className="globalNowPlayingShell">
          <NowPlayingDock
            song={nowPlaying}
            onPlaySong={onPlaySong}
            onClear={onClearNowPlaying}
            audioRef={audioRef}
            nextInQueue={queue[0] || null}
            queueCount={queue.length}
            onSkipNext={playNextInQueue}
            onSkipPrev={playPrevious}
            queue={queue}
            onMoveQueueItem={moveQueueItem}
            onRemoveQueueItem={removeQueueItem}
            onPlayQueueItem={playQueueItem}
          />
        </div>
      </div>
    );
  }
  if (screen === "market") {
    return (
      <div className="appShellPersistentPlayer">
        <PurchaseReturnBanner />
        <SongDetailsHost viewerEmail={session?.user?.email} onPlaySong={onPlaySong} />
        <QueueToast />
        <SongHoldMenuHost />
        <div className="homeViewport">
          <div className="page pageHome">
            <AppTopBar
              onGoHome={() => setScreen("home")}
              onGoForYou={() => setScreen("for-you")}
              onOpenSearch={() => setSearchOpen(true)}
              activeScreen="market"
            />
            <div className="content contentHome">
              <div className="hero heroHome">
                <div className="heroEyebrow">Digital albums</div>
                <div className="heroTitle">
                  <span className="heroTitleText">Collect music.</span>
                </div>
              </div>
              <div className="homeSectionStack">
                <MarketPanel onPlaySong={onPlaySong} viewerEmail={session.user.email} />
              </div>
            </div>
          </div>
        </div>
        <div className="globalNowPlayingShell">
          <NowPlayingDock
            song={nowPlaying}
            onPlaySong={onPlaySong}
            onClear={onClearNowPlaying}
            audioRef={audioRef}
            nextInQueue={queue[0] || null}
            queueCount={queue.length}
            onSkipNext={playNextInQueue}
            onSkipPrev={playPrevious}
            queue={queue}
            onMoveQueueItem={moveQueueItem}
            onRemoveQueueItem={removeQueueItem}
            onPlayQueueItem={playQueueItem}
          />
        </div>
      </div>
    );
  }
  if (screen === "account") {
    return (
      <div className="appShellPersistentPlayer">
        <PurchaseReturnBanner />
        <SongDetailsHost viewerEmail={session?.user?.email} onPlaySong={onPlaySong} />
        <QueueToast />
        <SongHoldMenuHost />
        <AccountScreen
          viewerEmail={session.user.email}
          user={session.user}
          token={session.token}
          onAccountDeleted={onAccountDeleted}
          onBack={() => setScreen("home")}
          nowPlaying={nowPlaying}
          onPlaySong={onPlaySong}
          onAddToQueue={onAddToQueue}
          onChangeAvatar={onChangeAvatar}
        />
        <div className="globalNowPlayingShell">
          <NowPlayingDock
            song={nowPlaying}
            onPlaySong={onPlaySong}
            onClear={onClearNowPlaying}
            audioRef={audioRef}
            nextInQueue={queue[0] || null}
            queueCount={queue.length}
            onSkipNext={playNextInQueue}
            onSkipPrev={playPrevious}
            queue={queue}
            onMoveQueueItem={moveQueueItem}
            onRemoveQueueItem={removeQueueItem}
            onPlayQueueItem={playQueueItem}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="appShellPersistentPlayer">
        <PurchaseReturnBanner />
        <SongDetailsHost viewerEmail={session?.user?.email} onPlaySong={onPlaySong} />
        <QueueToast />
        <SongHoldMenuHost />
      <HomeScreen
        session={session}
        onLogout={onLogout}
        nowPlaying={nowPlaying}
        onPlaySong={onPlaySong}
        onAddToQueue={onAddToQueue}
        onPlayFromList={playFromList}
        onGoForYou={() => setScreen("for-you")}
        onOpenAccount={() => setScreen("account")}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <div className="globalNowPlayingShell">
        <NowPlayingDock
          song={nowPlaying}
          onPlaySong={onPlaySong}
          onClear={onClearNowPlaying}
          audioRef={audioRef}
          nextInQueue={queue[0] || null}
          queueCount={queue.length}
          onSkipNext={playNextInQueue}
            onSkipPrev={playPrevious}
          queue={queue}
          onMoveQueueItem={moveQueueItem}
          onRemoveQueueItem={removeQueueItem}
          onPlayQueueItem={playQueueItem}
        />
      </div>
      {searchOpen ? (
        <SearchOverlay
          viewerEmail={session.user.email}
          onPlaySong={onPlaySong}
          onAddToQueue={onAddToQueue}
          onPlayFromList={playFromList}
          onOpenProfile={(email) => {
            setProfileEmail(email);
            setScreen("profile");
          }}
          onClose={() => setSearchOpen(false)}
        />
      ) : null}
    </div>
  );
}
