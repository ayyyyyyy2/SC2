// Publishes every song that isn't an NFT release yet as a single NFT edition.
// Dry run by default; add --apply to write.
//
//   npm run songs:nft -- --price 19 --copies 100 [--royalty 5] [--price-eth 0.002] [--apply]
import "dotenv/config";
import { MongoClient } from "mongodb";
import { createNft } from "../lib/nft.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const apply = args.includes("--apply");
const pricePln = Number(opt("price", "19"));
const maxSupply = Number.parseInt(opt("copies", "100"), 10);
const royaltyBps = Math.round(Number(opt("royalty", "5")) * 100);
const priceEth = opt("price-eth", "");

const uri = process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGO_URL || process.env.DATABASE_URL;
if (!uri) {
  console.error("MONGODB_URI not set");
  process.exit(1);
}
const client = await MongoClient.connect(uri);
const db = client.db(process.env.MONGODB_DB || "sc22");
const nft = createNft({ getDb: async () => db });
const fakeReq = { headers: { host: process.env.APP_HOST || "localhost:3003" }, url: "/" };

try {
  nft.validateReleaseTerms({ pricePln, maxSupply, priceEth, acceptTerms: true });
  const covered = new Set(
    (await db.collection("nft_releases").find({ status: { $ne: "failed" } }, { projection: { songIds: 1 } }).toArray()).flatMap(
      (r) => r.songIds || [],
    ),
  );
  const songs = (await db.collection("songs").find({}, { projection: { id: 1, title: 1, ownerEmail: 1 } }).toArray()).filter(
    (s) => !covered.has(s.id),
  );
  console.log(`Songs without an NFT release: ${songs.length} → ${pricePln} zł, ${maxSupply} copies, royalty ${royaltyBps / 100}%`);
  let done = 0;
  for (const s of songs) {
    if (!apply) {
      console.log(`  would publish “${s.title}” (${s.ownerEmail})`);
      continue;
    }
    try {
      const r = await nft.publishSongRelease(fakeReq, { email: s.ownerEmail, songId: s.id, pricePln, maxSupply, royaltyBps, priceEth });
      done += 1;
      console.log(`  published “${s.title}” → token ${r.tokenId}`);
    } catch (e) {
      console.log(`  FAILED “${s.title}”: ${e?.message || e}`);
    }
  }
  console.log(apply ? `Published ${done} release(s).` : "Dry run – add --apply to publish.");
} catch (e) {
  console.error(e?.message || e);
  process.exitCode = 1;
} finally {
  await client.close();
}
