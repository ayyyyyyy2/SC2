// Simple comic-style avatars: thick outlines, flat colours, halftone background.
// The avatar is an SVG saved as a data URL (same field as uploaded photos), with its
// settings embedded so the editor can reopen it.
import React from "react";

export const AVATAR_OPTIONS = {
  background: ["#ffd23f", "#ff6b6b", "#4ecdc4", "#a78bfa", "#60a5fa", "#f472b6", "#34d399", "#fb923c"],
  skin: ["#ffe0c2", "#f9c9a0", "#e8a87c", "#c68642", "#8d5524", "#5c3a1e"],
  hair: ["none", "short", "spiky", "long", "bun", "curly", "mohawk", "cap"],
  hairColor: ["#1f1b24", "#5a3825", "#a0522d", "#e8b04a", "#f5f0e6", "#e5484d", "#3b82f6", "#a855f7"],
  eyes: ["dots", "happy", "wink", "sleepy", "stars"],
  mouth: ["smile", "grin", "open", "flat", "tongue"],
  extra: ["none", "glasses", "shades", "headphones", "freckles"],
  shirt: ["#1f1b24", "#ffffff", "#e5484d", "#3b82f6", "#22c55e", "#f59e0b", "#a855f7", "#ec4899"],
};

export const AVATAR_LABELS = {
  background: "Background",
  skin: "Skin",
  hair: "Hair",
  hairColor: "Hair colour",
  eyes: "Eyes",
  mouth: "Mouth",
  extra: "Extra",
  shirt: "Shirt",
};

export const COLOR_KEYS = new Set(["background", "skin", "hairColor", "shirt"]);

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Same email → same starting avatar.
export function avatarConfigFromSeed(seed) {
  let h = hash(String(seed || "sc22"));
  const config = {};
  for (const key of Object.keys(AVATAR_OPTIONS)) {
    const list = AVATAR_OPTIONS[key];
    config[key] = list[h % list.length];
    h = Math.imul(h ^ (h >>> 13), 2654435761) >>> 0;
  }
  if (config.extra === "shades" && config.eyes === "wink") config.eyes = "dots";
  return config;
}

export function randomAvatarConfig() {
  return avatarConfigFromSeed(`${Math.random()}-${Date.now()}`);
}

function sanitize(config) {
  const out = {};
  for (const [key, list] of Object.entries(AVATAR_OPTIONS)) {
    out[key] = list.includes(config?.[key]) ? config[key] : list[0];
  }
  return out;
}

const INK = "#16121d";

function hairBack(c) {
  if (c.hair === "long")
    return `<path d="M27 56 C24 30 40 18 60 18 C80 18 96 30 93 56 L96 100 L80 100 L78 66 L42 66 L40 100 L24 100 Z" fill="${c.hairColor}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/>`;
  if (c.hair === "bun")
    return `<circle cx="60" cy="16" r="11" fill="${c.hairColor}" stroke="${INK}" stroke-width="3.5"/>`;
  return "";
}

function hairFront(c) {
  const f = `fill="${c.hairColor}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"`;
  switch (c.hair) {
    case "short":
      return `<path d="M30 52 C28 30 42 22 60 22 C78 22 92 30 90 52 C84 40 74 36 60 37 C46 36 36 40 30 52 Z" ${f}/>`;
    case "spiky":
      return `<path d="M29 52 L31 32 L40 36 L44 20 L52 32 L60 16 L68 32 L76 20 L80 36 L89 32 L91 52 C82 42 72 38 60 39 C48 38 38 42 29 52 Z" ${f}/>`;
    case "long":
      return `<path d="M30 54 C28 32 42 24 60 24 C78 24 92 32 90 54 C80 44 70 34 60 34 C50 40 40 46 30 54 Z" ${f}/>`;
    case "bun":
      return `<path d="M30 52 C28 30 42 24 60 24 C78 24 92 30 90 52 C84 42 74 37 60 37 C46 37 36 42 30 52 Z" ${f}/>`;
    case "curly":
      return `<g ${f}><circle cx="36" cy="40" r="10"/><circle cx="48" cy="30" r="11"/><circle cx="62" cy="27" r="11"/><circle cx="76" cy="31" r="11"/><circle cx="86" cy="42" r="10"/></g>`;
    case "mohawk":
      return `<path d="M52 38 L50 20 L56 26 L60 12 L64 26 L70 20 L68 38 Z" ${f}/>`;
    case "cap":
      return `<path d="M29 48 C29 28 44 21 60 21 C76 21 91 28 91 48 Z" ${f}/><path d="M86 46 L108 50 C108 54 100 56 88 54 Z" ${f}/><circle cx="60" cy="22" r="3" fill="${INK}"/>`;
    default:
      return "";
  }
}

