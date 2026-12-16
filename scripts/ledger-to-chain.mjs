// Going live on Base: moves every test-mode copy onto the blockchain.
// Each test-mode release is created on the contract (same price, copies, royalty),
// every copy is minted to its owner's wallet (in-app or MetaMask), open resale offers
// go back to their sellers, and history follows the release. Dry run by default.
//
//   npm run nft:go-live -- --pln-per-eth 13000            # show the plan
//   npm run nft:go-live -- --pln-per-eth 13000 --apply    # do it (costs gas)
//
// --pln-per-eth: how many zł one ETH is worth, used to set each release's ETH price
// from its zł price. Needs the chain settings in .env (NFT_RPC_URL, NFT_CONTRACT_ADDRESS,
// NFT_BACKEND_PRIVATE_KEY, WALLET_ENCRYPTION_KEY, APP_BASE_URL). Safe to re-run.
import "dotenv/config";
import { MongoClient } from "mongodb";
import { formatEther } from "viem";
import { createNft } from "../lib/nft.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const apply = args.includes("--apply");
const plnPerEth = Number(opt("pln-per-eth", "0"));
const baseUrl = (process.env.APP_BASE_URL || "").replace(/\/+$/, "");

const uri = process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL || process.env.DATABASE_URL;
if (!uri) {
  console.error("MONGODB_URI not set");
  process.exit(1);
}
if (!baseUrl.startsWith("https://") && !args.includes("--allow-http")) {
  console.error("Set APP_BASE_URL to the live https:// address first – NFT metadata links point there for good.");
  process.exit(1);
}
const client = await MongoClient.connect(uri);
const db = client.db(process.env.MONGODB_DB || "sc22");
const nft = createNft({ getDb: async () => db });

try {
  const s = await nft.migrateLedgerToChain({ plnPerEth, baseUrl, apply });
  console.log(
    `\n${s.releases} release(s), ${s.copies} cop${s.copies === 1 ? "y" : "ies"}, ${s.holders} owner(s), ~${s.transactions} transaction(s) left.`,
  );
  if (!apply) {
    const { createPublicClient, http } = await import("viem");
    const pc = createPublicClient({ transport: http(process.env.NFT_RPC_URL) });
    const gas = await pc.getGasPrice().catch(() => 0n);
    if (gas) console.log(`Rough gas cost at today's price: ~${formatEther(gas * 250_000n * BigInt(Math.max(1, s.transactions)))} ETH`);
    console.log("Dry run – add --apply to do it.");
  } else {
    console.log("Done. Switch the app to chain mode (it already is if these settings are on the server).");
  }
} catch (e) {
  console.error("Stopped:", e?.shortMessage || e?.message || e);
  console.error("Nothing is lost – fix the cause and run the same command again; it continues where it stopped.");
  process.exitCode = 1;
} finally {
  await client.close();
}
