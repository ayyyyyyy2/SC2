// Creates an in-app NFT wallet for every existing account that has none yet.
// New accounts get one at registration; existing ones also get one on their next login,
// this script just does it for everybody at once.
//
//   npm run wallets:backfill
import "dotenv/config";
import { MongoClient } from "mongodb";
import { createNft } from "../lib/nft.js";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL || process.env.DATABASE_URL;
if (!uri) {
  console.error("MONGODB_URI not set");
  process.exit(1);
}
const client = await MongoClient.connect(uri);
const db = client.db(process.env.MONGODB_DB || "sc22");
const nft = createNft({ getDb: async () => db });

const pending = await db
  .collection("users")
  .find({ embeddedWallet: { $exists: false } }, { projection: { email: 1 } })
  .toArray();
console.log(`Accounts without a wallet: ${pending.length}`);
let done = 0;
for (const { email } of pending) {
  const user = await nft.ensureWallet(email);
  if (user?.embeddedWallet) done += 1;
  console.log(`  ${email} → ${user?.embeddedWallet}`);
}
console.log(`Created ${done} wallet(s).`);
await client.close();