function eyes(c) {
  const covered = c.extra === "shades";
  if (covered) return "";
  switch (c.eyes) {
    case "happy":
      return `<path d="M42 60 Q48 52 54 60 M66 60 Q72 52 78 60" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/>`;
    case "wink":
      return `<circle cx="48" cy="58" r="4.5" fill="${INK}"/><circle cx="49.5" cy="56.5" r="1.4" fill="#fff"/><path d="M66 58 L78 58" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/>`;
    case "sleepy":
      return `<path d="M42 58 Q48 63 54 58 M66 58 Q72 63 78 58" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/>`;
    case "stars":
      return [48, 72]
        .map(
          (x) =>
            `<path d="M${x} 51 L${x + 2.2} 56 L${x + 7} 58 L${x + 2.2} 60 L${x} 65 L${x - 2.2} 60 L${x - 7} 58 L${x - 2.2} 56 Z" fill="#ffd23f" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/>`,
        )
        .join("");
    default:
      return `<circle cx="48" cy="58" r="4.5" fill="${INK}"/><circle cx="72" cy="58" r="4.5" fill="${INK}"/><circle cx="49.5" cy="56.5" r="1.4" fill="#fff"/><circle cx="73.5" cy="56.5" r="1.4" fill="#fff"/>`;
  }
}

function mouth(c) {
  switch (c.mouth) {
    case "grin":
      return `<path d="M47 73 Q60 88 73 73 Z" fill="#fff" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/><path d="M49 76 L71 76" stroke="${INK}" stroke-width="1.6"/>`;
    case "open":
      return `<ellipse cx="60" cy="78" rx="6" ry="7" fill="#7a1f2b" stroke="${INK}" stroke-width="3"/>`;
    case "flat":
      return `<path d="M51 77 L69 77" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/>`;
    case "tongue":
      return `<path d="M48 74 Q60 84 72 74" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/><path d="M56 79 Q57 87 62 86 Q66 85 65 78" fill="#f2668b" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>`;
    default:
      return `<path d="M48 74 Q60 84 72 74" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/>`;
  }
}

function extra(c) {
  switch (c.extra) {
    case "glasses":
      return `<g fill="none" stroke="${INK}" stroke-width="3"><circle cx="48" cy="58" r="9"/><circle cx="72" cy="58" r="9"/><path d="M57 57 L63 57 M39 56 L31 53 M81 56 L89 53"/></g>`;
    case "shades":
      return `<path d="M36 52 L58 52 L56 63 Q47 67 40 62 Z M62 52 L84 52 L80 62 Q73 67 64 63 Z" fill="${INK}" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/><path d="M58 54 L62 54" stroke="${INK}" stroke-width="3"/><path d="M41 55 L46 55" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity="0.7"/>`;
    case "headphones":
      return `<path d="M26 60 C24 26 96 26 94 60" fill="none" stroke="${INK}" stroke-width="5"/><rect x="19" y="54" width="12" height="20" rx="5" fill="#e5484d" stroke="${INK}" stroke-width="3"/><rect x="89" y="54" width="12" height="20" rx="5" fill="#e5484d" stroke="${INK}" stroke-width="3"/>`;
    case "freckles":
      return `<g fill="#9a5a3a" opacity="0.75"><circle cx="42" cy="68" r="1.3"/><circle cx="46" cy="70" r="1.3"/><circle cx="40" cy="71" r="1.3"/><circle cx="78" cy="68" r="1.3"/><circle cx="74" cy="70" r="1.3"/><circle cx="80" cy="71" r="1.3"/></g>`;
    default:
      return "";
  }
}

function encodeConfig(config) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(config))));
}

export function comicAvatarSvg(rawConfig) {
  const c = sanitize(rawConfig);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" data-sc22-avatar="${encodeConfig(c)}">
<defs><pattern id="dots" width="8" height="8" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="1.6" fill="#fff" opacity="0.35"/></pattern>
<clipPath id="clip"><rect width="120" height="120" rx="20"/></clipPath></defs>
<g clip-path="url(#clip)">
<rect width="120" height="120" fill="${c.background}"/><rect width="120" height="120" fill="url(#dots)"/>
<path d="M14 120 C16 96 36 88 60 88 C84 88 104 96 106 120 Z" fill="${c.shirt}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/>
${hairBack(c)}
<rect x="52" y="78" width="16" height="14" fill="${c.skin}" stroke="${INK}" stroke-width="3.5"/>
<circle cx="29" cy="62" r="6" fill="${c.skin}" stroke="${INK}" stroke-width="3.5"/><circle cx="91" cy="62" r="6" fill="${c.skin}" stroke="${INK}" stroke-width="3.5"/>
<ellipse cx="60" cy="58" rx="30" ry="32" fill="${c.skin}" stroke="${INK}" stroke-width="3.5"/>
<circle cx="41" cy="70" r="5" fill="#ff7b9c" opacity="0.45"/><circle cx="79" cy="70" r="5" fill="#ff7b9c" opacity="0.45"/>
${hairFront(c)}
${eyes(c)}
${mouth(c)}
${extra(c)}
</g>
</svg>`;
}

export function comicAvatarDataUrl(config) {
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(comicAvatarSvg(config))))}`;
}

export function defaultAvatarUrl(email) {
  return comicAvatarDataUrl(avatarConfigFromSeed(String(email || "").trim().toLowerCase()));
}

