// The part that talks to the Privy SDK. Loaded on demand by privy.jsx.
import React from "react";
import {
  PrivyProvider,
  useCreateWallet,
  useDepositFunds,
  useLogin,
  usePrivy,
  useSendTransaction,
  useSwap,
  useWalletActions,
  useWallets,
} from "@privy-io/react-auth";
import { base, baseSepolia } from "viem/chains";
import { registerPrivyBridge } from "./privy.jsx";

const sameText = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
// Stripe sells USDC, not ETH, on Base; `convert` below turns it into ETH.
const USDC = {
  [base.id]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  [baseSepolia.id]: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};
const isPrivyWallet = (w) => /^privy/.test(w?.walletClientType || "");

async function waitFor(check, message, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(message);
    await new Promise((r) => setTimeout(r, 80));
  }
}

function Bridge() {
  const privy = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { sendTransaction } = useSendTransaction();
  const { depositFunds } = useDepositFunds();
  const { swap } = useSwap();
  const { getAction } = useWalletActions();
  const pendingLogin = React.useRef(null);
  const settleLogin = (method, value) => {
    pendingLogin.current?.[method](value);
    pendingLogin.current = null;
  };
  const { login } = useLogin({
    onComplete: ({ user }) => settleLogin("resolve", user),
    onError: (code) =>
      settleLogin(
        "reject",
        new Error(code === "exited_auth_flow" ? "You closed the Privy window." : "Privy sign-in failed. Try again."),
      ),
  });

  // The functions below outlive a render, so they read the newest values from here.
  const now = React.useRef({});
  now.current = { privy, wallets, walletsReady, createWallet, login, sendTransaction, depositFunds, swap, getAction };

  React.useEffect(() => {
    async function logout() {
      await waitFor(() => now.current.privy.ready, "Privy did not start.");
      if (!now.current.privy.authenticated) return;
      await now.current.privy.logout();
      await waitFor(() => !now.current.privy.authenticated, "Could not log out of Privy.");
    }

    // Signs in to Privy if needed and returns the user's Privy wallet, creating it on first use.
    async function signIn(email) {
      await waitFor(
        () => now.current.privy.ready,
        "Privy did not start. Check the Privy App ID, and that this website is an allowed domain in the Privy dashboard.",
      );
      // A Privy session left over from another SC22 account must never be reused.
      if (now.current.privy.authenticated && !sameText(now.current.privy.user?.email?.address, email)) await logout();

      let user = now.current.privy.user;
      if (!now.current.privy.authenticated) {
        pendingLogin.current?.reject(new Error("Privy sign-in was restarted."));
        user = await new Promise((resolve, reject) => {
          pendingLogin.current = { resolve, reject };
          now.current.login({ loginMethods: ["email"], prefill: { type: "email", value: email } });
        });
        if (!sameText(user?.email?.address, email)) {
          await logout();
          throw new Error(`Sign in to Privy with the same email as your SC22 account (${email}).`);
        }
      }

      const hasWallet = (user?.linkedAccounts || []).some(
        (a) => a.type === "wallet" && a.chainType === "ethereum" && isPrivyWallet(a),
      );
      if (!hasWallet) await now.current.createWallet();
      return waitFor(
        () => now.current.walletsReady && now.current.wallets.find(isPrivyWallet),
        "Your Privy wallet did not load. Try again.",
      );
    }

    async function signInTo(address, email) {
      const wallet = await signIn(email);
      if (sameText(wallet.address, address)) return;
      throw new Error("Privy opened a different wallet than the one on your account. Use “Reconnect” first.");
    }

    async function open({ email, chainId, sponsorGas }) {
      const wallet = await signIn(email);
      if (chainId) await wallet.switchChain(chainId);
      const provider = await wallet.getEthereumProvider();
      if (!sponsorGas) return { address: wallet.address, provider };
      // Same provider, but transactions go through Privy's fee sponsorship.
      const request = async ({ method, params }) => {
        if (method !== "eth_sendTransaction") return provider.request({ method, params });
        const { to, data, value } = params[0];
        const { hash } = await now.current.sendTransaction(
          { to, data, value, chainId },
          { sponsor: true, address: wallet.address },
        );
        return hash;
      };
      return { address: wallet.address, provider: { request } };
    }

    // Buys USDC by card into the wallet. Test money can't be bought, so on the test network
    // this opens the provider's sandbox: the same steps, but nothing is charged or delivered.
    async function fund({ email, address, chainId }) {
      await signInTo(address, email);
      return now.current.depositFunds({
        destination: { asset: USDC[base.id], chain: `eip155:${base.id}`, wallet: address },
        fiat: {
          source: { assets: ["eur", "usd"], defaultAsset: "eur" },
          environment: chainId === base.id ? "production" : "sandbox",
          defaultAmount: "20",
          preferredProvider: "stripe",
        },
      });
    }

    // Swaps USDC (amount in its smallest unit) for ETH. Resolves to false if it is still running.
    async function convert({ email, address, chainId, amount }) {
      await signInTo(address, email);
      const account = await waitFor(
        () => now.current.privy.user?.linkedAccounts?.find((a) => a.type === "wallet" && sameText(a.address, address) && a.id),
        "Your Privy wallet did not load. Try again.",
      );
      let action = await now.current.swap(account.id, {
        source: { caip2: `eip155:${chainId}`, asset_address: USDC[chainId] },
        destination: { asset_address: "native" },
        base_amount: amount,
        amount_type: "exact_input",
        slippage_bps: 100,
      });
      const end = Date.now() + 90_000;
      while (action.status === "pending" && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 2000));
        // A failed status check says nothing about the swap itself, so keep asking.
        action = await now.current.getAction(account.id, action.id).catch(() => action);
      }
      if (action.status === "pending") return false;
      if (action.status !== "succeeded") throw new Error("The exchange didn't go through. Your USDC is still in your wallet.");
      return true;
    }

    registerPrivyBridge({ open, logout, fund, convert });
    return () => registerPrivyBridge(null);
  }, []);

  return null;
}

export default function PrivyBridge({ appId, chainId }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ["email"],
        appearance: { theme: "dark", landingHeader: "Your SC22 wallet" },
        embeddedWallets: { ethereum: { createOnLogin: "off" } },
        supportedChains: [base, baseSepolia],
        defaultChain: chainId === base.id ? base : baseSepolia,
      }}
    >
      <Bridge />
    </PrivyProvider>
  );
}
