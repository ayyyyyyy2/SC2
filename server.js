import "dotenv/config";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MongoClient, ObjectId, GridFSBucket } from "mongodb";
import crypto from "node:crypto";
import Busboy from "busboy";
import { authEmailFrom, createNft, issueAuthToken } from "./lib/nft.js";
import { pipeGridFsRange } from "./lib/gridfsStream.js";
import { createEmailVerification, mailConfigured, publicBaseUrl, verificationRequired } from "./lib/emailVerification.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const distDir = path.join(__dirname, "dist");
const publicDir = path.join(__dirname, "public");
const indexHtmlPath = path.join(distDir, "index.html");
const defaultDbName = process.env.MONGODB_DB || "sc22";
// Optional: read song audio and pictures from another database (e.g. a practice copy of
// the data that shares the real files). Files there are never deleted from this app.
const mediaDbName = (process.env.MEDIA_DB || "").trim() || defaultDbName;
const sharedMedia = mediaDbName !== defaultDbName;
let mongoClient;
let mongoConnecting;
let usersCollection;
let songsCollection;
let subscriptionsCollection;
let libraryCollection;
let playlistsCollection;
let likesCollection;
let commentsCollection;
let audioBucket;
let artworkBucket;

function writeJson(res, status, payload, extraHeaders) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(payload));
}

