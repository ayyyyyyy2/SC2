// Prints a brand-new Ethereum wallet (address + private key) for testnet use.
// The key is shown only in your terminal: copy it into an .env file, never into git or chat.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const key = generatePrivateKey();
const { address } = privateKeyToAccount(key);
const label = process.argv[2] || "wallet";
console.log(`\n${label}`);
console.log(`  address:     ${address}`);
console.log(`  private key: ${key}`);
console.log("\nKeep the private key secret. Fund the address with test ETH from a Base Sepolia faucet.\n");
