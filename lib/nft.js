// NFT editions layer for SC22 (see "Platforma muzyczna NFT – przewodnik").
//
// A song can be put on sale as a limited (or unlimited) edition. Owning a copy
// (an ERC-1155 token) unlocks the full stream; everyone else hears a 30-second
// preview. Two backends share the same API:
//
//   • chain  – NFT_RPC_URL + NFT_CONTRACT_ADDRESS + NFT_BACKEND_PRIVATE_KEY set:
//              releases/mints go to the MusicEditions contract (Base / Base Sepolia),
//              ownership is read from the contract (balanceOf).
//   • ledger – nothing set: the same rules are enforced in MongoDB so the app
//              works locally before the contract is deployed.
//
// Card payments go through Stripe Checkout when STRIPE_SECRET_KEY is set; the
// webhook mints the copy. Without Stripe, "demo" purchases mint for free so the
// flow can be tried end to end (never enable them in production).

import crypto from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseEther,
  parseEventLogs,
  verifyMessage,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";
import { musicEditionsAbi } from "../shared/musicEditionsAbi.js";

export const PREVIEW_SECONDS = 30;
const PREVIEW_FALLBACK_BYTES = 960_000; // ≈30 s at 256 kbps when duration is unknown
const PLATFORM_FEE_BPS = 1000; // keep in sync with MusicEditions.platformFeeBps
const MAX_ROYALTY_BPS = 1000;
const RESALE_FEE_BPS = 250; // keep in sync with MusicEditions.resaleFeeBps
const MAX_LISTING_DAYS = 90;
const MAX_ALBUM_TRACKS = 50;
// Embedded wallets start with 0 ETH; the platform tops them up with just enough
// gas for transfers and listings so users never need to buy crypto.
// ETH below this in an old in-app wallet isn't worth the fee of moving it.
const OLD_WALLET_DUST_WEI = parseEther("0.00001");
const SIGN_IN_PRIVY = "Confirm this in your Privy wallet – reload the app and try again.";
const GAS_TOPUP_MAX_WEI = parseEther(process.env.NFT_GAS_TOPUP_MAX_ETH || "0.0005");
const AUTH_TTL_SEC = 30 * 24 * 3600;
const STREAM_TTL_SEC = 10 * 60;
const OWNERSHIP_CACHE_MS = 30_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Config

// What the card top-up delivers.
const USDC = {
  [base.id]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  [baseSepolia.id]: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};

function readConfig() {
  const env = process.env;
  const rpcUrl = (env.NFT_RPC_URL || "").trim();
  const contractAddress = (env.NFT_CONTRACT_ADDRESS || "").trim();
  const backendKey = (env.NFT_BACKEND_PRIVATE_KEY || "").trim();
  const chain = env.NFT_CHAIN === "base" ? base : baseSepolia;
  const chainEnabled = Boolean(rpcUrl && isAddress(contractAddress) && /^0x[0-9a-fA-F]{64}$/.test(backendKey));
  const stripeEnabled = Boolean((env.STRIPE_SECRET_KEY || "").trim());
  const demoFlag = (env.NFT_DEMO_PURCHASES || "").trim().toLowerCase();
  const demo = demoFlag ? demoFlag === "true" : !stripeEnabled && !chainEnabled;
  return {
    mode: chainEnabled ? "chain" : "ledger",
    chain,
    rpcUrl,
    contractAddress: chainEnabled ? getAddress(contractAddress) : null,
    backendKey,
    stripeSecret: (env.STRIPE_SECRET_KEY || "").trim(),
    stripeWebhookSecret: (env.STRIPE_WEBHOOK_SECRET || "").trim(),
    stripeEnabled,
    demo,
    appBaseUrl: (env.APP_BASE_URL || "").trim().replace(/\/+$/, ""),
  };
}

function authSecret() {
  const explicit = (process.env.AUTH_SECRET || "").trim();
  if (explicit) return explicit;
  // Stable server-only fallback so tokens survive restarts; set AUTH_SECRET in production.
  const seed = process.env.MONGODB_URI || process.env.MONGO_URI || "sc22-dev";
  return crypto.createHash("sha256").update(`sc22-auth:${seed}`).digest("hex");
}

// ---------------------------------------------------------------------------
// Signed tokens (login sessions + short-lived stream links)

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function sign(payload) {
  const body = b64url(JSON.stringify(payload));
  const sig = b64url(crypto.createHmac("sha256", authSecret()).update(body).digest());
  return `${body}.${sig}`;
}

function verify(token, kind) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = b64url(crypto.createHmac("sha256", authSecret()).update(body).digest());
  const a = Buffer.from(sig || "");
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || payload.k !== kind) return null;
  if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export function issueAuthToken(email) {
  return sign({ k: "auth", e: normalizeEmail(email), exp: Math.floor(Date.now() / 1000) + AUTH_TTL_SEC });
}

export function authEmailFrom(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const payload = verify(token, "auth");
  return payload ? payload.e : "";
}

// ---------------------------------------------------------------------------
// Wallets live in Privy; the server only knows their addresses. Accounts made before that
// had an in-app wallet whose key is stored encrypted (AES-256-GCM) with WALLET_ENCRYPTION_KEY.
// No new ones are created. The old keys are kept: releases already on chain pay their
// revenue to those addresses for good, and moveOldWallet() needs the key to pass it on.

let walletKeyWarned = false;
function walletCipherKey() {
  const raw = (process.env.WALLET_ENCRYPTION_KEY || "").trim();
  if (raw) {
    const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (buf.length !== 32) throw new Error("WALLET_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)");
    return buf;
  }
  if (!process.env.AUTH_SECRET) {
    throw new Error("Set WALLET_ENCRYPTION_KEY (or at least AUTH_SECRET) to use the old in-app wallets.");
  }
  if (!walletKeyWarned) {
    walletKeyWarned = true;
    console.warn("[nft] WALLET_ENCRYPTION_KEY not set – deriving one from AUTH_SECRET. Set it before going live.");
  }
  return crypto.createHash("sha256").update(`sc22-wallet:${authSecret()}`).digest();
}

function decryptPrivateKey(enc) {
  if (!enc || enc.v !== 1) throw new Error("No in-app wallet key");
  const decipher = crypto.createDecipheriv("aes-256-gcm", walletCipherKey(), Buffer.from(enc.iv, "base64"));
  decipher.setAuthTag(Buffer.from(enc.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(enc.ct, "base64")), decipher.final()]).toString("utf8");
}

function shortAddress(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

// The user's own wallet (in Privy), or null while they haven't set it up.
function privyWalletOf(user) {
  return (user?.walletProvider === "privy" && user.evmWallet) || null;
}

function requirePrivyWallet(user) {
  if (!privyWalletOf(user)) throw new HttpError(400, "Set up your wallet first – use the wallet button at the top.");
}

// Every address holding this user's copies: the Privy wallet plus an old in-app wallet not emptied yet.
function walletsOf(user) {
  return [...new Set([user?.evmWallet, user?.embeddedWallet].filter(Boolean))];
}

// ---------------------------------------------------------------------------
// HTTP helpers

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json", ...CORS });
  res.end(JSON.stringify(payload));
}

