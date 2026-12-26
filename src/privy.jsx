// Privy wallets (https://privy.io). The user signs in to Privy with an emailed code and Privy
// keeps the key; SC22 links the address with a signature.
// The SDK is large, so it is downloaded only when somebody actually uses a Privy wallet.
import React from "react";

const PrivyBridge = React.lazy(() => import("./privyBridge.jsx"));
const USED_KEY = "sc22.privy.used";

let mountHost = null;
let bridge = null;
let waiting = [];

export function registerPrivyBridge(next) {
  bridge = next;
  if (!next) return;
  for (const w of waiting.splice(0)) w.resolve(next);
}

function failWaiting(error) {
  for (const w of waiting.splice(0)) w.reject(error);
}

function loadBridge(appId, chainId) {
  if (bridge) return Promise.resolve(bridge);
  if (!mountHost) return Promise.reject(new Error("Privy is not available on this page."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Privy did not load. Check your connection and try again.")), 30_000);
    waiting.push({
      resolve: (b) => (clearTimeout(timer), resolve(b)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    mountHost({ appId, chainId });
  });
}

// Signs in to Privy if needed and returns { address, provider } of the user's Privy wallet.
export async function openPrivyWallet(options) {
  return (await privyFor(options)).open(options);
}

// Opens the card window that fills the wallet at `address`.
export async function fundPrivyWallet(options) {
  return (await privyFor(options)).fund(options);
}

// Swaps `amount` of the wallet's USDC for ETH.
export async function convertPrivyUsdc(options) {
  return (await privyFor(options)).convert(options);
}

async function privyFor({ appId, chainId, email }) {
  if (!appId) throw new Error("Privy wallets are not set up yet.");
  if (!email) throw new Error("Log in again to continue.");
  const b = await loadBridge(appId, chainId);
  try {
    localStorage.setItem(USED_KEY, appId);
  } catch {
    /* storage unavailable */
  }
  return b;
}

// Logging out of SC22 also ends the Privy session, so the next person on this device can't use it.
export function endPrivySession() {
  let appId = "";
  try {
    appId = localStorage.getItem(USED_KEY) || "";
    localStorage.removeItem(USED_KEY);
  } catch {
    /* storage unavailable */
  }
  if (!appId) return;
  loadBridge(appId, null)
    .then((b) => b.logout())
    .catch((e) => console.warn("[privy] logout", e?.message || e));
}

class PrivyBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error("[privy]", error);
    registerPrivyBridge(null);
    failWaiting(new Error("Privy could not start. Check that the Privy App ID is correct."));
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Mounted once next to the app; renders nothing until a Privy wallet is needed.
export function PrivyHost() {
  const [target, setTarget] = React.useState(null);
  React.useEffect(() => {
    mountHost = setTarget;
    return () => {
      mountHost = null;
    };
  }, []);
  if (!target) return null;
  return (
    <PrivyBoundary onFail={() => setTarget(null)}>
      <React.Suspense fallback={null}>
        <PrivyBridge appId={target.appId} chainId={target.chainId} />
      </React.Suspense>
    </PrivyBoundary>
  );
}