// Reads the settings back from a saved comic avatar; null for photos.
export function avatarConfigFromUrl(url) {
  if (typeof url !== "string" || !url.startsWith("data:image/svg+xml;base64,")) return null;
  try {
    const svg = decodeURIComponent(escape(atob(url.slice("data:image/svg+xml;base64,".length))));
    const m = svg.match(/data-sc22-avatar="([^"]+)"/);
    return m ? sanitize(JSON.parse(decodeURIComponent(escape(atob(m[1]))))) : null;
  } catch {
    return null;
  }
}

function optionLabel(value) {
  return String(value).replace(/^\w/, (ch) => ch.toUpperCase());
}

export function ComicAvatarEditor({ email, currentUrl, onSave, onClose }) {
  const [config, setConfig] = React.useState(
    () => avatarConfigFromUrl(currentUrl) || avatarConfigFromSeed(String(email || "").toLowerCase()),
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const preview = React.useMemo(() => comicAvatarDataUrl(config), [config]);

  function set(key, value) {
    setConfig((c) => ({ ...c, [key]: value }));
  }

  function step(key, dir) {
    const list = AVATAR_OPTIONS[key];
    const i = list.indexOf(config[key]);
    set(key, list[(i + dir + list.length) % list.length]);
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave(preview);
      onClose();
    } catch (e) {
      setError(e?.message || "Could not save the avatar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="comicEditor">
      <div className="comicEditorPreview">
        <img src={preview} alt="Avatar preview" />
        <button type="button" className="secondaryButton comicShuffle" onClick={() => setConfig(randomAvatarConfig())}>
          🎲 Shuffle
        </button>
      </div>
      <div className="comicEditorRows">
        {Object.keys(AVATAR_OPTIONS).map((key) =>
          COLOR_KEYS.has(key) ? (
            <div className="comicRow" key={key}>
              <div className="comicRowLabel">{AVATAR_LABELS[key]}</div>
              <div className="comicSwatches">
                {AVATAR_OPTIONS[key].map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`comicSwatch ${config[key] === color ? "isSelected" : ""}`}
                    style={{ background: color }}
                    aria-label={`${AVATAR_LABELS[key]} ${color}`}
                    aria-pressed={config[key] === color}
                    onClick={() => set(key, color)}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="comicRow" key={key}>
              <div className="comicRowLabel">{AVATAR_LABELS[key]}</div>
              <div className="comicStepper">
                <button type="button" aria-label={`Previous ${AVATAR_LABELS[key]}`} onClick={() => step(key, -1)}>
                  ‹
                </button>
                <span>{optionLabel(config[key])}</span>
                <button type="button" aria-label={`Next ${AVATAR_LABELS[key]}`} onClick={() => step(key, 1)}>
                  ›
                </button>
              </div>
            </div>
          ),
        )}
      </div>
      {error ? <div className="error">{error}</div> : null}
      <div className="modalActions">
        <button type="button" className="secondaryButton" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primaryButton" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save avatar"}
        </button>
      </div>
    </div>
  );
}

// The avatar as a 3D comic "trading card": tilts toward the pointer, floats when idle,
// with an extruded edge, a glossy highlight and a shadow on the floor.
export function Avatar3D({ src, size = 96, onClick, label = "Open your profile" }) {
  const cardRef = React.useRef(null);
  const frame = React.useRef(0);

  // Tilt follows the mouse and the finger. While a finger is on the avatar the page
  // doesn't scroll (touch-action: none); a finger that moved doesn't count as a tap.
  const touch = React.useRef(null);

  function onDown(e) {
    if (e.pointerType === "mouse") return;
    touch.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onMove(e);
  }

  function onUp(e) {
    if (e.pointerType === "mouse") return;
    const t = touch.current;
    if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) t.moved = true;
    onLeave();
  }

  function onMove(e) {
    const t = touch.current;
    if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) t.moved = true;
    const el = cardRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      el.style.setProperty("--rx", `${(-y * 28).toFixed(2)}deg`);
      el.style.setProperty("--ry", `${(x * 32).toFixed(2)}deg`);
      el.style.setProperty("--gx", `${((x + 0.5) * 100).toFixed(1)}%`);
      el.style.setProperty("--gy", `${((y + 0.5) * 100).toFixed(1)}%`);
    });
    el.classList.add("isTilting");
  }

  function onLeave() {
    const el = cardRef.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    el.classList.remove("isTilting");
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
  }

  React.useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return (
    <button
      type="button"
      className="avatar3d"
      style={{ "--size": `${size}px` }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") onLeave();
      }}
      onPointerCancel={onLeave}
      onClick={(e) => {
        const t = touch.current;
        touch.current = null;
        if (t?.moved) return;
        onClick?.(e);
      }}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={label}
    >
      <span className="avatar3dFloat">
        <span className="avatar3dCard" ref={cardRef}>
          <span className="avatar3dEdge" aria-hidden="true" />
          <img className="avatar3dFace" src={src} alt="" draggable="false" />
          <span className="avatar3dGloss" aria-hidden="true" />
        </span>
      </span>
      <span className="avatar3dShadow" aria-hidden="true" />
    </button>
  );
}