async function readRaw(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const raw = await readRaw(req);
  try {
    return JSON.parse(raw.toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

function requestBaseUrl(req, cfg) {
  if (cfg.appBaseUrl) return cfg.appBaseUrl;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3003").split(",")[0].trim();
  return `${proto}://${host}`;
}

// Flatten nested params into Stripe's form encoding (a[b][0][c]=v).
function stripeForm(params, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === "object") stripeForm(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

function verifyStripeSignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    }),
  );
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`)
    .digest("hex");
  const signatures = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  return signatures.some((sig) => {
    const a = Buffer.from(sig, "hex");
    const b = Buffer.from(expected, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

// ---------------------------------------------------------------------------

export function createNft({ getDb }) {
  let indexesReady;
  let clients;
  const ownershipCache = new Map();

  async function cols() {
    const db = await getDb();
    const c = {
      users: db.collection("users"),
      songs: db.collection("songs"),
      releases: db.collection("nft_releases"),
      holdings: db.collection("nft_holdings"),
      orders: db.collection("nft_orders"),
      counters: db.collection("nft_counters"),
      listings: db.collection("nft_listings"),
      events: db.collection("nft_events"),
      payouts: db.collection("nft_payouts"),
      notifications: db.collection("nft_notifications"),
    };
    if (!indexesReady) {
      indexesReady = Promise.all([
        c.releases.createIndex({ id: 1 }, { unique: true }),
        c.releases.createIndex({ songIds: 1 }),
        c.releases.createIndex({ ownerEmail: 1 }),
        c.releases.createIndex(
          { tokenId: 1, mode: 1 },
          { unique: true, partialFilterExpression: { tokenId: { $type: "string" } } },
        ),
        c.holdings.createIndex({ email: 1, tokenId: 1 }, { unique: true }),
        c.listings.createIndex({ id: 1 }, { unique: true }),
        c.listings.createIndex({ status: 1, mode: 1, releaseId: 1 }),
        c.listings.createIndex({ sellerEmail: 1, status: 1 }),
        c.events.createIndex({ key: 1 }, { unique: true }),
        c.events.createIndex({ releaseId: 1, at: -1 }),
        c.payouts.createIndex({ orderId: 1 }, { unique: true }),
        c.notifications.createIndex({ eventKey: 1, email: 1 }, { unique: true }),
        c.notifications.createIndex({ email: 1, at: -1 }),
        c.orders.createIndex({ id: 1 }, { unique: true }),
        c.orders.createIndex({ email: 1, createdAt: -1 }),
        c.orders.createIndex(
          { txHash: 1 },
          { unique: true, partialFilterExpression: { txHash: { $type: "string" } } },
        ),
        c.users.createIndex(
          { embeddedWallet: 1 },
          { unique: true, partialFilterExpression: { embeddedWallet: { $type: "string" } } },
        ),
        c.users.createIndex(
          { evmWallet: 1 },
          { unique: true, partialFilterExpression: { evmWallet: { $type: "string" } } },
        ),
      ]).catch((e) => {
        indexesReady = undefined;
        throw e;
      });
    }
    await indexesReady;
    return c;
  }

  function chainClients(cfg) {
    if (cfg.mode !== "chain") return null;
    const key = `${cfg.rpcUrl}|${cfg.contractAddress}|${cfg.chain.id}`;
    if (clients?.key === key) return clients;
    const transport = http(cfg.rpcUrl);
    const account = privateKeyToAccount(cfg.backendKey);
    clients = {
      key,
      account,
      publicClient: createPublicClient({ chain: cfg.chain, transport }),
      walletClient: createWalletClient({ chain: cfg.chain, transport, account }),
    };
    return clients;
  }

  async function findUser(email) {
    const { users } = await cols();
    return users.findOne({ email: normalizeEmail(email) });
  }

  async function requireUser(req) {
    const email = authEmailFrom(req);
    if (!email) throw new HttpError(401, "Log in again to continue (session expired).");
    const user = await findUser(email);
    if (!user) throw new HttpError(401, "Account not found");
    return user;
  }

  // Signs with an old in-app wallet; only used to move its contents to Privy.
  function userWalletClient(user, cfg) {
    const account = privateKeyToAccount(decryptPrivateKey(user.walletKeyEnc));
    return createWalletClient({ chain: cfg.chain, transport: http(cfg.rpcUrl), account });
  }

  function friendlyChainError(e) {
    const msg = [e?.shortMessage, e?.details, e?.message].filter(Boolean).join(" ") || String(e);
    if (/insufficient funds|doesn't have enough funds/i.test(msg)) {
      return "Not enough ETH in your wallet for the price plus network fee.";
    }
    return e?.shortMessage || e?.message || String(e);
  }

  function publicRelease(r) {
    return {
      releaseId: r.id,
      tokenId: r.tokenId,
      songIds: r.songIds,
      type: r.type || (r.songIds?.length > 1 ? "album" : "single"),
      title: r.title,
      description: r.description || "",
      artworkFileId: r.artworkFileId || null,
      pricePln: r.pricePln,
      priceEth: r.priceWei ? formatEther(BigInt(r.priceWei)) : null,
      maxSupply: r.maxSupply,
      minted: r.minted,
      royaltyBps: r.royaltyBps,
      active: r.active,
      status: r.status,
      mode: r.mode,
    };
  }

  // ---- ownership -----------------------------------------------------------

  async function ownsAnyRelease(user, releases, cfg) {
    if (!user || !releases.length) return false;
    if (cfg.mode === "chain") {
      const wallets = walletsOf(user);
      if (!wallets.length) return false;
      const tokenIds = releases.filter((r) => r.mode === "chain" && r.tokenId).map((r) => BigInt(r.tokenId));
      if (!tokenIds.length) return false;
      const cacheKey = `${wallets.join("+")}:${tokenIds.join(",")}`;
      const hit = ownershipCache.get(cacheKey);
      if (hit && hit.at > Date.now() - OWNERSHIP_CACHE_MS) return hit.value;
      const { publicClient } = chainClients(cfg);
      const balances = await publicClient.readContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "balanceOfBatch",
        args: [wallets.flatMap((w) => tokenIds.map(() => w)), wallets.flatMap(() => tokenIds)],
      });
      const value = balances.some((b) => b > 0n);
      ownershipCache.set(cacheKey, { at: Date.now(), value });
      return value;
    }
    const { holdings } = await cols();
    const tokenIds = releases.filter((r) => r.mode === "ledger").map((r) => r.tokenId);
    if (!tokenIds.length) return false;
    const row = await holdings.findOne({ email: user.email, tokenId: { $in: tokenIds }, amount: { $gt: 0 } });
    return Boolean(row);
  }

  async function releasesForSong(songId, cfg) {
    const { releases } = await cols();
    return releases.find({ songIds: songId, mode: cfg.mode, status: "live" }).toArray();
  }

  // ---- public helpers used by server.js ------------------------------------

  async function enrichSongsWithEditions(songs) {
    if (!Array.isArray(songs) || !songs.length) return songs;
    const cfg = readConfig();
    const { releases } = await cols();
    const ids = songs.map((s) => s.id).filter(Boolean);
    const rows = await releases.find({ songIds: { $in: ids }, mode: cfg.mode, status: "live" }).toArray();
    const bySong = new Map();
    for (const r of rows) for (const id of r.songIds) if (!bySong.has(id)) bySong.set(id, publicRelease(r));
    return songs.map((s) => (bySong.has(s.id) ? { ...s, edition: bySong.get(s.id) } : s));
  }

  async function assertSongDeletable(songId) {
    const { releases } = await cols();
    const sold = await releases.findOne({ songIds: songId, minted: { $gt: 0 } });
    if (sold) throw new Error("Copies of this song were sold, so it can't be deleted. Stop sales instead.");
    // An unsold album just loses this track; the album is removed once no tracks are left.
    await releases.updateMany({ songIds: songId, minted: 0, type: "album" }, { $pull: { songIds: songId } });
    await releases.deleteMany({ $or: [{ songIds: songId, minted: 0 }, { type: "album", minted: 0, songIds: { $size: 0 } }] });
  }

  // True when a stored artwork file is still used by another song or a release
  // (album tracks share the album cover), so deleting one song must keep it.
  async function artworkInUse(fileId, exceptSongId) {
    if (!fileId) return false;
    const c = await cols();
    const id = String(fileId);
    const song = await c.songs.findOne({ artworkFileId: id, id: { $ne: exceptSongId } }, { projection: { _id: 1 } });
    if (song) return true;
    return Boolean(await c.releases.findOne({ artworkFileId: id, songIds: { $ne: exceptSongId } }, { projection: { _id: 1 } }));
  }

  // Album upload: creates every track as a song and publishes ONE NFT for the whole album.
  async function publishAlbumUpload(req, { email, title, description, tags, artworkFileId, tracks, terms }) {
    const c = await cols();
    const owner = normalizeEmail(email);
    const albumTitle = String(title || "").trim().slice(0, 120);
    if (!albumTitle) throw new HttpError(400, "Give the album a title.");
    if (!Array.isArray(tracks) || tracks.length < 2) throw new HttpError(400, "An album needs at least two tracks.");
    if (tracks.length > MAX_ALBUM_TRACKS) throw new HttpError(400, `An album can have at most ${MAX_ALBUM_TRACKS} tracks.`);
    tracks.forEach((t, i) => {
      if (!String(t.title || "").trim()) throw new HttpError(400, `Track ${i + 1} needs a title.`);
      if (!t.audioFileId) throw new HttpError(400, `Track ${i + 1} needs an audio file.`);
    });
    validateReleaseTerms(terms);
    const user = await c.users.findOne({ email: owner });
    if (!user) throw new HttpError(404, "Account not found");
    const albumId = crypto.randomUUID();
    const now = Date.now();
    const docs = tracks.map((t, i) => ({
      id: crypto.randomUUID(),
      ownerEmail: owner,
      title: String(t.title).trim().slice(0, 120),
      description: "",
      tags: Array.isArray(tags) ? tags : [],
      durationSec: Math.max(0, Math.round(Number(t.durationSec) || 0)) || null,
      artworkFileId: artworkFileId || null,
      audioFileId: String(t.audioFileId),
      albumId,
      albumTitle,
      trackNumber: i + 1,
      // Track 1 is the newest so lists sorted by date show the album in order.
      createdAt: new Date(now - i).toISOString(),
    }));
    await c.songs.insertMany(docs);
    try {
      const withWallet = (await findUser(owner)) || user;
      const release = await publishRelease(
        { ...withWallet, email: normalizeEmail(withWallet.email) },
        {
          type: "album",
          songIds: docs.map((d) => d.id),
          title: albumTitle,
          description,
          pricePln: terms.pricePln,
          maxSupply: terms.maxSupply,
          royaltyBps: terms.royaltyBps,
          priceEth: terms.priceEth,
          acceptTerms: true,
        },
        requestBaseUrl(req, readConfig()),
      );
      return { albumId, songs: docs, release };
    } catch (e) {
      await c.songs.deleteMany({ id: { $in: docs.map((d) => d.id) } });
      await c.releases.deleteMany({ songIds: { $in: docs.map((d) => d.id) }, minted: 0 });
      throw e;
    }
  }

  // Decides what /api/audio/:fileId may stream.
  // Songs uploaded before durations were recorded have none, and the byte-based fallback
  // assumes compressed audio – far too short for WAV (a "30 s" preview ended after ~5 s).
  // For WAV files the header gives the exact byte rate; the result is saved on the song.
  async function durationFromAudioHeader(song, fileId) {
    try {
      const songsDb = await getDb();
      const mediaDb = process.env.MEDIA_DB?.trim() ? songsDb.client.db(process.env.MEDIA_DB.trim()) : songsDb;
      const { ObjectId } = await import("mongodb");
      const oid = new ObjectId(String(fileId));
      const db = mediaDb;
      const file = await db.collection("audio.files").findOne({ _id: oid }, { projection: { length: 1 } });
      const chunk = await db.collection("audio.chunks").findOne({ files_id: oid, n: 0 });
      if (!file || !chunk) return 0;
      const buf = Buffer.from(chunk.data.buffer ?? chunk.data);
      if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return 0;
      let byteRate = 0;
      for (let off = 12; off + 8 <= buf.length; ) {
        const id = buf.toString("ascii", off, off + 4);
        const size = buf.readUInt32LE(off + 4);
        if (id === "fmt " && off + 16 <= buf.length) byteRate = buf.readUInt32LE(off + 16);
        if (id === "data" || byteRate) break;
        off += 8 + size + (size % 2);
      }
      if (!byteRate) return 0;
      const durationSec = Math.round(file.length / byteRate);
      if (durationSec > 0) await songsDb.collection("songs").updateOne({ id: song.id, durationSec: null }, { $set: { durationSec } });
      return durationSec;
    } catch {
      return 0;
    }
  }

  async function audioAccess(req, fileId) {
    const cfg = readConfig();
    const { songs } = await cols();
    const song = await songs.findOne({ audioFileId: String(fileId) });
    if (!song) return { full: true };
    const rel = await releasesForSong(song.id, cfg);
    if (!rel.length) return { full: true };
    const url = new URL(req.url ?? "/", "http://localhost");
    const st = verify(url.searchParams.get("st") || "", "stream");
    if (st && st.f === String(fileId) && st.full === true) return { full: true };
    const durationSec = Number(song.durationSec) || (await durationFromAudioHeader(song, fileId)) || 0;
    return {
      full: false,
      previewBytes(length) {
        if (!length) return PREVIEW_FALLBACK_BYTES;
        if (durationSec > PREVIEW_SECONDS) return Math.max(1, Math.floor((length * PREVIEW_SECONDS) / durationSec));
        if (durationSec > 0) return length;
        return Math.min(length, PREVIEW_FALLBACK_BYTES);
      },
    };
  }

  // ---- minting / fulfilment -------------------------------------------------

  async function fulfillOrder(orderId) {
    const cfg = readConfig();
    const c = await cols();
    const order = await c.orders.findOneAndUpdate(
      { id: orderId, status: "paid" },
      { $set: { status: "minting", updatedAt: new Date().toISOString() } },
      { returnDocument: "after" },
    );
    if (!order) return null; // already handled (idempotent)
    if (order.kind === "resale") return fulfillResale(order);
    const release = await c.releases.findOne({ id: order.releaseId });
    try {
      if (!release) throw new HttpError(404, "Release not found");
      if (release.mode === "chain") {
        const user = await c.users.findOne({ email: order.email });
        if (!user?.evmWallet) throw new Error("Buyer has no linked wallet");
        await ensureRegistered(user.evmWallet, cfg);
        const { walletClient, publicClient } = chainClients(cfg);
        const hash = await walletClient.writeContract({
          address: cfg.contractAddress,
          abi: musicEditionsAbi,
          functionName: "mintTo",
          args: [user.evmWallet, BigInt(release.tokenId), 1n],
        });
        await c.orders.updateOne({ id: order.id }, { $set: { txHash: hash } });
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
        if (receipt.status !== "success") throw new Error("mintTo reverted");
        await syncMinted(release, cfg);
        ownershipCache.clear();
        await c.orders.updateOne(
          { id: order.id },
          { $set: { status: "minted", mintedAt: new Date().toISOString() }, $unset: { lastError: "" } },
        );
        await recordMintEvent(order, release, user.evmWallet, hash);
      } else {
        const bumped = await c.releases.findOneAndUpdate(
          {
            id: release.id,
            active: true,
            $or: [{ maxSupply: 0 }, { $expr: { $lt: ["$minted", "$maxSupply"] } }],
          },
          { $inc: { minted: 1 } },
          { returnDocument: "after" },
        );
        if (!bumped) {
          await c.orders.updateOne(
            { id: order.id },
            { $set: { status: "failed", lastError: "Sold out or sales stopped – refund required" } },
          );
          return null;
        }
        await c.holdings.updateOne(
          { email: order.email, tokenId: release.tokenId },
          {
            $inc: { amount: 1 },
            $setOnInsert: { email: order.email, tokenId: release.tokenId, createdAt: new Date().toISOString() },
          },
          { upsert: true },
        );
        await c.orders.updateOne(
          { id: order.id },
          { $set: { status: "minted", mintedAt: new Date().toISOString() }, $unset: { lastError: "" } },
        );
        await recordMintEvent(order, release, null, null);
      }
      return order.id;
    } catch (e) {
      // Leave it as "paid" so it is retried later (see retryPaidOrders).
      await c.orders.updateOne(
        { id: order.id },
        { $set: { status: "paid", lastError: String(e?.message || e).slice(0, 300) } },
      );
      throw e;
    }
  }

  async function retryPaidOrders(email) {
    const { orders } = await cols();
    const pending = await orders.find({ email, status: "paid" }).limit(5).toArray();
    for (const o of pending) await fulfillOrder(o.id).catch(() => {});
  }

  async function syncMinted(release, cfg) {
    const { publicClient } = chainClients(cfg);
    const onchain = await publicClient.readContract({
      address: cfg.contractAddress,
      abi: musicEditionsAbi,
      functionName: "releases",
      args: [BigInt(release.tokenId)],
    });
    const minted = Number(onchain[3]);
    const { releases } = await cols();
    await releases.updateOne({ id: release.id }, { $set: { minted } });
    return minted;
  }

  // ---- route handlers -------------------------------------------------------

  async function getConfig() {
    const cfg = readConfig();
    return {
      mode: cfg.mode,
      chainId: cfg.chain.id,
      chainName: cfg.chain.name,
      contractAddress: cfg.contractAddress,
      explorer: cfg.chain.blockExplorers?.default?.url || null,
      cardPayments: cfg.stripeEnabled,
      cryptoPayments: cfg.mode === "chain",
      demoPurchases: cfg.demo,
      platformFeeBps: PLATFORM_FEE_BPS,
      previewSeconds: PREVIEW_SECONDS,
      // Public identifier, safe to send to the browser. Empty = wallets can't be set up yet.
      privyAppId: (process.env.PRIVY_APP_ID || "").trim() || null,
      // Privy pays the network fees (needs "Sponsor gas fees" in the Privy dashboard).
      privySponsorGas: /^(1|true|yes)$/i.test((process.env.PRIVY_SPONSOR_GAS || "").trim()),
    };
  }

  async function createRelease(req) {
    const user = await requireUser(req);
    const body = await readJson(req);
    return publishRelease(user, body, requestBaseUrl(req, readConfig()));
  }

  // Checks the price / copies fields of a release before anything is saved.
  function validateReleaseTerms(body) {
    const pricePln = Math.round(Number(body.pricePln) * 100) / 100;
    const maxSupply = Number.parseInt(body.maxSupply ?? 0, 10);
    if (!Number.isFinite(pricePln) || pricePln < 2 || pricePln > 10_000) {
      throw new HttpError(400, "Price must be between 2 and 10 000 zł.");
    }
    if (!Number.isInteger(maxSupply) || maxSupply < 0 || maxSupply > 1_000_000) {
      throw new HttpError(400, "Edition size must be 0 (unlimited) to 1 000 000.");
    }
    if (body.acceptTerms !== true) {
      throw new HttpError(400, "Accept the publishing terms and confirm you hold the rights to this music.");
    }
    if (readConfig().mode === "chain" && !(String(body.priceEth ?? "").trim() && Number(body.priceEth) > 0)) {
      throw new HttpError(400, "Set an ETH price for on-chain sales.");
    }
    return { pricePln, maxSupply };
  }

  async function publishRelease(user, body, baseUrl) {
    const cfg = readConfig();
    const songIds = [
      ...new Set((Array.isArray(body.songIds) ? body.songIds : [body.songId]).map((x) => String(x || "").trim()).filter(Boolean)),
    ];
    const isAlbum = songIds.length > 1 || body.type === "album";
    const pricePln = Math.round(Number(body.pricePln) * 100) / 100;
    const maxSupply = Number.parseInt(body.maxSupply ?? 0, 10);
    const royaltyBps = Number.parseInt(body.royaltyBps ?? 500, 10);
    if (!songIds.length) throw new HttpError(400, "Pick at least one song.");
    if (songIds.length > MAX_ALBUM_TRACKS) throw new HttpError(400, `An album can have at most ${MAX_ALBUM_TRACKS} tracks.`);
    if (isAlbum && songIds.length < 2) throw new HttpError(400, "An album needs at least two tracks.");
    if (body.acceptTerms !== true) {
      throw new HttpError(400, "Accept the publishing terms and confirm you hold the rights to this music.");
    }
    const albumTitle = String(body.title || "").trim().slice(0, 120);
    if (isAlbum && !albumTitle) throw new HttpError(400, "Give the album a title.");
    const description = String(body.description || "").trim().slice(0, 1000);
    if (!Number.isFinite(pricePln) || pricePln < 2 || pricePln > 10_000) {
      throw new HttpError(400, "Price must be between 2 and 10 000 zł.");
    }
    if (!Number.isInteger(maxSupply) || maxSupply < 0 || maxSupply > 1_000_000) {
      throw new HttpError(400, "Edition size must be 0 (unlimited) to 1 000 000.");
    }
    if (!Number.isInteger(royaltyBps) || royaltyBps < 0 || royaltyBps > MAX_ROYALTY_BPS) {
      throw new HttpError(400, "Resale royalty must be between 0% and 10%.");
    }
    let priceWei = null;
    if (body.priceEth !== undefined && body.priceEth !== null && String(body.priceEth).trim() !== "") {
      try {
        priceWei = parseEther(String(body.priceEth).trim());
      } catch {
        throw new HttpError(400, "Invalid ETH price.");
      }
      if (priceWei <= 0n) priceWei = null;
    }

    const c = await cols();
    const found = await c.songs.find({ id: { $in: songIds } }).toArray();
    const songsById = new Map(found.map((x) => [x.id, x]));
    const tracks = songIds.map((id) => songsById.get(id));
    if (tracks.some((t) => !t)) throw new HttpError(404, "Song not found");
    if (tracks.some((t) => normalizeEmail(t.ownerEmail) !== user.email)) {
      throw new HttpError(403, "Only the artist can sell copies.");
    }
    const song = tracks[0];
    if (!isAlbum) {
      const existing = await c.releases.findOne({
        songIds: song.id,
        mode: cfg.mode,
        status: { $ne: "failed" },
        type: { $ne: "album" },
      });
      if (existing) throw new HttpError(409, "This song is already on sale.");
    }

    if (cfg.mode === "chain") {
      requirePrivyWallet(user); // sales revenue and royalties go there
      if (!priceWei) throw new HttpError(400, "Set an ETH price for on-chain sales.");
    }

    const now = new Date().toISOString();
    const doc = {
      id: crypto.randomUUID(),
      mode: cfg.mode,
      type: isAlbum ? "album" : "single",
      songIds,
      ownerEmail: user.email,
      artistWallet: user.evmWallet || null,
      title: isAlbum ? albumTitle : song.title,
      description,
      artworkFileId: tracks.find((t) => t.artworkFileId)?.artworkFileId || null,
      termsAcceptedAt: new Date().toISOString(),
      pricePln,
      priceWei: priceWei ? priceWei.toString() : null,
      maxSupply,
      minted: 0,
      royaltyBps,
      active: true,
      status: "processing",
      tokenId: null,
      createdAt: now,
    };
    await c.releases.insertOne(doc);

    try {
      if (cfg.mode === "chain") {
        const { walletClient, publicClient } = chainClients(cfg);
        const tokenUri = `${baseUrl}/api/nft/metadata/{id}`;
        const hash = await walletClient.writeContract({
          address: cfg.contractAddress,
          abi: musicEditionsAbi,
          functionName: "createRelease",
          args: [user.evmWallet, priceWei, BigInt(maxSupply), BigInt(royaltyBps), tokenUri],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
        const [created] = parseEventLogs({ abi: musicEditionsAbi, logs: receipt.logs, eventName: "ReleaseCreated" });
        if (receipt.status !== "success" || !created) throw new Error("createRelease failed");
        doc.tokenId = created.args.id.toString();
        doc.createTx = hash;
      } else {
        const counter = await c.counters.findOneAndUpdate(
          { _id: "ledgerTokenId" },
          { $inc: { seq: 1 } },
          { upsert: true, returnDocument: "after" },
        );
        doc.tokenId = String(counter.seq);
      }
      doc.status = "live";
      await c.releases.updateOne(
        { id: doc.id },
        { $set: { tokenId: doc.tokenId, status: "live", createTx: doc.createTx || null } },
      );
      await recordEvent({
        key: `release:${doc.id}`,
        type: "published",
        releaseId: doc.id,
        tokenId: doc.tokenId,
        toEmail: user.email,
        toWallet: user.evmWallet || null,
        txHash: doc.createTx || null,
      });
    } catch (e) {
      await c.releases.updateOne({ id: doc.id }, { $set: { status: "failed", lastError: String(e?.message || e) } });
      throw new HttpError(502, `Could not create the release: ${e?.shortMessage || e?.message || e}`);
    }
    return publicRelease(doc);
  }

  async function setActiveOnChain(release, active, cfg) {
    const { walletClient, publicClient } = chainClients(cfg);
    const hash = await walletClient.writeContract({
      address: cfg.contractAddress,
      abi: musicEditionsAbi,
      functionName: "setActive",
      args: [BigInt(release.tokenId), active],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new HttpError(502, "Could not change the sale on the blockchain. Try again.");
  }

  async function setReleaseActive(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const c = await cols();
    const release = await c.releases.findOne({ id: String(body.releaseId || "") });
    if (!release) throw new HttpError(404, "Release not found");
    if (release.ownerEmail !== user.email) throw new HttpError(403, "Not your release");
    const active = Boolean(body.active);
    if (release.mode === "chain") await setActiveOnChain(release, active, cfg);
    await c.releases.updateOne({ id: release.id }, { $set: { active } });
    return { ...publicRelease(release), active };
  }

  async function purchase(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const method = String(body.method || "");
    const c = await cols();
    const release = await c.releases.findOne({ id: String(body.releaseId || ""), mode: cfg.mode, status: "live" });
    if (!release) throw new HttpError(404, "This song is not on sale.");
    if (release.ownerEmail === user.email) throw new HttpError(400, "You can't buy your own release.");

    if (method === "crypto") return confirmCryptoPurchase({ cfg, c, user, release, txHash: body.txHash });

    if (!body.acceptTerms) {
      throw new HttpError(400, "Confirm immediate access and the loss of the 14-day withdrawal right.");
    }
    if (!release.active) throw new HttpError(400, "Sales are paused for this release.");
    if (release.maxSupply && release.minted >= release.maxSupply) throw new HttpError(409, "Sold out.");
    if (cfg.mode === "chain") requirePrivyWallet(user); // the copy is minted to it

    const now = new Date().toISOString();
    const order = {
      id: crypto.randomUUID(),
      email: user.email,
      releaseId: release.id,
      tokenId: release.tokenId,
      method,
      amountPln: release.pricePln,
      artistSharePln: Math.round(release.pricePln * (10_000 - PLATFORM_FEE_BPS)) / 10_000,
      termsAcceptedAt: now,
      status: "pending",
      createdAt: now,
    };

    if (method === "demo") {
      if (!cfg.demo) throw new HttpError(400, "Demo purchases are disabled.");
      order.status = "paid";
      await c.orders.insertOne(order);
      await fulfillOrder(order.id);
      const done = await c.orders.findOne({ id: order.id });
      if (done.status !== "minted") throw new HttpError(409, done.lastError || "Could not mint the copy.");
      return { status: "minted", orderId: order.id };
    }

    if (method === "card") {
      if (!cfg.stripeEnabled) throw new HttpError(400, "Card payments are not configured.");
      await c.orders.insertOne(order);
      const baseUrl = requestBaseUrl(req, cfg);
      const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.stripeSecret}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": order.id,
        },
        body: stripeForm({
          mode: "payment",
          client_reference_id: order.id,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "pln",
                unit_amount: Math.round(release.pricePln * 100),
                product_data: { name: `${release.title} – digital copy` },
              },
            },
          ],
          metadata: { orderId: order.id },
          payment_intent_data: { metadata: { orderId: order.id } },
          success_url: `${baseUrl}/?purchase=success&order=${order.id}`,
          cancel_url: `${baseUrl}/?purchase=cancel`,
        }),
      });
      const session = await res.json().catch(() => ({}));
      if (!res.ok || !session.url) {
        await c.orders.updateOne({ id: order.id }, { $set: { status: "failed", lastError: session?.error?.message } });
        throw new HttpError(502, session?.error?.message || "Stripe error");
      }
      await c.orders.updateOne({ id: order.id }, { $set: { stripeSessionId: session.id } });
      return { status: "redirect", url: session.url, orderId: order.id };
    }

    throw new HttpError(400, "Unknown payment method");
  }

  async function confirmCryptoPurchase({ cfg, c, user, release, txHash }) {
    if (cfg.mode !== "chain") throw new HttpError(400, "Crypto payments are not configured.");
    requirePrivyWallet(user);
    if (typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new HttpError(400, "Invalid tx hash");
    const hash = txHash.toLowerCase();
    const existing = await c.orders.findOne({ txHash: hash });
    if (existing) {
      if (existing.email !== user.email) throw new HttpError(409, "Transaction already used");
      return { status: existing.status, orderId: existing.id };
    }
    const { publicClient } = chainClients(cfg);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new HttpError(400, "Transaction failed on chain");
    const logs = parseEventLogs({ abi: musicEditionsAbi, logs: receipt.logs, eventName: "Purchased" }).filter(
      (l) =>
        l.address.toLowerCase() === cfg.contractAddress.toLowerCase() &&
        l.args.id === BigInt(release.tokenId) &&
        getAddress(l.args.buyer) === user.evmWallet,
    );
    if (!logs.length) throw new HttpError(400, "No matching purchase in this transaction");
    const now = new Date().toISOString();
    const order = {
      id: crypto.randomUUID(),
      email: user.email,
      releaseId: release.id,
      tokenId: release.tokenId,
      method: "crypto",
      amountWei: release.priceWei,
      txHash: hash,
      status: "minted",
      createdAt: now,
      mintedAt: now,
    };
    await c.orders.insertOne(order);
    await syncMinted(release, cfg).catch(() => {});
    ownershipCache.clear();
    await recordMintEvent(order, release, user.evmWallet, hash);
    return { status: "minted", orderId: order.id };
  }

  async function stripeWebhook(req) {
    const cfg = readConfig();
    const raw = await readRaw(req, 2_000_000);
    if (!verifyStripeSignature(raw, req.headers["stripe-signature"], cfg.stripeWebhookSecret)) {
      throw new HttpError(400, "Bad signature");
    }
    const event = JSON.parse(raw.toString("utf8"));
    if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
      return { received: true };
    }
    const session = event.data?.object || {};
    if (session.payment_status !== "paid") return { received: true };
    const orderId = session.metadata?.orderId;
    const c = await cols();
    // Idempotent: Stripe may deliver the same event more than once.
    const moved = await c.orders.findOneAndUpdate(
      { id: orderId, status: "pending", stripeSessionId: session.id },
      { $set: { status: "paid", paidAt: new Date().toISOString() } },
    );
    if (moved) await fulfillOrder(orderId).catch(() => {});
    return { received: true };
  }

  async function streamLink(req, songId) {
    const cfg = readConfig();
    const { songs, users } = await cols();
    const song = await songs.findOne({ id: songId });
    if (!song || !song.audioFileId) throw new HttpError(404, "Song not found");
    const plain = `/api/audio/${song.audioFileId}`;
    const rel = await releasesForSong(song.id, cfg);
    if (!rel.length) return { url: plain, full: true, gated: false };
    const email = authEmailFrom(req);
    const user = email ? await users.findOne({ email }) : null;
    const full =
      Boolean(user) && (normalizeEmail(song.ownerEmail) === user.email || (await ownsAnyRelease(user, rel, cfg)));
    if (!full) return { url: plain, full: false, gated: true, previewSeconds: PREVIEW_SECONDS };
    const st = sign({ k: "stream", f: String(song.audioFileId), full: true, exp: Math.floor(Date.now() / 1000) + STREAM_TTL_SEC });
    return { url: `${plain}?st=${encodeURIComponent(st)}`, full: true, gated: true, expiresIn: STREAM_TTL_SEC };
  }

  // Releases (of `live`) the user currently holds a copy of, with the amount held.
  async function ownedReleases(user, live, cfg) {
    if (!live.length) return [];
    if (cfg.mode === "chain") {
      const wallets = walletsOf(user);
      if (!wallets.length) return [];
      const { publicClient } = chainClients(cfg);
      const ids = live.map((r) => BigInt(r.tokenId));
      const balances = await publicClient.readContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "balanceOfBatch",
        args: [wallets.flatMap((w) => ids.map(() => w)), wallets.flatMap(() => ids)],
      });
      return live.filter((_, i) => wallets.some((__, w) => balances[w * ids.length + i] > 0n)).map((r) => ({ ...publicRelease(r), amount: 1 }));
    }
    const { holdings: rows } = await cols();
    const list = await rows.find({ email: user.email, amount: { $gt: 0 } }).toArray();
    const amountByToken = new Map(list.map((r) => [r.tokenId, r.amount]));
    return live.filter((r) => amountByToken.has(r.tokenId)).map((r) => ({ ...publicRelease(r), amount: amountByToken.get(r.tokenId) }));
  }

  // Public: what a user collects (shown on their profile). Ownership is already public
  // through each release's history, so this reveals nothing new.
  async function publicCollection(url) {
    const cfg = readConfig();
    const email = normalizeEmail(url.searchParams.get("email") || "");
    if (!email) throw new HttpError(400, "Missing email");
    const c = await cols();
    const user = await c.users.findOne({ email }, { projection: { email: 1, evmWallet: 1, embeddedWallet: 1 } });
    if (!user) throw new HttpError(404, "Profile not found");
    const live = await c.releases.find({ mode: cfg.mode, status: "live" }).toArray();
    const owned = await ownedReleases(user, live, cfg);
    const items = await decorateReleases(owned);
    return { items: items.map((r) => ({ ...r, amount: owned.find((o) => o.releaseId === r.releaseId)?.amount || 1 })) };
  }

  async function holdings(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    await retryPaidOrders(user.email);
    const wallet = privyWalletOf(user);
    if (cfg.mode === "chain" && wallet) await ensureRegistered(wallet, cfg).catch(() => {});
    await expireListings(cfg, { sellerEmail: user.email }).catch(() => {});
    const c = await cols();
    const live = await c.releases.find({ mode: cfg.mode, status: "live" }).toArray();
    const owned = await ownedReleases(user, live, cfg);
    const orders = await c.orders
      .find({ email: user.email }, { projection: { _id: 0, id: 1, releaseId: 1, method: 1, status: 1, amountPln: 1, txHash: 1, createdAt: 1, lastError: 1 } })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    const titles = new Map(live.map((r) => [r.id, r.title]));
    let balanceEth = null;
    let balanceUsdc = null; // smallest unit (6 decimals)
    if (cfg.mode === "chain" && wallet) {
      const { publicClient } = chainClients(cfg);
      const [eth, usdc] = await Promise.all([
        publicClient.getBalance({ address: wallet }),
        publicClient
          .readContract({ address: USDC[cfg.chain.id], abi: erc20Abi, functionName: "balanceOf", args: [wallet] })
          .catch(() => null),
      ]);
      balanceEth = formatEther(eth);
      balanceUsdc = usdc === null ? null : String(usdc);
    }
    const myListings = await c.listings
      .find({ sellerEmail: user.email, mode: cfg.mode, status: "active" })
      .sort({ createdAt: -1 })
      .toArray();
    const listedReleaseIds = new Set(myListings.map((l) => l.releaseId));
    const listedReleases = live.filter((r) => listedReleaseIds.has(r.id) && !owned.some((o) => o.releaseId === r.id));
    const decorated = await decorateReleases([...owned, ...listedReleases.map((r) => ({ ...publicRelease(r), amount: 0 }))]);
    return {
      wallet,
      oldWallet: publicOldWallet(await readOldWallet(user, cfg).catch(() => null)),
      balanceEth,
      balanceUsdc,
      owned: decorated.filter((r) => r.amount > 0),
      collection: decorated,
      listings: await decorateListings(myListings),
      orders: orders.map((o) => ({ ...o, title: titles.get(o.releaseId) || "" })),
    };
  }

  async function studio(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const c = await cols();
    const mine = await c.releases.find({ ownerEmail: user.email, mode: cfg.mode, status: "live" }).sort({ createdAt: -1 }).toArray();
    const ids = mine.map((r) => r.id);
    const sales = ids.length
      ? await c.orders
          .aggregate([
            { $match: { releaseId: { $in: ids }, status: "minted" } },
            { $group: { _id: { r: "$releaseId", m: "$method" }, count: { $sum: 1 }, pln: { $sum: { $ifNull: ["$artistSharePln", 0] } } } },
          ])
          .toArray()
      : [];
    const byRelease = new Map();
    for (const s of sales) {
      const entry = byRelease.get(s._id.r) || { card: 0, demo: 0, crypto: 0, artistSharePln: 0 };
      entry[s._id.m] = s.count;
      entry.artistSharePln += s.pln;
      byRelease.set(s._id.r, entry);
    }
    let withdrawableEth = null;
    const wallet = privyWalletOf(user);
    if (cfg.mode === "chain" && wallet) {
      const { publicClient } = chainClients(cfg);
      const wei = await publicClient.readContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "balancesToWithdraw",
        args: [wallet],
      });
      withdrawableEth = formatEther(wei);
    }
    const royaltyRows = await c.payouts.aggregate([
      { $match: { artistEmail: user.email } },
      { $group: { _id: null, pln: { $sum: "$royaltyPln" } } },
    ]).toArray();
    return {
      wallet,
      resaleRoyaltyPln: Math.round((royaltyRows[0]?.pln || 0) * 100) / 100,
      withdrawableEth,
      releases: mine.map((r) => ({ ...publicRelease(r), sales: byRelease.get(r.id) || { card: 0, demo: 0, crypto: 0, artistSharePln: 0 } })),
    };
  }

  async function walletChallenge(req) {
    const user = await requireUser(req);
    const nonce = crypto.randomBytes(12).toString("hex");
    const message = `Link this wallet to my SC22 account ${user.email}\nNonce: ${nonce}`;
    const { users } = await cols();
    await users.updateOne(
      { email: user.email },
      { $set: { walletChallenge: { message, exp: Date.now() + 30 * 60_000 } } },
    );
    return { message, expiresInMinutes: 30 };
  }

  // Links the user's Privy wallet. The signature proves they control the address.
  async function linkWallet(req) {
    const user = await requireUser(req);
    const body = await readJson(req);
    if (body.provider !== "privy") throw new HttpError(400, "SC22 uses Privy wallets only.");
    const challenge = user.walletChallenge;
    if (!challenge || challenge.exp < Date.now()) throw new HttpError(400, "Challenge expired, try again.");
    if (!isAddress(String(body.address || ""))) throw new HttpError(400, "Invalid address");
    const address = getAddress(body.address);
    const signature = String(body.signature || "").trim();
    if (!/^0x[0-9a-fA-F]+$/.test(signature)) throw new HttpError(400, "Paste the signature (starts with 0x).");
    const ok = await verifyMessage({ address, message: challenge.message, signature }).catch(() => false);
    if (!ok) throw new HttpError(400, "Signature does not match the wallet.");
    const { users } = await cols();
    const taken = await users.findOne({
      $or: [{ evmWallet: address }, { embeddedWallet: address }],
      email: { $ne: user.email },
    });
    if (taken) throw new HttpError(409, "This wallet is linked to another account.");
    await users.updateOne(
      { email: user.email },
      { $set: { evmWallet: address, walletProvider: "privy" }, $unset: { walletChallenge: "" } },
    );
    ownershipCache.clear();
    await ensureRegistered(address, readConfig()).catch((e) => console.error("[nft] register", e?.shortMessage || e));
    return { wallet: address };
  }

  // What is still in the account's old in-app wallet (null when nothing worth moving is left).
  async function readOldWallet(user, cfg) {
    const address = user.embeddedWallet;
    if (cfg.mode !== "chain" || !address || !user.walletKeyEnc) return null;
    const { publicClient } = chainClients(cfg);
    const c = await cols();
    const rels = await c.releases.find({ mode: "chain", tokenId: { $type: "string" } }).project({ tokenId: 1 }).toArray();
    const ids = rels.map((r) => BigInt(r.tokenId));
    const read = (functionName, args) =>
      publicClient.readContract({ address: cfg.contractAddress, abi: musicEditionsAbi, functionName, args });
    const [balance, pending, gasPrice, amounts] = await Promise.all([
      publicClient.getBalance({ address }),
      read("balancesToWithdraw", [address]),
      publicClient.getGasPrice(),
      ids.length ? read("balanceOfBatch", [ids.map(() => address), ids]) : [],
    ]);
    const copies = ids.map((id, i) => ({ id, amount: amounts[i] })).filter((x) => x.amount > 0n);
    // Left-overs smaller than a few transfer fees aren't worth moving.
    const dust = OLD_WALLET_DUST_WEI + gasPrice * 100_000n;
    if (!copies.length && pending === 0n && balance <= dust) return null;
    return { address, balance, pending, copies, dust };
  }

  function publicOldWallet(old) {
    if (!old) return null;
    return {
      address: old.address,
      copies: Number(old.copies.reduce((sum, x) => sum + x.amount, 0n)),
      eth: formatEther(old.balance + old.pending),
    };
  }

  // Empties the old in-app wallet into the user's Privy wallet: unpaid sales revenue, copies,
  // then the ETH. Can be repeated – releases made before Privy keep paying the old address.
  async function moveOldWallet(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    requirePrivyWallet(user);
    const to = privyWalletOf(user);
    const old = await readOldWallet(user, cfg);
    if (!old || old.address.toLowerCase() === to.toLowerCase()) return { moved: false };
    await ensureRegistered(to, cfg);
    if (old.pending > 0n) await sendFromOldWallet(user, cfg, { functionName: "withdraw", args: [] });
    for (const { id, amount } of old.copies) {
      await sendFromOldWallet(user, cfg, { functionName: "safeTransferFrom", args: [old.address, to, id, amount, "0x"] });
    }
    ownershipCache.clear();
    const { publicClient } = chainClients(cfg);
    const balance = await publicClient.getBalance({ address: old.address });
    if (balance > old.dust) {
      const client = userWalletClient(user, cfg);
      const { maxFeePerGas, maxPriorityFeePerGas } = await publicClient.estimateFeesPerGas();
      const gas = ((await publicClient.estimateGas({ account: client.account, to, value: 1n })) * 12n) / 10n;
      // Keep enough for this transfer's own fee, including Base's small L1 data fee.
      const amount = balance - maxFeePerGas * gas - OLD_WALLET_DUST_WEI / 2n;
      if (amount <= 0n) return { moved: true, ...publicOldWallet(old) };
      const hash = await client.sendTransaction({ to, value: amount, gas, maxFeePerGas, maxPriorityFeePerGas });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (receipt.status !== "success") throw new HttpError(502, "The ETH could not be moved. Try again.");
    }
    return { moved: true, ...publicOldWallet(old) };
  }

  // ---- registration, gas, history ------------------------------------------

  const registeredCache = new Set();
  async function ensureRegistered(address, cfg) {
    if (cfg.mode !== "chain" || !address) return;
    const key = `${cfg.contractAddress}:${address.toLowerCase()}`;
    if (registeredCache.has(key)) return;
    const { walletClient, publicClient } = chainClients(cfg);
    const ok = await publicClient.readContract({
      address: cfg.contractAddress,
      abi: musicEditionsAbi,
      functionName: "registered",
      args: [address],
    });
    if (!ok) {
      const hash = await walletClient.writeContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "setRegistered",
        args: [address, true],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (receipt.status !== "success") throw new Error("Could not register the wallet on chain");
    }
    registeredCache.add(key);
  }

  // Sends a transaction from an old in-app wallet; the platform covers the gas.
  async function sendFromOldWallet(user, cfg, call) {
    const client = userWalletClient(user, cfg);
    const { walletClient, publicClient } = chainClients(cfg);
    const request = { address: cfg.contractAddress, abi: musicEditionsAbi, account: client.account, ...call };
    let gas;
    try {
      gas = await publicClient.estimateContractGas(request);
    } catch (e) {
      throw new HttpError(400, friendlyChainError(e));
    }
    const gasPrice = await publicClient.getGasPrice();
    const need = (gas * gasPrice * 15n) / 10n + (call.value || 0n);
    const have = await publicClient.getBalance({ address: client.account.address });
    if (have < need) {
      if (call.value && have < call.value) {
        throw new HttpError(
          400,
          `Not enough ETH in your wallet: you have ${formatEther(have)} ETH, this costs ${formatEther(call.value)} ETH.`,
        );
      }
      const topUp = need - have; // gas only – the price itself is always paid by the user
      if (topUp > GAS_TOPUP_MAX_WEI) throw new HttpError(503, "Network fees are unusually high, try later.");
      const h = await walletClient.sendTransaction({ to: client.account.address, value: topUp });
      await publicClient.waitForTransactionReceipt({ hash: h, timeout: 90_000 });
    }
    try {
      const hash = await client.writeContract({ ...request, gas: (gas * 12n) / 10n });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (receipt.status !== "success") throw new Error("Transaction reverted");
      return hash;
    } catch (e) {
      throw new HttpError(400, friendlyChainError(e));
    }
  }

  async function recordEvent(ev) {
    const { events } = await cols();
    const doc = { at: new Date().toISOString(), ...ev };
    const res = await events.updateOne({ key: ev.key }, { $setOnInsert: doc }, { upsert: true });
    // Only a newly recorded event notifies (webhooks and chain syncs can repeat).
    if (res.upsertedCount) await notifyFromEvent(doc).catch((e) => console.error("[nft] notification failed:", e?.message || e));
  }

  // ---------------------------------------------------------------------------
  // Notifications: copy sold (first sale or resale) and copy received by transfer.

  async function notifyFromEvent(ev) {
    const c = await cols();
    let email = null;
    let kind = null;
    let actorEmail = null;
    if (ev.type === "mint") {
      email = ev.fromEmail; // the artist
      kind = "sold";
      actorEmail = ev.toEmail;
    } else if (ev.type === "sale") {
      email = ev.fromEmail; // the reseller
      kind = "resold";
      actorEmail = ev.toEmail;
    } else if (ev.type === "transfer") {
      email = ev.toEmail; // the recipient
      kind = "received";
      actorEmail = ev.fromEmail;
    }
    if (!email || !kind || (actorEmail && normalizeEmail(actorEmail) === normalizeEmail(email))) return;
    const release = ev.releaseId ? await c.releases.findOne({ id: ev.releaseId }, { projection: { title: 1, type: 1, artworkFileId: 1 } }) : null;
    await c.notifications.updateOne(
      { eventKey: ev.key, email: normalizeEmail(email) },
      {
        $setOnInsert: {
          id: crypto.randomUUID(),
          eventKey: ev.key,
          email: normalizeEmail(email),
          kind,
          releaseId: ev.releaseId || null,
          releaseTitle: release?.title || "a release",
          releaseType: release?.type || "single",
          artworkFileId: release?.artworkFileId || null,
          actorEmail: actorEmail ? normalizeEmail(actorEmail) : null,
          actorWallet: kind === "received" ? ev.fromWallet || null : ev.toWallet || null,
          pricePln: ev.pricePln ?? null,
          priceWei: ev.priceWei || null,
          sellerWei: ev.sellerWei || null,
          at: ev.at || new Date().toISOString(),
          read: false,
        },
      },
      { upsert: true },
    );
  }

  async function listNotifications(req) {
    const user = await requireUser(req);
    const c = await cols();
    const rows = await c.notifications.find({ email: user.email }).sort({ at: -1 }).limit(50).toArray();
    const names = await userNames(rows.map((n) => n.actorEmail));
    const unread = await c.notifications.countDocuments({ email: user.email, read: false });
    return {
      unread,
      items: rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        releaseId: n.releaseId,
        releaseTitle: n.releaseTitle,
        releaseType: n.releaseType,
        artworkFileId: n.artworkFileId,
        actorEmail: n.actorEmail,
        actorName: n.actorEmail ? names.get(n.actorEmail) || n.actorEmail.split("@")[0] : n.actorWallet ? shortAddress(n.actorWallet) : null,
        pricePln: n.pricePln,
        priceEth: n.priceWei ? formatEther(BigInt(n.priceWei)) : null,
        sellerEth: n.sellerWei ? formatEther(BigInt(n.sellerWei)) : null,
        at: n.at,
        read: Boolean(n.read),
      })),
    };
  }

  async function markNotificationsRead(req) {
    const user = await requireUser(req);
    const body = await readJson(req);
    const c = await cols();
    const filter = { email: user.email, read: false };
    if (Array.isArray(body.ids) && body.ids.length) filter.id = { $in: body.ids.map(String).slice(0, 100) };
    const r = await c.notifications.updateMany(filter, { $set: { read: true, readAt: new Date().toISOString() } });
    return { ok: true, updated: r.modifiedCount };
  }

  async function recordMintEvent(order, release, wallet, txHash) {
    await recordEvent({
      key: `order:${order.id}`,
      type: "mint",
      releaseId: release.id,
      tokenId: release.tokenId,
      fromEmail: release.ownerEmail,
      toEmail: order.email,
      toWallet: wallet,
      pricePln: order.method === "crypto" || order.method === "wallet" ? null : order.amountPln,
      priceWei: order.amountWei || (order.method === "wallet" ? release.priceWei : null),
      method: order.method,
      txHash,
    });
  }

  async function emailForWallet(address) {
    if (!address) return null;
    const { users } = await cols();
    const u = await users.findOne({ $or: [{ evmWallet: getAddress(address) }, { embeddedWallet: getAddress(address) }] }, { projection: { email: 1 } });
    return u?.email || null;
  }

  // Reads every event of our contract in a transaction and mirrors it into the
  // database (listings, history). Safe to call more than once for the same tx.
  async function recordTx(hash, extras = {}) {
    const cfg = readConfig();
    const c = await cols();
    const { publicClient } = chainClients(cfg);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new HttpError(400, "Transaction failed on chain");
    const logs = parseEventLogs({ abi: musicEditionsAbi, logs: receipt.logs }).filter(
      (l) => l.address.toLowerCase() === cfg.contractAddress.toLowerCase(),
    );
    const contract = cfg.contractAddress.toLowerCase();
    const result = { listings: [], sold: [], transfers: 0 };
    for (const l of logs) {
      const key = `${hash.toLowerCase()}:${l.logIndex}`;
      if (l.eventName === "Listed") {
        const tokenId = l.args.id.toString();
        const release = await c.releases.findOne({ tokenId, mode: "chain" });
        const sellerWallet = getAddress(l.args.seller);
        const sellerEmail = await emailForWallet(sellerWallet);
        const id = `chain-${l.args.listingId}`;
        const pricePln =
          extras.pricePln && extras.sellerEmail && extras.sellerEmail === sellerEmail ? extras.pricePln : null;
        await c.listings.updateOne(
          { id },
          {
            $setOnInsert: {
              id,
              mode: "chain",
              chainListingId: l.args.listingId.toString(),
              releaseId: release?.id || null,
              tokenId,
              sellerEmail,
              sellerWallet,
              priceWei: l.args.price.toString(),
              pricePln,
              expiresAt: l.args.expiresAt ? new Date(Number(l.args.expiresAt) * 1000).toISOString() : null,
              status: "active",
              listTx: hash,
              createdAt: new Date().toISOString(),
            },
          },
          { upsert: true },
        );
        await recordEvent({
          key,
          type: "listed",
          releaseId: release?.id || null,
          tokenId,
          fromEmail: sellerEmail,
          fromWallet: sellerWallet,
          priceWei: l.args.price.toString(),
          pricePln,
          txHash: hash,
        });
        result.listings.push(id);
      } else if (l.eventName === "ListingCancelled") {
        const id = `chain-${l.args.listingId}`;
        const listing = await c.listings.findOneAndUpdate(
          { id, status: "active" },
          { $set: { status: "cancelled", closedAt: new Date().toISOString() } },
          { returnDocument: "after" },
        );
        const row = listing || (await c.listings.findOne({ id }));
        await recordEvent({
          key,
          type: "cancelled",
          releaseId: row?.releaseId || null,
          tokenId: row?.tokenId || null,
          fromEmail: row?.sellerEmail || null,
          txHash: hash,
        });
      } else if (l.eventName === "ListingSold") {
        const id = `chain-${l.args.listingId}`;
        const buyerWallet = getAddress(l.args.buyer);
        const buyerEmail = await emailForWallet(buyerWallet);
        await c.listings.updateOne(
          { id },
          { $set: { status: "sold", buyerEmail, buyerWallet, soldTx: hash, closedAt: new Date().toISOString() } },
        );
        const row = await c.listings.findOne({ id });
        await recordEvent({
          key,
          type: "sale",
          releaseId: row?.releaseId || null,
          tokenId: row?.tokenId || null,
          fromEmail: row?.sellerEmail || null,
          fromWallet: row?.sellerWallet || null,
          toEmail: buyerEmail,
          toWallet: buyerWallet,
          priceWei: l.args.price > 0n ? l.args.price.toString() : null,
          pricePln: l.args.price > 0n ? null : extras.pricePln || row?.pricePln || null,
          method: l.args.price > 0n ? "crypto" : extras.method || "card",
          sellerWei: l.args.sellerAmount.toString(),
          royaltyWei: l.args.royaltyAmount.toString(),
          feeWei: l.args.feeAmount.toString(),
          txHash: hash,
        });
        result.sold.push(id);
      } else if (l.eventName === "TransferSingle") {
        const from = l.args.from.toLowerCase();
        const to = l.args.to.toLowerCase();
        const zero = "0x0000000000000000000000000000000000000000";
        if (from === zero || to === zero || from === contract || to === contract) continue;
        const tokenId = l.args.id.toString();
        const release = await c.releases.findOne({ tokenId, mode: "chain" });
        await recordEvent({
          key,
          type: "transfer",
          releaseId: release?.id || null,
          tokenId,
          fromEmail: await emailForWallet(l.args.from),
          fromWallet: getAddress(l.args.from),
          toEmail: await emailForWallet(l.args.to),
          toWallet: getAddress(l.args.to),
          txHash: hash,
        });
        result.transfers += 1;
      }
    }
    ownershipCache.clear();
    return result;
  }

  // ---- presentation helpers -------------------------------------------------

  async function userNames(emails) {
    const list = [...new Set(emails.filter(Boolean))];
    if (!list.length) return new Map();
    const { users } = await cols();
    const rows = await users.find({ email: { $in: list } }, { projection: { email: 1, name: 1 } }).toArray();
    return new Map(rows.map((u) => [u.email, u.name || u.email.split("@")[0]]));
  }

  async function decorateReleases(list) {
    if (!list.length) return [];
    const c = await cols();
    const songIds = [...new Set(list.flatMap((r) => r.songIds || []))];
    const songRows = await c.songs
      .find({ id: { $in: songIds } }, { projection: { _id: 0, id: 1, title: 1, artworkFileId: 1, durationSec: 1, ownerEmail: 1, ownerName: 1, audioFileId: 1 } })
      .toArray();
    const songsById = new Map(songRows.map((x) => [x.id, x]));
    const raw = await c.releases.find({ id: { $in: list.map((r) => r.releaseId) } }, { projection: { id: 1, ownerEmail: 1 } }).toArray();
    const ownerById = new Map(raw.map((r) => [r.id, r.ownerEmail]));
    const names = await userNames(raw.map((r) => r.ownerEmail));
    return list.map((r) => {
      const tracks = (r.songIds || []).map((id) => songsById.get(id)).filter(Boolean);
      const ownerEmail = ownerById.get(r.releaseId);
      return {
        ...r,
        artistEmail: ownerEmail || null,
        artistName: names.get(ownerEmail) || tracks[0]?.ownerName || "artist",
        artworkFileId: r.artworkFileId || tracks.find((t) => t.artworkFileId)?.artworkFileId || null,
        tracks: tracks.map((t) => ({
          id: t.id,
          title: t.title,
          artworkFileId: t.artworkFileId || null,
          durationSec: t.durationSec || null,
          audioFileId: t.audioFileId || null,
          ownerEmail: t.ownerEmail,
          ownerName: t.ownerName || null,
        })),
        available: r.maxSupply ? Math.max(0, r.maxSupply - (r.minted || 0)) : null,
      };
    });
  }

  async function decorateListings(rows) {
    if (!rows.length) return [];
    const c = await cols();
    const rels = await c.releases.find({ id: { $in: [...new Set(rows.map((l) => l.releaseId))] } }).toArray();
    const decorated = new Map((await decorateReleases(rels.map(publicRelease))).map((r) => [r.releaseId, r]));
    const names = await userNames(rows.map((l) => l.sellerEmail));
    return rows.map((l) => ({
      listingId: l.id,
      releaseId: l.releaseId,
      tokenId: l.tokenId,
      sellerName: names.get(l.sellerEmail) || (l.sellerWallet ? shortAddress(l.sellerWallet) : "collector"),
      sellerEmail: l.sellerEmail,
      pricePln: l.pricePln ?? null,
      priceEth: l.priceWei && l.priceWei !== "0" ? formatEther(BigInt(l.priceWei)) : null,
      expiresAt: l.expiresAt,
      status: l.status,
      createdAt: l.createdAt,
      release: decorated.get(l.releaseId) || null,
    }));
  }

  async function historyFor(releaseId) {
    const { events } = await cols();
    const rows = await events.find({ releaseId }).sort({ at: -1 }).limit(200).toArray();
    const names = await userNames(rows.flatMap((e) => [e.fromEmail, e.toEmail]));
    const label = (email, wallet) => (email ? `@${names.get(email) || email.split("@")[0]}` : wallet ? shortAddress(wallet) : null);
    return rows.map((e) => ({
      type: e.type,
      at: e.at,
      from: label(e.fromEmail, e.fromWallet),
      to: label(e.toEmail, e.toWallet),
      fromEmail: e.fromEmail || null,
      toEmail: e.toEmail || null,
      pricePln: e.pricePln ?? null,
      priceEth: e.priceWei ? formatEther(BigInt(e.priceWei)) : null,
      method: e.method || null,
      txHash: e.txHash || null,
    }));
  }

  // Ledger: expired offers give the copy back. Chain: the platform cancels them on-chain.
  async function expireListings(cfg, filter = {}) {
    const c = await cols();
    const now = new Date().toISOString();
    const expired = await c.listings
      .find({ ...filter, mode: cfg.mode, status: "active", expiresAt: { $ne: null, $lte: now } })
      .limit(20)
      .toArray();
    for (const l of expired) {
      if (cfg.mode === "chain") {
        const { walletClient } = chainClients(cfg);
        const hash = await walletClient.writeContract({
          address: cfg.contractAddress,
          abi: musicEditionsAbi,
          functionName: "cancelListing",
          args: [BigInt(l.chainListingId)],
        });
        await recordTx(hash);
        await c.listings.updateOne({ id: l.id }, { $set: { status: "expired" } });
      } else {
        const moved = await c.listings.findOneAndUpdate(
          { id: l.id, status: "active" },
          { $set: { status: "expired", closedAt: now } },
        );
        if (moved) {
          await c.holdings.updateOne({ email: l.sellerEmail, tokenId: l.tokenId }, { $inc: { amount: 1 } }, { upsert: true });
          await recordEvent({ key: `expired:${l.id}`, type: "expired", releaseId: l.releaseId, tokenId: l.tokenId, fromEmail: l.sellerEmail });
        }
      }
    }
    ownershipCache.clear();
  }

  // ---- marketplace routes -----------------------------------------------------

  async function market() {
    const cfg = readConfig();
    await expireListings(cfg).catch(() => {});
    const c = await cols();
    const rels = await c.releases.find({ mode: cfg.mode, status: "live", active: true }).sort({ createdAt: -1 }).limit(200).toArray();
    const now = new Date().toISOString();
    const rows = await c.listings
      .find({ mode: cfg.mode, status: "active", $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    return {
      releases: await decorateReleases(rels.map(publicRelease)),
      listings: await decorateListings(rows),
      resaleFeeBps: RESALE_FEE_BPS,
      platformFeeBps: PLATFORM_FEE_BPS,
    };
  }

  async function releaseDetail(id) {
    const cfg = readConfig();
    const c = await cols();
    const r = await c.releases.findOne({ id, status: "live" });
    if (!r) throw new HttpError(404, "Release not found");
    const now = new Date().toISOString();
    const rows = await c.listings
      .find({ releaseId: id, mode: cfg.mode, status: "active", $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] })
      .sort({ createdAt: -1 })
      .toArray();
    const [release] = await decorateReleases([publicRelease(r)]);
    return { release, listings: await decorateListings(rows), history: await historyFor(id) };
  }

  // Transfers go to a wallet address of an SC22 account.
  async function resolveWalletRecipient(query, sender) {
    const q = String(query || "").trim();
    if (!q) throw new HttpError(400, "Enter the recipient's wallet address (0x…).");
    if (!isAddress(q, { strict: false })) {
      throw new HttpError(400, "That isn't a wallet address. It starts with 0x and has 42 characters.");
    }
    const address = getAddress(q);
    const own = [sender?.evmWallet, sender?.embeddedWallet].filter(Boolean).map((a) => a.toLowerCase());
    if (own.includes(address.toLowerCase())) throw new HttpError(400, "That's your own wallet.");
    const { users } = await cols();
    // The address an account receives on: the one its wallet menu shows.
    const rows = await users.find({ evmWallet: address }).toArray();
    if (!rows.length) {
      throw new HttpError(404, "This wallet doesn't belong to an SC22 account. Copies can only be sent to platform users.");
    }
    const r = rows[0];
    if (r.email === sender?.email) throw new HttpError(400, "That's your own wallet.");
    return r;
  }

  async function recipientInfo(req, url) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const r = await resolveWalletRecipient(url.searchParams.get("q"), user);
    const wallet = cfg.mode === "chain" ? privyWalletOf(r) : r.evmWallet || null;
    if (cfg.mode === "chain" && wallet) await ensureRegistered(wallet, cfg);
    return { name: r.name || r.email.split("@")[0], wallet, ready: Boolean(wallet) };
  }

  async function ledgerTake(c, email, tokenId) {
    const res = await c.holdings.findOneAndUpdate(
      { email, tokenId, amount: { $gte: 1 } },
      { $inc: { amount: -1 } },
      { returnDocument: "after" },
    );
    if (!res) throw new HttpError(400, "You don't own a copy of this release.");
  }

  async function ledgerGive(c, email, tokenId) {
    await c.holdings.updateOne(
      { email, tokenId },
      { $inc: { amount: 1 }, $setOnInsert: { email, tokenId, createdAt: new Date().toISOString() } },
      { upsert: true },
    );
  }

  async function transfer(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const c = await cols();
    const release = await c.releases.findOne({ id: String(body.releaseId || ""), mode: cfg.mode, status: "live" });
    if (!release) throw new HttpError(404, "Release not found");
    const recipient = await resolveWalletRecipient(body.to, user);
    if (cfg.mode === "chain") {
      throw new HttpError(400, SIGN_IN_PRIVY);
    }
    await ledgerTake(c, user.email, release.tokenId);
    await ledgerGive(c, recipient.email, release.tokenId);
    await recordEvent({
      key: `transfer:${crypto.randomUUID()}`,
      type: "transfer",
      releaseId: release.id,
      tokenId: release.tokenId,
      fromEmail: user.email,
      toEmail: recipient.email,
    });
    ownershipCache.clear();
    return { ok: true, to: recipient.name };
  }

  function parseListingInput(body, cfg) {
    const pricePln = Math.round(Number(body.pricePln) * 100) / 100;
    if (!Number.isFinite(pricePln) || pricePln < 2 || pricePln > 100_000) {
      throw new HttpError(400, "Price must be between 2 and 100 000 zł.");
    }
    const days = Number.parseInt(body.days ?? 7, 10);
    if (!Number.isInteger(days) || days < 1 || days > MAX_LISTING_DAYS) {
      throw new HttpError(400, `The offer can run for 1 to ${MAX_LISTING_DAYS} days.`);
    }
    let priceWei = 0n;
    if (cfg.mode === "chain" && body.priceEth !== undefined && String(body.priceEth).trim() !== "") {
      try {
        priceWei = parseEther(String(body.priceEth).trim());
      } catch {
        throw new HttpError(400, "Invalid ETH price.");
      }
    }
    const expiresAt = new Date(Date.now() + days * 86_400_000);
    return { pricePln, priceWei, expiresAt };
  }

  async function createListing(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const c = await cols();
    const release = await c.releases.findOne({ id: String(body.releaseId || ""), mode: cfg.mode, status: "live" });
    if (!release) throw new HttpError(404, "Release not found");
    const { pricePln, priceWei, expiresAt } = parseListingInput(body, cfg);
    if (cfg.mode === "chain") {
      throw new HttpError(400, SIGN_IN_PRIVY);
    }
    await ledgerTake(c, user.email, release.tokenId);
    const id = crypto.randomUUID();
    await c.listings.insertOne({
      id,
      mode: "ledger",
      releaseId: release.id,
      tokenId: release.tokenId,
      sellerEmail: user.email,
      pricePln,
      priceWei: null,
      expiresAt: expiresAt.toISOString(),
      status: "active",
      createdAt: new Date().toISOString(),
    });
    await recordEvent({ key: `listed:${id}`, type: "listed", releaseId: release.id, tokenId: release.tokenId, fromEmail: user.email, pricePln });
    ownershipCache.clear();
    return { ok: true, listingId: id };
  }

  async function cancelListing(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const c = await cols();
    const listing = await c.listings.findOne({ id: String(body.listingId || ""), status: "active" });
    if (!listing) throw new HttpError(404, "Offer not found");
    if (listing.sellerEmail !== user.email) throw new HttpError(403, "Not your offer");
    if (listing.mode === "chain") {
      // The platform may return escrowed copies, so the seller pays no gas.
      const { walletClient } = chainClients(cfg);
      const hash = await walletClient.writeContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "cancelListing",
        args: [BigInt(listing.chainListingId)],
      });
      await recordTx(hash);
      return { ok: true, txHash: hash };
    }
    const moved = await c.listings.findOneAndUpdate(
      { id: listing.id, status: "active" },
      { $set: { status: "cancelled", closedAt: new Date().toISOString() } },
    );
    if (!moved) throw new HttpError(409, "The offer was just sold.");
    await ledgerGive(c, user.email, listing.tokenId);
    await recordEvent({ key: `cancelled:${listing.id}`, type: "cancelled", releaseId: listing.releaseId, tokenId: listing.tokenId, fromEmail: user.email });
    ownershipCache.clear();
    return { ok: true };
  }

  function resaleSplit(release, pricePln) {
    const royaltyPln = Math.round(pricePln * (release?.royaltyBps || 0)) / 10_000;
    const feePln = Math.round(pricePln * RESALE_FEE_BPS) / 10_000;
    return { royaltyPln, feePln, sellerPln: Math.round((pricePln - royaltyPln - feePln) * 100) / 100 };
  }

  async function buyListing(req) {
    const cfg = readConfig();
    const user = await requireUser(req);
    const body = await readJson(req);
    const method = String(body.method || "");
    const c = await cols();
    const listing = await c.listings.findOne({ id: String(body.listingId || ""), mode: cfg.mode, status: "active" });
    if (!listing) throw new HttpError(404, "This offer is no longer available.");
    if (listing.expiresAt && listing.expiresAt <= new Date().toISOString()) throw new HttpError(410, "This offer has expired.");
    if (listing.sellerEmail === user.email) throw new HttpError(400, "You can't buy your own offer.");
    const release = await c.releases.findOne({ id: listing.releaseId });

    if (method === "crypto") {
      if (cfg.mode !== "chain") throw new HttpError(400, "Crypto payments are not configured.");
      const txHash = String(body.txHash || "");
      if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new HttpError(400, "Invalid tx hash");
      const out = await recordTx(txHash);
      const sold = await c.listings.findOne({ id: listing.id });
      if (!out.sold.includes(listing.id) || sold?.buyerEmail !== user.email) {
        throw new HttpError(400, "No matching purchase in this transaction");
      }
      return { status: "minted" };
    }
    if (body.acceptTerms !== true) {
      throw new HttpError(400, "Confirm immediate access and the loss of the 14-day withdrawal right.");
    }
    if (listing.pricePln == null) throw new HttpError(400, "This offer can only be paid in ETH.");
    if (cfg.mode === "chain") requirePrivyWallet(user); // the copy is sent to it
    const now = new Date().toISOString();
    const order = {
      id: crypto.randomUUID(),
      kind: "resale",
      email: user.email,
      listingId: listing.id,
      releaseId: listing.releaseId,
      tokenId: listing.tokenId,
      method,
      amountPln: listing.pricePln,
      ...resaleSplit(release, listing.pricePln),
      termsAcceptedAt: now,
      status: "pending",
      createdAt: now,
    };
    if (method === "demo") {
      if (!cfg.demo) throw new HttpError(400, "Demo purchases are disabled.");
      order.status = "paid";
      await c.orders.insertOne(order);
      await fulfillOrder(order.id);
      const done = await c.orders.findOne({ id: order.id });
      if (done.status !== "minted") throw new HttpError(409, done.lastError || "Could not complete the purchase.");
      return { status: "minted", orderId: order.id };
    }
    if (method === "card") {
      if (!cfg.stripeEnabled) throw new HttpError(400, "Card payments are not configured.");
      await c.orders.insertOne(order);
      const baseUrl = requestBaseUrl(req, cfg);
      const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.stripeSecret}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": order.id,
        },
        body: stripeForm({
          mode: "payment",
          client_reference_id: order.id,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "pln",
                unit_amount: Math.round(listing.pricePln * 100),
                product_data: { name: `${release?.title || "Release"} – collector copy` },
              },
            },
          ],
          metadata: { orderId: order.id },
          payment_intent_data: { metadata: { orderId: order.id } },
          success_url: `${baseUrl}/?purchase=success&order=${order.id}`,
          cancel_url: `${baseUrl}/?purchase=cancel`,
        }),
      });
      const session = await res.json().catch(() => ({}));
      if (!res.ok || !session.url) {
        await c.orders.updateOne({ id: order.id }, { $set: { status: "failed", lastError: session?.error?.message } });
        throw new HttpError(502, session?.error?.message || "Stripe error");
      }
      await c.orders.updateOne({ id: order.id }, { $set: { stripeSessionId: session.id } });
      return { status: "redirect", url: session.url, orderId: order.id };
    }
    throw new HttpError(400, "Unknown payment method");
  }

  // Card/demo resale: deliver the escrowed copy and record what the platform owes.
  async function fulfillResale(order) {
    const cfg = readConfig();
    const c = await cols();
    try {
      const listing = await c.listings.findOne({ id: order.listingId });
      const expired = listing?.expiresAt && listing.expiresAt <= new Date().toISOString();
      if (!listing || listing.status !== "active" || expired) {
        await c.orders.updateOne(
          { id: order.id },
          { $set: { status: "failed", lastError: "The offer was sold or withdrawn – refund required" } },
        );
        return null;
      }
      const buyer = await c.users.findOne({ email: order.email });
      if (listing.mode === "chain") {
        if (!buyer?.evmWallet) throw new Error("Buyer has no linked wallet");
        await ensureRegistered(buyer.evmWallet, cfg);
        const { walletClient } = chainClients(cfg);
        const hash = await walletClient.writeContract({
          address: cfg.contractAddress,
          abi: musicEditionsAbi,
          functionName: "settleListing",
          args: [BigInt(listing.chainListingId), buyer.evmWallet],
        });
        await c.orders.updateOne({ id: order.id }, { $set: { txHash: hash } });
        await recordTx(hash, { pricePln: order.amountPln, method: order.method });
      } else {
        const sold = await c.listings.findOneAndUpdate(
          { id: listing.id, status: "active" },
          { $set: { status: "sold", buyerEmail: order.email, closedAt: new Date().toISOString() } },
        );
        if (!sold) {
          await c.orders.updateOne({ id: order.id }, { $set: { status: "failed", lastError: "Already sold – refund required" } });
          return null;
        }
        await ledgerGive(c, order.email, listing.tokenId);
        await recordEvent({
          key: `order:${order.id}`,
          type: "sale",
          releaseId: listing.releaseId,
          tokenId: listing.tokenId,
          fromEmail: listing.sellerEmail,
          toEmail: order.email,
          pricePln: order.amountPln,
          method: order.method,
        });
      }
      const release = await c.releases.findOne({ id: listing.releaseId });
      await c.payouts.updateOne(
        { orderId: order.id },
        {
          $setOnInsert: {
            orderId: order.id,
            listingId: listing.id,
            sellerEmail: listing.sellerEmail,
            artistEmail: release?.ownerEmail || null,
            sellerPln: order.sellerPln,
            royaltyPln: order.royaltyPln,
            feePln: order.feePln,
            status: order.method === "demo" ? "demo" : "owed",
            createdAt: new Date().toISOString(),
          },
        },
        { upsert: true },
      );
      ownershipCache.clear();
      await c.orders.updateOne(
        { id: order.id },
        { $set: { status: "minted", mintedAt: new Date().toISOString() }, $unset: { lastError: "" } },
      );
      return order.id;
    } catch (e) {
      await c.orders.updateOne({ id: order.id }, { $set: { status: "paid", lastError: String(e?.message || e).slice(0, 300) } });
      throw e;
    }
  }

  // Wallets the user signs with themselves (MetaMask, hardware) report their tx here.
  async function syncTx(req) {
    const cfg = readConfig();
    if (cfg.mode !== "chain") throw new HttpError(400, "Not on chain");
    const user = await requireUser(req);
    const body = await readJson(req);
    const txHash = String(body.txHash || "");
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new HttpError(400, "Invalid tx hash");
    let pricePln = null;
    if (body.pricePln !== undefined && body.pricePln !== null && body.pricePln !== "") {
      pricePln = parseListingInput({ pricePln: body.pricePln, days: 1 }, cfg).pricePln;
    }
    return recordTx(txHash, { pricePln, sellerEmail: user.email });
  }

  async function metadata(req, rawId) {
    const cfg = readConfig();
    let tokenId;
    try {
      tokenId = /^[0-9a-fA-F]{64}$/.test(rawId) ? BigInt(`0x${rawId}`).toString() : BigInt(rawId).toString();
    } catch {
      throw new HttpError(404, "Unknown token");
    }
    const c = await cols();
    const release = await c.releases.findOne({ tokenId, mode: cfg.mode, status: "live" });
    if (!release) throw new HttpError(404, "Unknown token");
    const song = await c.songs.findOne({ id: release.songIds[0] });
    const owner = await c.users.findOne({ email: release.ownerEmail }, { projection: { name: 1 } });
    const baseUrl = requestBaseUrl(req, cfg);
    return {
      name: `${release.title} – ${owner?.name || "SC22 artist"}`,
      description: "Digital copy with full streaming access on SC22. Personal listening only; resale allowed, public performance not.",
      image: song?.artworkFileId ? `${baseUrl}/api/artwork/${song.artworkFileId}` : undefined,
      animation_url: song?.audioFileId ? `${baseUrl}/api/audio/${song.audioFileId}` : undefined,
      external_url: baseUrl,
      attributes: [
        { trait_type: "Type", value: release.type === "album" ? "Album" : "Single" },
        { trait_type: "Tracks", value: release.songIds.length },
        { trait_type: "Edition size", value: release.maxSupply || "Open" },
      ],
    };
  }

  // Returns true when the request was handled.
  async function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith("/api/nft/") && p !== "/api/webhooks/stripe") return false;
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return true;
    }
    try {
      let out;
      const m = req.method;
      if (m === "GET" && p === "/api/nft/config") out = await getConfig();
      else if (m === "POST" && p === "/api/nft/releases") out = await createRelease(req);
      else if (m === "POST" && p === "/api/nft/releases/active") out = await setReleaseActive(req);
      else if (m === "GET" && p === "/api/nft/market") out = await market();
      else if (m === "GET" && p.startsWith("/api/nft/releases/")) out = await releaseDetail(decodeURIComponent(p.split("/").pop()));
      else if (m === "GET" && p === "/api/nft/recipient") out = await recipientInfo(req, url);
      else if (m === "POST" && p === "/api/nft/transfer") out = await transfer(req);
      else if (m === "POST" && p === "/api/nft/listings") out = await createListing(req);
      else if (m === "POST" && p === "/api/nft/listings/cancel") out = await cancelListing(req);
      else if (m === "POST" && p === "/api/nft/listings/buy") out = await buyListing(req);
      else if (m === "POST" && p === "/api/nft/sync") out = await syncTx(req);
      else if (m === "POST" && p === "/api/nft/purchase") out = await purchase(req);
      else if (m === "GET" && p === "/api/nft/holdings") out = await holdings(req);
      else if (m === "GET" && p === "/api/nft/notifications") out = await listNotifications(req);
      else if (m === "GET" && p === "/api/nft/collection") out = await publicCollection(url);
      else if (m === "GET" && p.startsWith("/api/nft/song-release/")) {
        // Which release a song belongs to (its single, else its album) – for "song details".
        const rel = await releasesForSong(decodeURIComponent(p.split("/").pop()), readConfig());
        const pick = rel.find((r) => r.type !== "album") || rel[0] || null;
        out = { releaseId: pick?.id || null };
      }
      else if (m === "POST" && p === "/api/nft/notifications/read") out = await markNotificationsRead(req);
      else if (m === "GET" && p === "/api/nft/studio") out = await studio(req);
      else if (m === "POST" && p === "/api/nft/wallet/challenge") out = await walletChallenge(req);
      else if (m === "POST" && p === "/api/nft/wallet") out = await linkWallet(req);
      else if (m === "POST" && p === "/api/nft/wallet/move") out = await moveOldWallet(req);
      else if (m === "GET" && p.startsWith("/api/nft/stream/")) out = await streamLink(req, decodeURIComponent(p.split("/").pop()));
      else if (m === "GET" && p.startsWith("/api/nft/metadata/")) out = await metadata(req, decodeURIComponent(p.split("/").pop()));
      else if (m === "POST" && p === "/api/webhooks/stripe") out = await stripeWebhook(req);
      else throw new HttpError(404, "Not Found");
      sendJson(res, 200, out);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("[nft]", e);
      sendJson(res, status, { error: e?.message || "Server error" });
    }
    return true;
  }

  // Every uploaded song is published as an NFT release (single).
  async function publishSongRelease(req, { email, songId, pricePln, maxSupply, royaltyBps, priceEth }) {
    const c = await cols();
    const user = await c.users.findOne({ email: normalizeEmail(email) });
    if (!user) throw new HttpError(404, "Account not found");
    return publishRelease(
      { ...user, email: normalizeEmail(user.email) },
      { songId, pricePln, maxSupply, royaltyBps, priceEth, acceptTerms: true },
      requestBaseUrl(req, readConfig()),
    );
  }

  // ---------------------------------------------------------------------------
  // Going live: move every test-mode (ledger) release onto the chain. Each release is
  // re-created with createRelease (same price, edition size, royalty), every copy is
  // minted to its owner's wallet, copies in open resale offers go back to the seller,
  // and the release's history and notifications follow it. Safe to re-run: progress is
  // stored on the ledger release, so a crash never mints a copy twice.
  async function migrateLedgerToChain({ plnPerEth, baseUrl, apply = false, log = console.log }) {
    const cfg = readConfig();
    if (cfg.mode !== "chain") throw new Error("Chain mode is not configured (NFT_RPC_URL, NFT_CONTRACT_ADDRESS, NFT_BACKEND_PRIVATE_KEY).");
    const c = await cols();
    const ledger = await c.releases.find({ mode: "ledger", status: { $in: ["live", "migrating"] } }).sort({ createdAt: 1 }).toArray();
    const summary = { releases: 0, copies: 0, holders: 0, transactions: 0 };
    // Artists are paid to, and copies minted to, Privy wallets – so everyone involved needs one first.
    const involved = new Set();
    for (const old of ledger) {
      involved.add(normalizeEmail(old.ownerEmail));
      for (const h of await c.holdings.find({ tokenId: old.tokenId, amount: { $gt: 0 } }).toArray()) involved.add(h.email);
      for (const l of await c.listings.find({ releaseId: old.id, mode: "ledger", status: "active" }).toArray()) involved.add(l.sellerEmail);
    }
    const missing = [];
    for (const email of involved) if (!privyWalletOf(await findUser(email))) missing.push(email);
    if (missing.length) {
      const text = `These accounts must set up their Privy wallet in the app first: ${missing.join(", ")}`;
      if (apply) throw new Error(text);
      log(text);
    }
    for (const old of ledger) {
      const holdingRows = await c.holdings.find({ tokenId: old.tokenId, amount: { $gt: 0 } }).toArray();
      const escrow = await c.listings.find({ releaseId: old.id, mode: "ledger", status: "active" }).toArray();
      const owed = new Map();
      for (const h of holdingRows) owed.set(h.email, (owed.get(h.email) || 0) + h.amount);
      for (const l of escrow) owed.set(l.sellerEmail, (owed.get(l.sellerEmail) || 0) + 1);
      const already = new Set(old.migration?.mintedTo || []);
      let priceWei = old.priceWei ? BigInt(old.priceWei) : null;
      if (!priceWei) {
        if (!(plnPerEth > 0)) throw new Error("Pass the exchange rate (zł per 1 ETH) to price releases in ETH.");
        priceWei = parseEther((old.pricePln / plnPerEth).toFixed(8));
      }
      const copies = [...owed.values()].reduce((a, b) => a + b, 0);
      summary.releases += 1;
      summary.copies += copies;
      summary.holders += owed.size;
      summary.transactions += (old.migration?.chainReleaseId ? 0 : 1) + [...owed.keys()].filter((e) => !already.has(e)).length;
      log(
        `“${old.title}” (${old.type || "single"}, ${old.pricePln} zł → ${formatEther(priceWei)} ETH, ${old.minted}/${old.maxSupply || "∞"} sold) – ` +
          `${copies} cop${copies === 1 ? "y" : "ies"} to ${owed.size} owner(s)` +
          (escrow.length ? `, ${escrow.length} resale offer(s) returned to sellers` : ""),
      );
      if (!apply) continue;

      await c.releases.updateOne({ id: old.id }, { $set: { status: "migrating" } });
      let chainId = old.migration?.chainReleaseId;
      if (!chainId) {
        const owner = await findUser(old.ownerEmail);
        if (!privyWalletOf(owner)) throw new Error(`No wallet for ${old.ownerEmail}`);
        const created = await publishRelease(
          { ...owner, email: normalizeEmail(owner.email) },
          {
            type: old.type,
            songIds: old.songIds,
            title: old.title,
            description: old.description,
            pricePln: old.pricePln,
            priceEth: formatEther(priceWei),
            maxSupply: old.maxSupply,
            royaltyBps: old.royaltyBps,
            acceptTerms: true,
          },
          baseUrl,
        );
        chainId = created.releaseId;
        await c.releases.updateOne({ id: old.id }, { $set: { "migration.chainReleaseId": chainId } });
        if (old.active === false) await c.releases.updateOne({ id: chainId }, { $set: { active: false } });
      }
      const fresh = await c.releases.findOne({ id: chainId });
      const { walletClient, publicClient } = chainClients(cfg);
      for (const [email, amount] of owed) {
        if (already.has(email)) continue;
        const holder = await findUser(email);
        if (!privyWalletOf(holder)) throw new Error(`No wallet for ${email}`);
        await ensureRegistered(holder.evmWallet, cfg);
        const hash = await walletClient.writeContract({
          address: cfg.contractAddress,
          abi: musicEditionsAbi,
          functionName: "mintTo",
          args: [holder.evmWallet, BigInt(fresh.tokenId), BigInt(amount)],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status !== "success") throw new Error(`mintTo for ${email} reverted`);
        await c.releases.updateOne({ id: old.id }, { $addToSet: { "migration.mintedTo": email } });
        log(`    minted ${amount} to @${holder.name || email} (${holder.evmWallet}) – ${hash}`);
      }
      await syncMinted(fresh, cfg);
      const now = new Date().toISOString();
      await c.listings.updateMany(
        { releaseId: old.id, mode: "ledger", status: "active" },
        { $set: { status: "cancelled", closedAt: now, closedReason: "moved on chain" } },
      );
      // History continues on the chain release (its own "published" entry would be a duplicate).
      await c.events.deleteOne({ key: `release:${chainId}` });
      await c.events.updateMany({ releaseId: old.id }, { $set: { releaseId: chainId, tokenId: fresh.tokenId } });
      await c.notifications.updateMany({ releaseId: old.id }, { $set: { releaseId: chainId } });
      await c.releases.updateOne({ id: old.id }, { $set: { status: "migrated", active: false, "migration.completedAt": now } });
      ownershipCache.clear();
    }
    return summary;
  }

  // ---- deleting an account ----------------------------------------------------

  // Orders that may still turn into a sold copy (a card checkout stays payable for 24 h).
  function openOrdersFilter() {
    const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
    return { $or: [{ status: { $in: ["paid", "minting"] } }, { status: "pending", createdAt: { $gt: dayAgo } }] };
  }

  // A release somebody bought (or is paying for right now) must survive its artist's account.
  async function releaseMustStay(release) {
    if (release.minted > 0) return true;
    const { orders } = await cols();
    return Boolean(
      await orders.findOne({ releaseId: release.id, $or: [{ status: "minted" }, ...openOrdersFilter().$or] }, { projection: { _id: 1 } }),
    );
  }

  // What stands in the way of deleting this account, and what the user would lose or leave behind.
  async function accountDeletionInfo(user) {
    const cfg = readConfig();
    const c = await cols();
    await expireListings(cfg, { sellerEmail: user.email }).catch(() => {});
    const releases = await c.releases.find({ ownerEmail: user.email }).toArray();
    const stay = [];
    for (const r of releases) if (await releaseMustStay(r)) stay.push(r);
    const keptSongIds = new Set(stay.flatMap((r) => r.songIds || []));
    const songs = await c.songs.find({ ownerEmail: user.email }, { projection: { id: 1 } }).toArray();
    const live = await c.releases.find({ mode: cfg.mode, status: "live" }).toArray();
    const [owned, openOffers, openOrders, oldWallet] = await Promise.all([
      ownedReleases(user, live, cfg),
      c.listings.countDocuments({ sellerEmail: user.email, mode: cfg.mode, status: "active" }),
      c.orders.countDocuments({ email: user.email, ...openOrdersFilter() }),
      readOldWallet(user, cfg),
    ]);

    let withdrawableEth = null;
    const wallet = privyWalletOf(user);
    if (cfg.mode === "chain" && wallet) {
      const wei = await chainClients(cfg).publicClient.readContract({
        address: cfg.contractAddress,
        abi: musicEditionsAbi,
        functionName: "balancesToWithdraw",
        args: [wallet],
      });
      if (wei > 0n) withdrawableEth = formatEther(wei);
    }

    // Card money the platform still holds for this user: first sales, resales and royalties.
    const [cardSales, payouts] = await Promise.all([
      c.orders
        .find({ releaseId: { $in: releases.map((r) => r.id) }, method: "card", status: "minted", kind: { $ne: "resale" } }, { projection: { artistSharePln: 1 } })
        .toArray(),
      c.payouts.find({ status: "owed", $or: [{ sellerEmail: user.email }, { artistEmail: user.email }] }).toArray(),
    ]);
    const owedPln =
      cardSales.reduce((sum, o) => sum + (o.artistSharePln || 0), 0) +
      payouts.reduce(
        (sum, p) => sum + (p.sellerEmail === user.email ? p.sellerPln || 0 : 0) + (p.artistEmail === user.email ? p.royaltyPln || 0 : 0),
        0,
      );

    const blockers = [];
    if (openOffers) {
      blockers.push(`Withdraw your ${openOffers === 1 ? "resale offer" : `${openOffers} resale offers`} first, so you get ${openOffers === 1 ? "the copy" : "the copies"} back.`);
    }
    if (openOrders) blockers.push("A purchase of yours is still open. Wait for it to finish; an unpaid card checkout closes after 24 hours.");
    if (oldWallet) blockers.push("Your old in-app wallet isn't empty. Move its contents to your Privy wallet first.");
    return {
      blockers,
      songsDeleted: songs.filter((x) => !keptSongIds.has(x.id)).length,
      songsKept: songs.filter((x) => keptSongIds.has(x.id)).length,
      copiesOwned: owned.reduce((sum, r) => sum + r.amount, 0),
      copiesOnChain: cfg.mode === "chain",
      withdrawableEth,
      owedPln: Math.round(owedPln * 100) / 100,
    };
  }

  // Stops every sale of this artist and removes the releases nobody bought.
  // Returns the songs that must stay because buyers own them. Safe to repeat.
  async function retireArtist(user) {
    const cfg = readConfig();
    const c = await cols();
    const releases = await c.releases.find({ ownerEmail: user.email }).toArray();
    const keptSongIds = new Set();
    const unsold = [];
    for (const r of releases) {
      // Stop the sale before looking at how many were sold, so nobody buys in between.
      if (r.mode === "chain" && cfg.mode === "chain" && r.tokenId) {
        if (r.active) await setActiveOnChain(r, false, cfg);
        await syncMinted(r, cfg);
      }
      await c.releases.updateOne({ id: r.id }, { $set: { active: false } });
      const fresh = await c.releases.findOne({ id: r.id });
      if (await releaseMustStay(fresh)) for (const id of fresh.songIds || []) keptSongIds.add(id);
      else unsold.push(r.id);
    }
    if (unsold.length) {
      await c.events.deleteMany({ releaseId: { $in: unsold } });
      await c.releases.deleteMany({ id: { $in: unsold } });
    }
    return keptSongIds;
  }

  // Sales history belongs to the other side too (and to the books), so it stays, but it
  // points at `alias` instead of the person. Returns true if there is any such record.
  async function anonymizeRecords(email, alias) {
    const c = await cols();
    const swap = (col, field) => col.updateMany({ [field]: email }, { $set: { [field]: alias } });
    await Promise.all([c.notifications.deleteMany({ email }), c.holdings.deleteMany({ email })]);
    await Promise.all([
      swap(c.releases, "ownerEmail"),
      swap(c.orders, "email"),
      swap(c.payouts, "sellerEmail"),
      swap(c.payouts, "artistEmail"),
      swap(c.listings, "sellerEmail"),
      swap(c.listings, "buyerEmail"),
      swap(c.events, "fromEmail"),
      swap(c.events, "toEmail"),
      swap(c.notifications, "actorEmail"),
    ]);
    ownershipCache.clear();
    const [order, payout, release] = await Promise.all([
      c.orders.findOne({ email: alias }),
      c.payouts.findOne({ $or: [{ sellerEmail: alias }, { artistEmail: alias }] }),
      c.releases.findOne({ ownerEmail: alias }),
    ]);
    return Boolean(order || payout || release);
  }

  return {
    handle,
    accountDeletionInfo,
    retireArtist,
    anonymizeRecords,
    migrateLedgerToChain,
    enrichSongsWithEditions,
    assertSongDeletable,
    audioAccess,
    fulfillOrder,
    validateReleaseTerms,
    publishSongRelease,
    publishAlbumUpload,
    artworkInUse,
  };
}
