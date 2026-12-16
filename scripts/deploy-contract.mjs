// Compiles contracts/src/MusicEditions.sol and deploys it, without Foundry.
//
//   1. cp contracts/.env.example contracts/.env and fill DEPLOYER_KEY, TREASURY, BACKEND_SIGNER
//   2. npm run contract:deploy               (Base Sepolia testnet)
//
// Then copy the printed NFT_* lines into the app's .env and restart the server.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createPublicClient, createWalletClient, formatEther, getAddress, http, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";

const require = createRequire(import.meta.url);
const solc = require("solc");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, "contracts/.env") });

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

const network = (process.env.NETWORK || "base-sepolia").toLowerCase();
const chain = network === "base" ? base : baseSepolia;
if (chain.id === base.id && process.env.CONFIRM_MAINNET !== "yes") {
  fail("Refusing to deploy to Base mainnet without CONFIRM_MAINNET=yes (audit + multisig first).");
}
const rpc = (chain.id === base.id ? process.env.BASE_RPC : process.env.BASE_SEPOLIA_RPC) || chain.rpcUrls.default.http[0];
const deployerKey = (process.env.DEPLOYER_KEY || "").trim();
if (!/^0x[0-9a-fA-F]{64}$/.test(deployerKey)) fail("Set DEPLOYER_KEY (0x + 64 hex) in contracts/.env");
const deployer = privateKeyToAccount(deployerKey);
const treasury = (process.env.TREASURY || deployer.address).trim();
const backend = (process.env.BACKEND_SIGNER || "").trim();
if (!isAddress(treasury)) fail("TREASURY is not a valid address");
if (!isAddress(backend)) fail("Set BACKEND_SIGNER (address of the server wallet) in contracts/.env");

// --- compile ---------------------------------------------------------------
const sourcePath = path.join(root, "contracts/src/MusicEditions.sol");
const input = {
  language: "Solidity",
  sources: { "MusicEditions.sol": { content: fs.readFileSync(sourcePath, "utf8") } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};
const findImports = (p) => {
  const file = path.join(root, "node_modules", p);
  return fs.existsSync(file) ? { contents: fs.readFileSync(file, "utf8") } : { error: `not found: ${p}` };
};
console.log("Compiling MusicEditions.sol …");
const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errors = (out.errors || []).filter((e) => e.severity === "error");
if (errors.length) fail(errors.map((e) => e.formattedMessage).join("\n"));
const { abi, evm } = out.contracts["MusicEditions.sol"].MusicEditions;
const bytecode = `0x${evm.bytecode.object}`;

// --- deploy ----------------------------------------------------------------
const transport = http(rpc);
const pub = createPublicClient({ chain, transport });
const wallet = createWalletClient({ chain, transport, account: deployer });
const balance = await pub.getBalance({ address: deployer.address });
console.log(`Network:  ${chain.name} (${chain.id})`);
console.log(`Deployer: ${deployer.address} – balance ${formatEther(balance)} ETH`);
if (balance === 0n) fail("Deployer has no ETH. Get test ETH from a Base Sepolia faucet first.");

const deployHash = await wallet.deployContract({ abi, bytecode, args: [deployer.address, getAddress(treasury)] });
console.log(`Deploying … tx ${deployHash}`);
const receipt = await pub.waitForTransactionReceipt({ hash: deployHash });
const address = receipt.contractAddress;
if (receipt.status !== "success" || !address) fail("Deployment failed");
console.log(`Contract: ${address}`);

for (const role of ["PUBLISHER_ROLE", "MINTER_ROLE", "REGISTRAR_ROLE"]) {
  const id = await pub.readContract({ address, abi, functionName: role });
  const hash = await wallet.writeContract({ address, abi, functionName: "grantRole", args: [id, getAddress(backend)] });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`Granted ${role} to ${backend}`);
}

fs.mkdirSync(path.join(root, "contracts/deployments"), { recursive: true });
fs.writeFileSync(
  path.join(root, `contracts/deployments/${chain.id}.json`),
  JSON.stringify({ chainId: chain.id, address, deployer: deployer.address, treasury, backend, tx: deployHash, at: new Date().toISOString() }, null, 2),
);

const explorer = chain.blockExplorers?.default?.url;
console.log(`\n✓ Done${explorer ? ` – ${explorer}/address/${address}` : ""}`);
console.log("\nAdd to the app's .env (plus NFT_BACKEND_PRIVATE_KEY = the key of BACKEND_SIGNER):\n");
console.log(`NFT_CHAIN=${chain.id === base.id ? "base" : "base-sepolia"}`);
console.log(`NFT_RPC_URL=${rpc}`);
console.log(`NFT_CONTRACT_ADDRESS=${address}\n`);