function writeText(res, status, text, extraHeaders) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    ...(extraHeaders || {}),
  });
  res.end(text);
}

 function getMongoUri() {
  const candidates = [
    process.env.MONGODB_URI,
    process.env.MONGO_URI,
    process.env.MONGODB_URL,
    process.env.MONGO_URL,
    process.env.DATABASE_URL,
    process.env.VITE_MONGODB_URI,
  ];
  const found = candidates.find(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
  if (!found) throw new Error("MONGODB_URI not set (add it in Vercel → Settings → Environment Variables, then redeploy)");
  return found.trim();
}

async function getDb() {
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  return mongoClient.db(defaultDbName);
}

const nft = createNft({ getDb });
const emailVerification = createEmailVerification({ getUsersCollection });

async function ensureBuilt() {
  const vite = await import("vite");
  await vite.build();
}

function random9Digit() {
  return String(100000000 + Math.floor(Math.random() * 900000000));
}

async function passwordHash(password) {
  const data = Buffer.from(String(password));
  const digest = crypto.createHash("sha256").update(data).digest("hex");
  return `sha256:${digest}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string") return false;
  if (storedHash.startsWith("sha256:")) return storedHash === (await passwordHash(password));
  return false;
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseTags(raw) {
  if (typeof raw !== "string") return [];
  const parts = raw.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  const seen = new Set();
  const tags = [];
  for (const part of parts) {
    const cleaned = part.replace(/^#+/, "").toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (!cleaned || cleaned.length > 30 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    tags.push(cleaned);
    if (tags.length >= 15) break;
  }
  return tags;
}

async function getUsersCollection() {
  if (usersCollection) return usersCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  usersCollection = db.collection("users");
  await usersCollection.createIndex({ email: 1 }, { unique: true });
  return usersCollection;
}

async function getSongsCollection() {
  if (songsCollection) return songsCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  songsCollection = db.collection("songs");
  await songsCollection.createIndex({ ownerEmail: 1, createdAt: 1 });
  return songsCollection;
}

async function getSubscriptionsCollection() {
  if (subscriptionsCollection) return subscriptionsCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  subscriptionsCollection = db.collection("subscriptions");
  await subscriptionsCollection.createIndex(
    { viewerEmail: 1, targetEmail: 1 },
    { unique: true },
  );
  await subscriptionsCollection.createIndex({ targetEmail: 1, createdAt: 1 });
  return subscriptionsCollection;
}

async function getLibraryCollection() {
  if (libraryCollection) return libraryCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  libraryCollection = db.collection("library");
  await libraryCollection.createIndex({ buyerEmail: 1, songId: 1 }, { unique: true });
  await libraryCollection.createIndex({ buyerEmail: 1, createdAt: 1 });
  return libraryCollection;
}

async function getPlaylistsCollection() {
  if (playlistsCollection) return playlistsCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  playlistsCollection = db.collection("playlists");
  await playlistsCollection.createIndex({ ownerEmail: 1, createdAt: -1 });
  await playlistsCollection.createIndex({ ownerEmail: 1, id: 1 }, { unique: true });
  return playlistsCollection;
}

async function getLikesCollection() {
  if (likesCollection) return likesCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  likesCollection = db.collection("likes");
  await likesCollection.createIndex({ songId: 1, userEmail: 1 }, { unique: true });
  await likesCollection.createIndex({ songId: 1, createdAt: 1 });
  return likesCollection;
}

async function getCommentsCollection() {
  if (commentsCollection) return commentsCollection;
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(defaultDbName);
  commentsCollection = db.collection("comments");
  await commentsCollection.createIndex({ songId: 1, createdAt: 1 });
  return commentsCollection;
}

async function ensureBuckets() {
  if (audioBucket && artworkBucket) return { audioBucket, artworkBucket };
  const uri = getMongoUri();
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  await mongoConnecting;
  const db = mongoClient.db(mediaDbName);
  audioBucket = new GridFSBucket(db, { bucketName: "audio" });
  artworkBucket = new GridFSBucket(db, { bucketName: "artwork" });
  return { audioBucket, artworkBucket };
}

async function registerUser({ email, name, password }) {
  const col = await getUsersCollection();
  const now = new Date();
  const doc = {
    id: crypto.randomUUID(),
    email: normalizeEmail(email),
    name: String(name || "").trim(),
    password: await passwordHash(password),
    wallet_address: random9Digit(),
    avatarUrl: "",
    ...(verificationRequired() ? { emailVerified: false } : {}),
    createdAt: now.toISOString(),
  };
  await col.insertOne(doc);
  return doc;
}

async function findUserByEmail(email) {
  const col = await getUsersCollection();
  const normalized = normalizeEmail(email);
  return col.findOne({ email: normalized });
}

async function countSubscribersForEmail(email) {
  const col = await getSubscriptionsCollection();
  return col.countDocuments({ targetEmail: normalizeEmail(email) });
}

async function isSubscribed(viewerEmail, targetEmail) {
  const viewer = normalizeEmail(viewerEmail);
  const target = normalizeEmail(targetEmail);
  if (!viewer || !target || viewer === target) return false;
  const col = await getSubscriptionsCollection();
  const row = await col.findOne({ viewerEmail: viewer, targetEmail: target });
  return Boolean(row);
}

async function listLibrarySongIds(email) {
  const buyerEmail = normalizeEmail(email);
  if (!buyerEmail) return [];
  const col = await getLibraryCollection();
  const rows = await col
    .find({ buyerEmail }, { projection: { songId: 1 } })
    .toArray();
  return rows
    .map((row) => String(row.songId || "").trim())
    .filter(Boolean);
}

async function listLikedSongIds(email) {
  const userEmail = normalizeEmail(email);
  if (!userEmail) return [];
  const col = await getLikesCollection();
  const rows = await col
    .find({ userEmail }, { projection: { songId: 1 } })
    .toArray();
  return rows
    .map((row) => String(row.songId || "").trim())
    .filter(Boolean);
}

async function saveAvatar({ email, avatarUrl }) {
  const col = await getUsersCollection();
  const normalized = normalizeEmail(email);
  await col.updateOne(
    { email: normalized },
    { $set: { avatarUrl: String(avatarUrl || "").trim() } },
  );
  return findUserByEmail(normalized);
}

async function clearAvatar(email) {
  return saveAvatar({ email, avatarUrl: "" });
}

async function toggleSubscription({ viewerEmail, targetEmail }) {
  const viewer = normalizeEmail(viewerEmail);
  const target = normalizeEmail(targetEmail);
  if (!viewer || !target || viewer === target) {
    return {
      subscribed: false,
      subscriberCount: await countSubscribersForEmail(target),
    };
  }
  const col = await getSubscriptionsCollection();
  const existing = await col.findOne({ viewerEmail: viewer, targetEmail: target });
  if (existing) {
    await col.deleteOne({ _id: existing._id });
    return {
      subscribed: false,
      subscriberCount: await countSubscribersForEmail(target),
    };
  }
  await col.insertOne({
    id: crypto.randomUUID(),
    viewerEmail: viewer,
    targetEmail: target,
    createdAt: new Date().toISOString(),
  });
  return {
    subscribed: true,
    subscriberCount: await countSubscribersForEmail(target),
  };
}

async function addSongToLibrary({ buyerEmail, songId }) {
  const buyer = normalizeEmail(buyerEmail);
  const normalizedSongId = String(songId || "").trim();
  if (!buyer || !normalizedSongId) return;
  const col = await getLibraryCollection();
  await col.updateOne(
    { buyerEmail: buyer, songId: normalizedSongId },
    {
      $setOnInsert: {
        id: crypto.randomUUID(),
        buyerEmail: buyer,
        songId: normalizedSongId,
        createdAt: new Date().toISOString(),
      },
    },
    { upsert: true },
  );
}

async function removeSongFromLibrary({ buyerEmail, songId }) {
  const buyer = normalizeEmail(buyerEmail);
  const normalizedSongId = String(songId || "").trim();
  if (!buyer || !normalizedSongId) return;
  const col = await getLibraryCollection();
  await col.deleteOne({ buyerEmail: buyer, songId: normalizedSongId });
}

async function deleteSong({ ownerEmail, songId }) {
  const email = normalizeEmail(ownerEmail);
  const normalizedSongId = String(songId || "").trim();
  if (!email || !normalizedSongId) throw new Error("Missing email or songId");

  const songsCol = await getSongsCollection();
  const song = await songsCol.findOne({ id: normalizedSongId });
  if (!song) throw new Error("Song not found");
  if (normalizeEmail(song.ownerEmail) !== email) {
    throw new Error("Only the song's author can delete it");
  }
  await nft.assertSongDeletable(normalizedSongId);

  const { audioBucket: aBucket, artworkBucket: wBucket } = await ensureBuckets();
  if (song.audioFileId && !sharedMedia) {
    await aBucket.delete(new ObjectId(String(song.audioFileId))).catch(() => {});
  }
  // Album tracks share the album cover: keep it while another song or release uses it.
  if (song.artworkFileId && !sharedMedia && !(await nft.artworkInUse(song.artworkFileId, normalizedSongId))) {
    await wBucket.delete(new ObjectId(String(song.artworkFileId))).catch(() => {});
  }

  const [libraryCol, playlistsCol, likesCol, commentsCol] = await Promise.all([
    getLibraryCollection(),
    getPlaylistsCollection(),
    getLikesCollection(),
    getCommentsCollection(),
  ]);

  await Promise.all([
    songsCol.deleteOne({ id: normalizedSongId }),
    libraryCol.deleteMany({ songId: normalizedSongId }),
    playlistsCol.updateMany(
      { songIds: normalizedSongId },
      { $pull: { songIds: normalizedSongId }, $set: { updatedAt: new Date().toISOString() } },
    ),
    likesCol.deleteMany({ songId: normalizedSongId }),
    commentsCol.deleteMany({ songId: normalizedSongId }),
  ]);

  return { ok: true, songId: normalizedSongId };
}

// Deletes an account for good. Songs nobody bought go with it; songs with sold copies stay
// playable for the people who own them, shown as by "Deleted user". The user record is
// changed last, so if anything fails midway the user can simply try again.
async function deleteAccount(user) {
  const usersCol = await getUsersCollection();
  const email = normalizeEmail(user.email);
  const alias = user.deletionAlias || `deleted-${crypto.randomUUID()}@deleted.invalid`;
  await usersCol.updateOne({ email }, { $set: { deletionAlias: alias } });

  const keptSongIds = await nft.retireArtist(user);
  const songsCol = await getSongsCollection();
  const mine = await songsCol.find({ ownerEmail: email }, { projection: { id: 1 } }).toArray();
  for (const song of mine) {
    if (!keptSongIds.has(song.id)) await deleteSong({ ownerEmail: email, songId: song.id });
  }
  await songsCol.updateMany({ ownerEmail: email }, { $set: { ownerEmail: alias, ownerDeleted: true } });
  await songsCol.updateMany({ ownerEmail: alias, ownerName: { $exists: true } }, { $set: { ownerName: "Deleted user" } });

  const [libraryCol, playlistsCol, likesCol, commentsCol, subscriptionsCol] = await Promise.all([
    getLibraryCollection(),
    getPlaylistsCollection(),
    getLikesCollection(),
    getCommentsCollection(),
    getSubscriptionsCollection(),
  ]);
  await Promise.all([
    libraryCol.deleteMany({ buyerEmail: email }),
    playlistsCol.deleteMany({ ownerEmail: email }),
    likesCol.deleteMany({ userEmail: email }),
    commentsCol.deleteMany({ userEmail: email }),
    subscriptionsCol.deleteMany({ $or: [{ viewerEmail: email }, { targetEmail: email }] }),
  ]);

  const hasRecords = await nft.anonymizeRecords(email, alias);
  if (!hasRecords && !user.walletKeyEnc) {
    await usersCol.deleteOne({ email });
    return;
  }
  // Sales have to stay traceable for the books and for money still owed, so the contact email
  // is kept, apart from everything the app shows.
  const db = await getDb();
  const deletedAt = new Date().toISOString();
  await db.collection("deleted_accounts").updateOne({ alias }, { $set: { alias, email, deletedAt } }, { upsert: true });
  await usersCol.replaceOne(
    { email },
    {
      id: user.id,
      email: alias,
      name: "Deleted user",
      avatarUrl: "",
      createdAt: user.createdAt,
      deletedAt,
      // An old in-app wallet can still receive royalties; without its key they'd be lost.
      ...(user.walletKeyEnc ? { embeddedWallet: user.embeddedWallet, walletKeyEnc: user.walletKeyEnc } : {}),
    },
  );
}

async function listPlaylistsByEmail(email) {
  const ownerEmail = normalizeEmail(email);
  if (!ownerEmail) return [];
  const col = await getPlaylistsCollection();
  const list = await col.find({ ownerEmail }).sort({ createdAt: -1 }).toArray();
  return list.map((playlist) => ({
    id: playlist.id,
    ownerEmail: playlist.ownerEmail,
    name: playlist.name,
    songIds: Array.isArray(playlist.songIds) ? playlist.songIds : [],
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt || playlist.createdAt,
  }));
}

async function createPlaylist({ ownerEmail, name }) {
  const email = normalizeEmail(ownerEmail);
  const title = String(name || "").trim();
  if (!email || !title) throw new Error("Missing ownerEmail or name");
  const col = await getPlaylistsCollection();
  const now = new Date().toISOString();
  const doc = {
    id: crypto.randomUUID(),
    ownerEmail: email,
    name: title,
    songIds: [],
    createdAt: now,
    updatedAt: now,
  };
  await col.insertOne(doc);
  return doc;
}

async function addSongToPlaylist({ ownerEmail, playlistId, songId }) {
  const email = normalizeEmail(ownerEmail);
  const normalizedPlaylistId = String(playlistId || "").trim();
  const normalizedSongId = String(songId || "").trim();
  if (!email || !normalizedPlaylistId || !normalizedSongId) {
    throw new Error("Missing ownerEmail, playlistId or songId");
  }
  const songsCol = await getSongsCollection();
  const song = await songsCol.findOne({ id: normalizedSongId });
  if (!song) throw new Error("Song not found");
  const col = await getPlaylistsCollection();
  const playlist = await col.findOne({ ownerEmail: email, id: normalizedPlaylistId });
  if (!playlist) throw new Error("Playlist not found");
  await col.updateOne(
    { ownerEmail: email, id: normalizedPlaylistId },
    {
      $addToSet: { songIds: normalizedSongId },
      $set: { updatedAt: new Date().toISOString() },
    },
  );
}

async function toggleLike({ userEmail, songId }) {
  const email = normalizeEmail(userEmail);
  const normalizedSongId = String(songId || "").trim();
  if (!email || !normalizedSongId) throw new Error("Missing email or songId");
  const col = await getLikesCollection();
  const existing = await col.findOne({ songId: normalizedSongId, userEmail: email });
  if (existing) {
    await col.deleteOne({ _id: existing._id });
  } else {
    await col.insertOne({
      id: crypto.randomUUID(),
      songId: normalizedSongId,
      userEmail: email,
      createdAt: new Date().toISOString(),
    });
  }
  const likeCount = await col.countDocuments({ songId: normalizedSongId });
  return { liked: !existing, likeCount };
}

async function enrichComments(commentDocs) {
  const emails = [...new Set(commentDocs.map((c) => normalizeEmail(c.userEmail)).filter(Boolean))];
  const usersCol = await getUsersCollection();
  const users = emails.length
    ? await usersCol
        .find({ email: { $in: emails } }, { projection: { email: 1, name: 1, avatarUrl: 1 } })
        .toArray()
    : [];
  const usersByEmail = new Map(users.map((user) => [normalizeEmail(user.email), user]));
  return commentDocs.map((comment) => {
    const email = normalizeEmail(comment.userEmail);
    const user = usersByEmail.get(email);
    return {
      id: comment.id,
      songId: comment.songId,
      userEmail: email,
      userName:
        user && typeof user.name === "string" && user.name.trim()
          ? user.name.trim()
          : email.split("@")[0] || "User",
      userAvatarUrl:
        user && typeof user.avatarUrl === "string" && user.avatarUrl.trim()
          ? user.avatarUrl.trim()
          : "",
      text: comment.text,
      createdAt: comment.createdAt,
    };
  });
}

async function addComment({ userEmail, songId, text }) {
  const email = normalizeEmail(userEmail);
  const normalizedSongId = String(songId || "").trim();
  const trimmed = String(text || "").trim().slice(0, 500);
  if (!email || !normalizedSongId || !trimmed) {
    throw new Error("Missing email, songId or text");
  }
  const col = await getCommentsCollection();
  const doc = {
    id: crypto.randomUUID(),
    songId: normalizedSongId,
    userEmail: email,
    text: trimmed,
    createdAt: new Date().toISOString(),
  };
  await col.insertOne(doc);
  const [enriched] = await enrichComments([doc]);
  return enriched;
}

async function listCommentsForSong(songId) {
  const normalizedSongId = String(songId || "").trim();
  if (!normalizedSongId) return [];
  const col = await getCommentsCollection();
  const list = await col.find({ songId: normalizedSongId }).sort({ createdAt: 1 }).toArray();
  return enrichComments(list);
}

async function enrichSongs(songDocs, viewerEmail) {
  const emails = [...new Set(songDocs.map((song) => normalizeEmail(song.ownerEmail)).filter(Boolean))];
  const usersCol = await getUsersCollection();
  const users = await usersCol
    .find(
      { email: { $in: emails } },
      { projection: { email: 1, name: 1, avatarUrl: 1, createdAt: 1 } },
    )
    .toArray();
  const usersByEmail = new Map(
    users.map((user) => [String(user.email).trim().toLowerCase(), user]),
  );

  const songIds = songDocs.map((song) => song.id).filter(Boolean);
  const likesCol = await getLikesCollection();
  const commentsCol = await getCommentsCollection();
  const normalizedViewer = normalizeEmail(viewerEmail || "");
  const [likeCounts, commentCounts, viewerLikes] = await Promise.all([
    songIds.length
      ? likesCol
          .aggregate([{ $match: { songId: { $in: songIds } } }, { $group: { _id: "$songId", count: { $sum: 1 } } }])
          .toArray()
      : [],
    songIds.length
      ? commentsCol
          .aggregate([{ $match: { songId: { $in: songIds } } }, { $group: { _id: "$songId", count: { $sum: 1 } } }])
          .toArray()
      : [],
    normalizedViewer && songIds.length
      ? likesCol
          .find({ userEmail: normalizedViewer, songId: { $in: songIds } }, { projection: { songId: 1 } })
          .toArray()
      : [],
  ]);
  const likeCountBySong = new Map(likeCounts.map((row) => [row._id, row.count]));
  const commentCountBySong = new Map(commentCounts.map((row) => [row._id, row.count]));
  const likedSongIds = new Set(viewerLikes.map((row) => row.songId));

  const enriched = songDocs.map((song) => {
    const ownerEmail = normalizeEmail(song.ownerEmail);
    const owner = usersByEmail.get(ownerEmail);
    return {
      ...song,
      ownerName:
        owner && typeof owner.name === "string" && owner.name.trim()
          ? owner.name.trim()
          : ownerEmail.split("@")[0] || "User",
      ownerAvatarUrl:
        owner && typeof owner.avatarUrl === "string" && owner.avatarUrl.trim()
          ? owner.avatarUrl.trim()
          : "",
      ownerCreatedAt: owner?.createdAt || null,
      likeCount: likeCountBySong.get(song.id) || 0,
      commentCount: commentCountBySong.get(song.id) || 0,
      likedByViewer: likedSongIds.has(song.id),
    };
  });
  return nft.enrichSongsWithEditions(enriched);
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".js") return "text/javascript; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".ico") return "image/x-icon";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".map") return "application/json; charset=utf-8";
  if (ext === ".txt") return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function hasHtmlAcceptHeader(req) {
  const accept = req.headers.accept;
  if (typeof accept !== "string") return false;
  return accept.includes("text/html") || accept.includes("*/*");
}

function safeResolve(distRoot, urlPathname) {
  const decoded = decodeURIComponent(urlPathname);
  const cleaned = decoded.replace(/\0/g, "");
  const relative = cleaned.startsWith("/") ? cleaned.slice(1) : cleaned;
  const resolved = path.resolve(distRoot, relative);
  if (!resolved.startsWith(distRoot)) return null;
  return resolved;
}

// One request handler for both places the app runs: the local Node server (below) and
// the Vercel function (api/index.js), so the live site never drifts from local.
export function handleRequest(req, res) {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname === "/" ? "/index.html" : url.pathname;

      if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        });
        res.end();
        return;
      }
      if (pathname.startsWith("/api/nft/") || pathname === "/api/webhooks/stripe") {
        nft.handle(req, res, url).catch((e) => writeJson(res, 500, { error: e?.message || "Server error" }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/register") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const bodyStr = Buffer.concat(chunks).toString("utf8");
            const body = JSON.parse(bodyStr || "{}");
            const email = String(body.email || "").trim();
            const name = String(body.name || "").trim();
            const password = String(body.password || "");
            if (!email || !name || !password) {
              writeJson(res, 400, { error: "Missing fields" });
              return;
            }
            try {
              const exists = await findUserByEmail(email);
              if (exists) {
                writeJson(res, 409, { error: "Account exists" });
                return;
              }
              const mustVerify = verificationRequired();
              if (mustVerify && !mailConfigured() && (process.env.NODE_ENV === "production" || process.env.VERCEL)) {
                writeJson(res, 503, { error: "Email sending is not configured on the server." });
                return;
              }
              const doc = await registerUser({ email, name, password });
              if (!mustVerify) {
                writeJson(res, 201, {
                  id: doc.id,
                  email: doc.email,
                  name: doc.name,
                  avatarUrl: doc.avatarUrl,
                  wallet_address: doc.wallet_address,
                  evmWallet: null, // set up later with Privy
                  createdAt: doc.createdAt,
                  token: issueAuthToken(doc.email),
                });
                return;
              }
              // No session yet: the account works only after the emailed link is clicked.
              let sent = { via: null };
              let sendError = "";
              try {
                sent = await emailVerification.sendVerification(doc, publicBaseUrl(req));
              } catch (e) {
                sendError = e?.message || "Could not send the email.";
                console.error("[email] verification send failed:", sendError);
              }
              writeJson(res, 201, {
                email: doc.email,
                name: doc.name,
                verificationRequired: true,
                verificationSent: !sendError,
                ...(sendError ? { error: `Account created, but the email couldn't be sent: ${sendError}` } : {}),
                ...(sent.link ? { devVerifyLink: sent.link } : {}),
              });
            } catch (e) {
              const msg =
                e && typeof e.message === "string" ? e.message : "Server error";
              writeJson(res, 500, { error: msg });
            }
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/verify-email") {
        emailVerification.handleVerifyLink(req, res, url).catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/resend-verification") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            await emailVerification.resend(body.email, publicBaseUrl(req));
            writeJson(res, 200, { ok: true });
          } catch (e) {
            writeJson(res, e?.status || 500, { error: e?.message || "Server error", code: e?.code });
          }
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/login") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const bodyStr = Buffer.concat(chunks).toString("utf8");
            const body = JSON.parse(bodyStr || "{}");
            const email = String(body.email || "").trim();
            const password = String(body.password || "");
            if (!email || !password) {
              writeJson(res, 400, { error: "Missing fields" });
              return;
            }

            try {
              const user = await findUserByEmail(email);
              if (!user) {
                writeJson(res, 404, { error: "Account not found" });
                return;
              }

              const ok = await verifyPassword(password, user.password);
              if (!ok) {
                writeJson(res, 401, { error: "Incorrect password" });
                return;
              }
              if (!emailVerification.isVerified(user)) {
                writeJson(res, 403, {
                  error: "Verify your email first – click the link we sent to your inbox.",
                  code: "EMAIL_NOT_VERIFIED",
                  email: user.email,
                });
                return;
              }

              writeJson(res, 200, {
                id: user.id,
                email: user.email,
                name: user.name,
                avatarUrl: user.avatarUrl || "",
                wallet_address: user.wallet_address,
                evmWallet: user.evmWallet || null,
                createdAt: user.createdAt,
                token: issueAuthToken(user.email),
              });
            } catch (e) {
              const msg =
                e && typeof e.message === "string" ? e.message : "Server error";
              writeJson(res, 500, { error: msg });
            }
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
        });
        return;
      }

      // What deleting the account would do (GET), and deleting it (POST, needs the password again).
      if (pathname === "/api/account/deletion" && (req.method === "GET" || req.method === "POST")) {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const email = authEmailFrom(req);
            const user = email ? await findUserByEmail(email) : null;
            if (!user) {
              writeJson(res, 401, { error: "Log in again to delete your account." });
              return;
            }
            if (req.method === "GET") {
              writeJson(res, 200, await nft.accountDeletionInfo(user));
              return;
            }
            let body;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            } catch {
              writeJson(res, 400, { error: "Invalid JSON" });
              return;
            }
            if (!(await verifyPassword(String(body?.password || ""), user.password))) {
              writeJson(res, 403, { error: "Incorrect password" });
              return;
            }
            const { blockers } = await nft.accountDeletionInfo(user);
            if (blockers.length) {
              writeJson(res, 409, { error: blockers[0], blockers });
              return;
            }
            await deleteAccount(user);
            writeJson(res, 200, { ok: true });
          } catch (e) {
            console.error("[account] deletion", e);
            writeJson(res, 500, { error: "Your account couldn't be fully deleted. Please try again." });
          }
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/avatar") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const email = normalizeEmail(body.email);
            const avatarUrl = String(body.avatarUrl || "").trim();
            if (!email) {
              writeJson(res, 400, { error: "Missing email" });
              return;
            }
            // Only the logged-in owner may change their avatar.
            if (authEmailFrom(req) !== email) {
              writeJson(res, 401, { error: "Log in again to change your avatar." });
              return;
            }
            if (avatarUrl.length > 6 * 1024 * 1024 || (avatarUrl && !/^(data:image\/|https:\/\/)/.test(avatarUrl))) {
              writeJson(res, 400, { error: "Invalid avatar image." });
              return;
            }
            const user = await findUserByEmail(email);
            if (!user) {
              writeJson(res, 404, { error: "Account not found" });
              return;
            }
            const updated = await saveAvatar({ email, avatarUrl });
            writeJson(res, 200, {
              email: updated?.email || email,
              avatarUrl: updated?.avatarUrl || "",
            });
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "DELETE" && pathname === "/api/avatar") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          if (authEmailFrom(req) !== normalizeEmail(email)) {
            writeJson(res, 401, { error: "Log in again to change your avatar." });
            return;
          }
          const user = await findUserByEmail(email);
          if (!user) {
            writeJson(res, 404, { error: "Account not found" });
            return;
          }
          const updated = await clearAvatar(email);
          writeJson(res, 200, {
            email: updated?.email || normalizeEmail(email),
            avatarUrl: updated?.avatarUrl || "",
          });
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && (pathname === "/api/songs" || pathname === "/api/songs/")) {
        const bb = Busboy({ headers: req.headers });
        const fields = {
          title: "",
          description: "",
          email: "",
          tags: "",
          durationSec: "",
          pricePln: "",
          maxSupply: "",
          royaltyBps: "",
          priceEth: "",
          acceptTerms: "",
          releaseType: "",
        };
        let artworkId = null;
        let audioId = null;
        let finished = false;
        const pendingUploads = [];
        // Album uploads: track_<n>_title / track_<n>_duration fields and track_<n>_audio files.
        const trackInfo = new Map();
        const trackSlot = (n) => {
          if (!trackInfo.has(n)) trackInfo.set(n, { title: "", durationSec: "", audioFileId: null });
          return trackInfo.get(n);
        };
        const extraAudioIds = [];
        bb.on("field", (name, val) => {
          if (name in fields) fields[name] = String(val || "").trim();
          const m = /^track_(\d{1,2})_(title|duration)$/.exec(name);
          if (m) trackSlot(Number(m[1]))[m[2] === "title" ? "title" : "durationSec"] = String(val || "").trim();
        });
        bb.on("file", async (name, file, info) => {
          // Registered synchronously so the close handler can wait for this file to be stored.
          let resolveStored;
          pendingUploads.push(new Promise((r) => (resolveStored = r)));
          const stored = (upload) => {
            upload.once("finish", resolveStored);
            upload.once("error", resolveStored);
          };
          const { filename, mimeType } = info;
          const { audioBucket: aBucket, artworkBucket: wBucket } = await ensureBuckets();
          if (name === "artwork") {
            const upload = wBucket.openUploadStream(filename || "artwork", { contentType: mimeType || "image/jpeg" });
            artworkId = upload.id;
            stored(upload);
            file.pipe(upload);
          } else if (name === "audio") {
            const upload = aBucket.openUploadStream(filename || "audio", { contentType: mimeType || "audio/mpeg" });
            audioId = upload.id;
            stored(upload);
            file.pipe(upload);
          } else if (/^track_\d{1,2}_audio$/.test(name)) {
            const upload = aBucket.openUploadStream(filename || "audio", { contentType: mimeType || "audio/mpeg" });
            extraAudioIds.push(upload.id);
            trackSlot(Number(name.split("_")[1])).audioFileId = String(upload.id);
            stored(upload);
            file.pipe(upload);
          } else {
            file.resume();
            resolveStored();
          }
        });
        const discardUploads = async () => {
          const { audioBucket: aBucket, artworkBucket: wBucket } = await ensureBuckets();
          if (audioId) await aBucket.delete(audioId).catch(() => {});
          for (const id of extraAudioIds) await aBucket.delete(id).catch(() => {});
          if (artworkId) await wBucket.delete(artworkId).catch(() => {});
        };
        bb.on("close", async () => {
          if (finished) return;
          finished = true;
          try {
            // GridFS writes finish after busboy closes; wait so rejected uploads can be removed.
            await Promise.all(pendingUploads);
            const email = fields.email.trim().toLowerCase();
            if (!email || !fields.title) {
              writeJson(res, 400, { error: "Missing email or title" });
              return;
            }
            const user = await findUserByEmail(email);
            if (!user) {
              await discardUploads();
              writeJson(res, 404, { error: "Account not found" });
              return;
            }
            // Every song is released as an NFT edition: price and copies are required.
            const releaseTerms = {
              pricePln: fields.pricePln,
              maxSupply: fields.maxSupply,
              royaltyBps: fields.royaltyBps || 500,
              priceEth: fields.priceEth,
              acceptTerms: fields.acceptTerms === "true",
            };
            if (fields.releaseType === "album") {
              // One NFT for the whole album; every track becomes a song of it.
              if (audioId) extraAudioIds.push(audioId);
              const tracks = [...trackInfo.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
              try {
                const album = await nft.publishAlbumUpload(req, {
                  email,
                  title: fields.title,
                  description: fields.description || "",
                  tags: parseTags(fields.tags),
                  artworkFileId: artworkId ? String(artworkId) : null,
                  tracks,
                  terms: releaseTerms,
                });
                writeJson(res, 201, album);
              } catch (e) {
                await discardUploads();
                writeJson(res, e?.status || 400, { error: e?.message || "Could not publish the album" });
              }
              return;
            }
            try {
              nft.validateReleaseTerms(releaseTerms);
            } catch (e) {
              await discardUploads();
              writeJson(res, e?.status || 400, { error: e?.message || "Invalid release" });
              return;
            }
            const col = await getSongsCollection();
            const now = new Date().toISOString();
            const doc = {
              id: crypto.randomUUID(),
              ownerEmail: email,
              title: fields.title,
              description: fields.description || "",
              tags: parseTags(fields.tags),
              durationSec: Math.max(0, Math.round(Number(fields.durationSec) || 0)) || null,
              artworkFileId: artworkId ? String(artworkId) : null,
              audioFileId: audioId ? String(audioId) : null,
              createdAt: now,
            };
            await col.insertOne(doc);
            let release;
            try {
              release = await nft.publishSongRelease(req, { email, songId: doc.id, ...releaseTerms });
            } catch (e) {
              await deleteSong({ ownerEmail: email, songId: doc.id }).catch(() => {});
              writeJson(res, e?.status || 502, { error: e?.message || "Could not publish the NFT release" });
              return;
            }
            writeJson(res, 201, { ...doc, release });
          } catch (e) {
            const msg = e && typeof e.message === "string" ? e.message : "Server error";
            writeJson(res, 500, { error: msg });
          }
        });
        req.pipe(bb);
        return;
      }

      if (req.method === "DELETE" && pathname === "/api/songs") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          const songId = url.searchParams.get("songId") || "";
          if (!email || !songId) {
            writeJson(res, 400, { error: "Missing email or songId" });
            return;
          }
          try {
            writeJson(res, 200, await deleteSong({ ownerEmail: email, songId }));
          } catch (e) {
            const msg = e && typeof e.message === "string" ? e.message : "Server error";
            const status = msg === "Song not found" ? 404 : msg.includes("author") ? 403 : 400;
            writeJson(res, status, { error: msg });
          }
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/songs")) {
        (async () => {
          const email = (new URL(req.url ?? "/", "http://localhost")).searchParams.get("email") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          try {
            const col = await getSongsCollection();
            const list = await col
              .find({ ownerEmail: String(email).trim().toLowerCase() })
              .sort({ createdAt: -1 })
              .limit(100)
              .toArray();
            writeJson(res, 200, await nft.enrichSongsWithEditions(list));
          } catch (e) {
            const msg = e && typeof e.message === "string" ? e.message : "Server error";
            writeJson(res, 500, { error: msg });
          }
        })();
        return;
      }

      if (req.method === "GET" && pathname === "/api/feed") {
        (async () => {
          try {
            const viewerEmail = url.searchParams.get("viewerEmail") || "";
            const col = await getSongsCollection();
            const list = await col.find({}).sort({ createdAt: -1 }).toArray();
            writeJson(res, 200, await enrichSongs(list, viewerEmail));
          } catch (e) {
            const msg = e && typeof e.message === "string" ? e.message : "Server error";
            writeJson(res, 500, { error: msg });
          }
        })();
        return;
      }

      if (req.method === "GET" && pathname === "/api/user") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          const viewerEmail = url.searchParams.get("viewerEmail") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          try {
            const user = await findUserByEmail(email);
            if (!user) {
              writeJson(res, 404, { error: "Account not found" });
              return;
            }
            const col = await getSongsCollection();
            const songs = await col
              .find({ ownerEmail: normalizeEmail(email), ownerDeleted: { $ne: true } })
              .sort({ createdAt: -1 })
              .limit(100)
              .toArray();
            const subscriberCount = await countSubscribersForEmail(user.email);
            const subscribed = await isSubscribed(viewerEmail, user.email);
            writeJson(res, 200, {
              email: user.email,
              name: user.name,
              avatarUrl: user.avatarUrl || "",
              createdAt: user.createdAt,
              wallet_address: user.wallet_address,
              subscriberCount,
              isSubscribed: subscribed,
              songs: await enrichSongs(songs),
            });
          } catch (e) {
            const msg = e && typeof e.message === "string" ? e.message : "Server error";
            writeJson(res, 500, { error: msg });
          }
        })();
        return;
      }

      if (req.method === "POST" && pathname === "/api/subscribe") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const viewerEmail = normalizeEmail(body.viewerEmail);
            const targetEmail = normalizeEmail(body.targetEmail);
            if (!viewerEmail || !targetEmail) {
              writeJson(res, 400, { error: "Missing viewerEmail or targetEmail" });
              return;
            }
            const target = await findUserByEmail(targetEmail);
            if (!target) {
              writeJson(res, 404, { error: "Target account not found" });
              return;
            }
            writeJson(res, 200, await toggleSubscription({ viewerEmail, targetEmail }));
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/library") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          writeJson(res, 200, {
            songIds: await listLibrarySongIds(email),
          });
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/library") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const buyerEmail = normalizeEmail(body.buyerEmail);
            const songId = String(body.songId || "").trim();
            if (!buyerEmail || !songId) {
              writeJson(res, 400, { error: "Missing buyerEmail or songId" });
              return;
            }
            const buyer = await findUserByEmail(buyerEmail);
            if (!buyer) {
              writeJson(res, 404, { error: "Buyer account not found" });
              return;
            }
            const songsCol = await getSongsCollection();
            const song = await songsCol.findOne({ id: songId });
            if (!song) {
              writeJson(res, 404, { error: "Song not found" });
              return;
            }
            await addSongToLibrary({ buyerEmail, songId });
            writeJson(res, 200, { ok: true, songId });
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "DELETE" && pathname === "/api/library") {
        (async () => {
          const buyerEmail = normalizeEmail(
            url.searchParams.get("buyerEmail") || url.searchParams.get("email") || "",
          );
          const songId = String(url.searchParams.get("songId") || "").trim();
          if (!buyerEmail || !songId) {
            writeJson(res, 400, { error: "Missing buyerEmail or songId" });
            return;
          }
          await removeSongFromLibrary({ buyerEmail, songId });
          writeJson(res, 200, { ok: true, songId });
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/playlists") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          writeJson(res, 200, await listPlaylistsByEmail(email));
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/search") {
        (async () => {
          const q = (url.searchParams.get("q") || "").trim();
          const viewerEmail = url.searchParams.get("viewerEmail") || "";
          if (!q) {
            writeJson(res, 200, { artists: [], songs: [], playlists: [] });
            return;
          }
          const rx = new RegExp(escapeRegExp(q), "i");
          const [songsCol, playlistsCol, usersCol] = await Promise.all([
            getSongsCollection(),
            getPlaylistsCollection(),
            getUsersCollection(),
          ]);

          // Match artists by name so "search by artist" also returns their songs.
          const matchingUsers = await usersCol
            .find(
              { name: rx, deletedAt: { $exists: false } },
              { projection: { email: 1, name: 1, avatarUrl: 1 } },
            )
            .limit(20)
            .toArray();
          const matchingOwnerEmails = matchingUsers
            .map((user) => normalizeEmail(user.email))
            .filter(Boolean);

          const artistSongCounts = matchingOwnerEmails.length
            ? await songsCol
                .aggregate([
                  { $match: { ownerEmail: { $in: matchingOwnerEmails } } },
                  { $group: { _id: "$ownerEmail", count: { $sum: 1 } } },
                ])
                .toArray()
            : [];
          const songCountByArtist = new Map(
            artistSongCounts.map((row) => [normalizeEmail(row._id), row.count]),
          );
          const artists = matchingUsers.map((user) => {
            const email = normalizeEmail(user.email);
            return {
              email,
              name:
                typeof user.name === "string" && user.name.trim()
                  ? user.name.trim()
                  : (email.split("@")[0] || "user"),
              avatarUrl:
                typeof user.avatarUrl === "string" && user.avatarUrl.trim()
                  ? user.avatarUrl.trim()
                  : "",
              songCount: songCountByArtist.get(email) || 0,
            };
          });

          const songDocs = await songsCol
            .find({
              ownerDeleted: { $ne: true },
              $or: [
                { title: rx },
                { description: rx },
                { tags: rx },
                ...(matchingOwnerEmails.length
                  ? [{ ownerEmail: { $in: matchingOwnerEmails } }]
                  : []),
              ],
            })
            .sort({ createdAt: -1 })
            .limit(30)
            .toArray();
          const songs = await enrichSongs(songDocs, viewerEmail);

          const playlistDocs = await playlistsCol
            .find({ name: rx })
            .sort({ createdAt: -1 })
            .limit(20)
            .toArray();
          const playlistOwnerEmails = [
            ...new Set(
              playlistDocs.map((p) => normalizeEmail(p.ownerEmail)).filter(Boolean),
            ),
          ];
          const playlistOwners = playlistOwnerEmails.length
            ? await usersCol
                .find(
                  { email: { $in: playlistOwnerEmails } },
                  { projection: { email: 1, name: 1 } },
                )
                .toArray()
            : [];
          const ownerByEmail = new Map(
            playlistOwners.map((user) => [normalizeEmail(user.email), user]),
          );
          const playlists = playlistDocs.map((p) => {
            const ownerEmail = normalizeEmail(p.ownerEmail);
            const owner = ownerByEmail.get(ownerEmail);
            const songIds = Array.isArray(p.songIds) ? p.songIds : [];
            return {
              id: p.id,
              name: p.name,
              ownerEmail: p.ownerEmail,
              ownerName:
                owner && typeof owner.name === "string" && owner.name.trim()
                  ? owner.name.trim()
                  : (ownerEmail.split("@")[0] || "user"),
              songIds,
              songCount: songIds.length,
            };
          });

          writeJson(res, 200, { artists, songs, playlists });
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/playlists") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const ownerEmail = normalizeEmail(body.ownerEmail);
            const name = String(body.name || "").trim();
            if (!ownerEmail || !name) {
              writeJson(res, 400, { error: "Missing ownerEmail or name" });
              return;
            }
            const owner = await findUserByEmail(ownerEmail);
            if (!owner) {
              writeJson(res, 404, { error: "Owner account not found" });
              return;
            }
            writeJson(res, 201, await createPlaylist({ ownerEmail, name }));
          } catch (e) {
            writeJson(res, 400, { error: e?.message || "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/playlists/song") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const ownerEmail = normalizeEmail(body.ownerEmail);
            const playlistId = String(body.playlistId || "").trim();
            const songId = String(body.songId || "").trim();
            if (!ownerEmail || !playlistId || !songId) {
              writeJson(res, 400, { error: "Missing ownerEmail, playlistId or songId" });
              return;
            }
            await addSongToPlaylist({ ownerEmail, playlistId, songId });
            writeJson(res, 200, { ok: true, playlistId, songId });
          } catch (e) {
            writeJson(res, 400, { error: e?.message || "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/likes") {
        (async () => {
          const email = url.searchParams.get("email") || "";
          if (!email) {
            writeJson(res, 400, { error: "Missing email" });
            return;
          }
          writeJson(res, 200, {
            songIds: await listLikedSongIds(email),
          });
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/likes") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const email = normalizeEmail(body.email);
            const songId = String(body.songId || "").trim();
            if (!email || !songId) {
              writeJson(res, 400, { error: "Missing email or songId" });
              return;
            }
            const user = await findUserByEmail(email);
            if (!user) {
              writeJson(res, 404, { error: "Account not found" });
              return;
            }
            const songsCol = await getSongsCollection();
            const song = await songsCol.findOne({ id: songId });
            if (!song) {
              writeJson(res, 404, { error: "Song not found" });
              return;
            }
            writeJson(res, 200, await toggleLike({ userEmail: email, songId }));
          } catch (e) {
            writeJson(res, 400, { error: e?.message || "Invalid JSON" });
          }
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/comments") {
        (async () => {
          const songId = url.searchParams.get("songId") || "";
          if (!songId) {
            writeJson(res, 400, { error: "Missing songId" });
            return;
          }
          writeJson(res, 200, await listCommentsForSong(songId));
        })().catch((e) => {
          writeJson(res, 500, { error: e?.message || "Server error" });
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/comments") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const email = normalizeEmail(body.email);
            const songId = String(body.songId || "").trim();
            const text = String(body.text || "").trim();
            if (!email || !songId || !text) {
              writeJson(res, 400, { error: "Missing email, songId or text" });
              return;
            }
            const user = await findUserByEmail(email);
            if (!user) {
              writeJson(res, 404, { error: "Account not found" });
              return;
            }
            const songsCol = await getSongsCollection();
            const song = await songsCol.findOne({ id: songId });
            if (!song) {
              writeJson(res, 404, { error: "Song not found" });
              return;
            }
            writeJson(res, 201, await addComment({ userEmail: email, songId, text }));
          } catch (e) {
            writeJson(res, 400, { error: e?.message || "Invalid JSON" });
          }
        });
        return;
      }

      if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/artwork/")) {
        (async () => {
          const id = pathname.split("/").pop();
          try {
            const { artworkBucket: wBucket } = await ensureBuckets();
            const oid = new ObjectId(String(id));
            const files = await wBucket.find({ _id: oid }).toArray();
            if (!files.length) {
              res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Not Found");
              return;
            }
            const ct = files[0]?.contentType || "image/jpeg";
            if (req.method === "HEAD") {
              res.writeHead(200, { "Content-Type": ct, "X-Content-Type-Options": "nosniff" });
              res.end();
              return;
            }
            res.writeHead(200, { "Content-Type": ct, "X-Content-Type-Options": "nosniff" });
            const dl = wBucket.openDownloadStream(oid);
            dl.on("error", () => {
              if (res.headersSent) {
                res.destroy();
                return;
              }
              res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Not Found");
            });
            dl.pipe(res);
          } catch {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not Found");
          }
        })();
        return;
      }

      if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/audio/")) {
        (async () => {
          const id = pathname.split("/").pop();
          try {
            const { audioBucket: aBucket } = await ensureBuckets();
            const oid = new ObjectId(String(id));
            const files = await aBucket.find({ _id: oid }).toArray();
            if (!files.length) {
              res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Not Found");
              return;
            }
            const ct = files[0]?.contentType || "audio/mpeg";
            const fileLength = files[0]?.length || undefined;
            // Token-gating: songs on sale stream in full only with a signed link
            // from /api/nft/stream/:songId; everyone else gets a 30 s preview.
            const access = await nft.audioAccess(req, String(id));
            const length = access.full
              ? fileLength
              : Math.min(fileLength || Infinity, access.previewBytes(fileLength)) || undefined;
            if (!access.full) res.setHeader("Cache-Control", "no-store");
            const range = req.headers.range;
            if (req.method === "HEAD") {
              res.writeHead(200, {
                "Content-Type": ct,
                ...(length ? { "Content-Length": length } : {}),
                "Accept-Ranges": "bytes",
                "X-Content-Type-Options": "nosniff",
              });
              res.end();
              return;
            }
            if (typeof range === "string" && range.startsWith("bytes=") && length) {
              const [startStr, endStr] = range.replace("bytes=", "").split("-");
              const start = Math.max(0, parseInt(startStr || "0", 10));
              const end = Math.min(length - 1, endStr ? parseInt(endStr, 10) : length - 1);
              if (!(start <= end)) {
                res.writeHead(416, { "Content-Range": `bytes */${length}` });
                res.end();
                return;
              }
              const chunkSize = end - start + 1;
              res.writeHead(206, {
                "Content-Type": ct,
                "Content-Length": chunkSize,
                "Content-Range": `bytes ${start}-${end}/${length}`,
                "Accept-Ranges": "bytes",
                "X-Content-Type-Options": "nosniff",
              });
              await pipeGridFsRange(mongoClient.db(mediaDbName).collection("audio.chunks"), files[0], start, end + 1, res);
              return;
            }
            res.writeHead(200, {
              "Content-Type": ct,
              ...(length ? { "Content-Length": length } : {}),
              "Accept-Ranges": "bytes",
              "X-Content-Type-Options": "nosniff",
            });
            await pipeGridFsRange(mongoClient.db(mediaDbName).collection("audio.chunks"), files[0], 0, length || fileLength, res);
          } catch {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not Found");
          }
        })();
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        writeText(res, 405, "Method Not Allowed");
        return;
      }

      if (!fs.existsSync(distDir) || !fs.existsSync(indexHtmlPath)) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Server is initializing. Try again in a moment.");
        return;
      }

      const resolved = safeResolve(distDir, pathname);
      if (!resolved) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad Request");
        return;
      }

      let filePath = resolved;
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }

      const sendFile = (finalPath) => {
        const stream = fs.createReadStream(finalPath);
        stream.on("error", () => {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Internal Server Error");
        });

        res.writeHead(200, {
          "Content-Type": getContentType(finalPath),
          "X-Content-Type-Options": "nosniff",
        });

        if (req.method === "HEAD") {
          res.end();
          stream.destroy();
          return;
        }

        stream.pipe(res);
      };

      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        sendFile(filePath);
        return;
      }

      if (fs.existsSync(publicDir)) {
        const publicResolved = safeResolve(publicDir, pathname);
        if (publicResolved && fs.existsSync(publicResolved) && fs.statSync(publicResolved).isFile()) {
          sendFile(publicResolved);
          return;
        }
      }

      if (hasHtmlAcceptHeader(req)) {
        sendFile(indexHtmlPath);
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
    } catch {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Server Error");
    }
}

export function createAppServer() {
  return http.createServer(handleRequest);
}

export function start({ port } = {}) {
  const server = createAppServer();
  const envPort = process.env.PORT ? Number(process.env.PORT) : undefined;
  const listenPort = port ?? envPort ?? 3003;
  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") {
      console.error(
        `Port ${listenPort} is already in use. If another server.js is running, stop it first.`,
      );
      process.exit(1);
    }
    console.error("Server error:", err);
    process.exit(1);
  });
  ensureBuilt()
    .catch((e) => {
      console.error("Build failed:", e?.message || e);
      process.exit(1);
    })
    .then(() => {
      server.listen(listenPort, () => {
    const address = server.address();
    if (address && typeof address === "object") {
      console.log(`Server running on http://localhost:${address.port}`);
    }
      });
    });
  return server;
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
if (isMain) start();
