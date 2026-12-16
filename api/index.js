import { MongoClient, ObjectId, GridFSBucket } from "mongodb";
import crypto from "node:crypto";
import Busboy from "busboy";
import fs from "node:fs";
import { authEmailFrom, createNft, issueAuthToken } from "../lib/nft.js";
import { pipeGridFsRange } from "../lib/gridfsStream.js";
import { createEmailVerification, mailConfigured, publicBaseUrl, verificationRequired } from "../lib/emailVerification.js";

export const runtime = "nodejs";
export const config = {
  api: {
    bodyParser: false,
  },
};

const defaultDbName = process.env.MONGODB_DB || "sc22";

let mongoClient;
let mongoConnecting;
let usersCollection;
let songsCollection;
let audioBucket;
let artworkBucket;

// #region debug-point E:debug-report-helper
function dbgReport(hypothesisId, location, msg, data) {
  let url = "http://127.0.0.1:7777/event";
  let sessionId = "vercel-mongo-ssl";
  try {
    const envText = fs.readFileSync(".dbg/vercel-mongo-ssl.env", "utf8");
    url =
      envText.match(/DEBUG_SERVER_URL=(.+)/)?.[1]?.trim() || url;
    sessionId =
      envText.match(/DEBUG_SESSION_ID=(.+)/)?.[1]?.trim() || sessionId;
  } catch {}
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId,
      runId: "pre-fix",
      hypothesisId,
      location,
      msg,
      data,
      ts: Date.now(),
    }),
  }).catch(() => {});
}
// #endregion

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
  // #region debug-point A:env-resolution
  dbgReport("A", "api/[...route].js:getMongoUri", "[DEBUG] Mongo env resolution", {
    hasMongoUri: Boolean(process.env.MONGODB_URI),
    hasMongoUriAlt: Boolean(process.env.MONGO_URI),
    hasMongoUrl: Boolean(process.env.MONGO_URL),
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL),
    hasViteMongoUri: Boolean(process.env.VITE_MONGODB_URI),
    selectedPrefix:
      typeof found === "string" ? found.slice(0, 18) : null,
  });
  // #endregion
  if (!found) throw new Error("MONGODB_URI not set (add it in Vercel → Settings → Environment Variables, then redeploy)");
  return found.trim();
}

async function getMongoClient() {
  const uri = getMongoUri();
  // #region debug-point B:mongo-connect-start
  dbgReport("B", "api/[...route].js:getMongoClient", "[DEBUG] Mongo connect start", {
    dbName: defaultDbName,
    uriPrefix: uri.slice(0, 24),
    hasQuery: uri.includes("?"),
  });
  // #endregion
  if (!mongoClient) mongoClient = new MongoClient(uri);
  if (!mongoConnecting) mongoConnecting = mongoClient.connect();
  try {
    await mongoConnecting;
  } catch (error) {
    // #region debug-point C:mongo-connect-error
    dbgReport("C", "api/[...route].js:getMongoClient", "[DEBUG] Mongo connect error", {
      name: error?.name || null,
      code: error?.code || null,
      message: error?.message || String(error),
      causeName: error?.cause?.name || null,
      causeMessage: error?.cause?.message || null,
    });
    // #endregion
    throw error;
  }
  // #region debug-point D:mongo-connect-success
  dbgReport("D", "api/[...route].js:getMongoClient", "[DEBUG] Mongo connect success", {
    dbName: defaultDbName,
  });
  // #endregion
  return mongoClient;
}

const nft = createNft({
  getDb: async () => (await getMongoClient()).db(defaultDbName),
  verifyPassword,
});
const emailVerification = createEmailVerification({ getUsersCollection: () => getUsersCollection() });

async function getUsersCollection() {
  if (usersCollection) return usersCollection;
  const client = await getMongoClient();
  const db = client.db(defaultDbName);
  usersCollection = db.collection("users");
  await usersCollection.createIndex({ email: 1 }, { unique: true });
  return usersCollection;
}

async function getSongsCollection() {
  if (songsCollection) return songsCollection;
  const client = await getMongoClient();
  const db = client.db(defaultDbName);
  songsCollection = db.collection("songs");
  await songsCollection.createIndex({ ownerEmail: 1, createdAt: 1 });
  return songsCollection;
}

async function ensureBuckets() {
  if (audioBucket && artworkBucket) return { audioBucket, artworkBucket };
  const client = await getMongoClient();
  const db = client.db(defaultDbName);
  audioBucket = new GridFSBucket(db, { bucketName: "audio" });
  artworkBucket = new GridFSBucket(db, { bucketName: "artwork" });
  return { audioBucket, artworkBucket };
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

async function findUserByEmail(email) {
  const col = await getUsersCollection();
  return col.findOne({ email: String(email).trim().toLowerCase() });
}

async function registerUser({ email, name, password }) {
  const col = await getUsersCollection();
  const now = new Date();
  const doc = {
    id: crypto.randomUUID(),
    email: String(email).trim().toLowerCase(),
    name: String(name || "").trim(),
    password: await passwordHash(password),
    wallet_address: random9Digit(),
    ...(verificationRequired() ? { emailVerified: false } : {}),
    createdAt: now.toISOString(),
  };
  await col.insertOne(doc);
  return doc;
}

async function enrichSongs(songDocs) {
  const emails = [
    ...new Set(
      songDocs
        .map((song) => String(song.ownerEmail || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const usersCol = await getUsersCollection();
  const users = await usersCol
    .find({ email: { $in: emails } }, { projection: { email: 1, name: 1, createdAt: 1 } })
    .toArray();
  const usersByEmail = new Map(
    users.map((user) => [String(user.email).trim().toLowerCase(), user]),
  );
  const enriched = songDocs.map((song) => {
    const ownerEmail = String(song.ownerEmail || "").trim().toLowerCase();
    const owner = usersByEmail.get(ownerEmail);
    return {
      ...song,
      ownerName:
        owner && typeof owner.name === "string" && owner.name.trim()
          ? owner.name.trim()
          : ownerEmail.split("@")[0] || "User",
      ownerCreatedAt: owner?.createdAt || null,
    };
  });
  return nft.enrichSongsWithEditions(enriched);
}

async function readJsonBody(req) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    req.on("data", (c) => chunks.push(c));
    req.on("end", resolve);
    req.on("error", reject);
  });
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function parseSongUpload(req) {
  const bb = Busboy({ headers: req.headers });
  const fields = { title: "", description: "", email: "", tags: "", durationSec: "", pricePln: "", maxSupply: "", royaltyBps: "", priceEth: "", acceptTerms: "", releaseType: "" };
  const uploads = [];
  let artworkId = null;
  let audioId = null;
  // Album uploads: track_<n>_title / track_<n>_duration fields and track_<n>_audio files.
  const trackInfo = new Map();
  const trackSlot = (n) => {
    if (!trackInfo.has(n)) trackInfo.set(n, { title: "", durationSec: "", audioFileId: null });
    return trackInfo.get(n);
  };

  const done = new Promise((resolve, reject) => {
    bb.on("field", (name, val) => {
      if (name in fields) fields[name] = String(val || "").trim();
      const m = /^track_(\d{1,2})_(title|duration)$/.exec(name);
      if (m) trackSlot(Number(m[1]))[m[2] === "title" ? "title" : "durationSec"] = String(val || "").trim();
    });

    bb.on("file", (name, file, info) => {
      const task = (async () => {
        const { filename, mimeType } = info;
        const { audioBucket: aBucket, artworkBucket: wBucket } = await ensureBuckets();
        const trackMatch = /^track_(\d{1,2})_audio$/.exec(name);
        if (name !== "artwork" && name !== "audio" && !trackMatch) {
          file.resume();
          return;
        }
        const bucket = name === "artwork" ? wBucket : aBucket;
        const fallbackName = name === "artwork" ? "artwork" : "audio";
        const fallbackType = name === "artwork" ? "image/jpeg" : "audio/mpeg";
        const upload = bucket.openUploadStream(filename || fallbackName, {
          contentType: mimeType || fallbackType,
        });
        await new Promise((res, rej) => {
          upload.on("finish", res);
          upload.on("error", rej);
          file.on("error", rej);
          file.pipe(upload);
        });
        if (name === "artwork") artworkId = upload.id;
        if (name === "audio") audioId = upload.id;
        if (trackMatch) trackSlot(Number(trackMatch[1])).audioFileId = String(upload.id);
      })();
      uploads.push(task);
    });

    bb.on("error", reject);
    bb.on("finish", async () => {
      try {
        await Promise.all(uploads);
        resolve({
          fields,
          artworkId: artworkId ? String(artworkId) : null,
          audioId: audioId ? String(audioId) : null,
          tracks: [...trackInfo.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t),
        });
      } catch (e) {
        reject(e);
      }
    });
  });

  req.pipe(bb);
  return done;
}

async function streamArtwork(req, res, id) {
  try {
    const { artworkBucket: bucket } = await ensureBuckets();
    const oid = new ObjectId(String(id));
    const files = await bucket.find({ _id: oid }).toArray();
    const ct = files[0]?.contentType || "image/jpeg";
    if (req.method === "HEAD") {
      res.writeHead(200, { "Content-Type": ct, "X-Content-Type-Options": "nosniff" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": ct, "X-Content-Type-Options": "nosniff" });
    const dl = bucket.openDownloadStream(oid);
    dl.on("error", () => writeText(res, 404, "Not Found"));
    dl.pipe(res);
  } catch {
    writeText(res, 404, "Not Found");
  }
}

async function streamAudio(req, res, id) {
  try {
    const { audioBucket: bucket } = await ensureBuckets();
    const oid = new ObjectId(String(id));
    const files = await bucket.find({ _id: oid }).toArray();
    const ct = files[0]?.contentType || "audio/mpeg";
    const fileLength = files[0]?.length || undefined;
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
      await pipeGridFsRange((await getMongoClient()).db(defaultDbName).collection("audio.chunks"), files[0], start, end + 1, res);
      return;
    }

    res.writeHead(200, {
      "Content-Type": ct,
      ...(length ? { "Content-Length": length } : {}),
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeGridFsRange((await getMongoClient()).db(defaultDbName).collection("audio.chunks"), files[0], 0, length || fileLength, res);
  } catch {
    writeText(res, 404, "Not Found");
  }
}

export default async function handler(req, res) {
  const url = new URL(req.url ?? "/", "http://localhost");
  // vercel.json sends every /api/... address here as /api?__path=/api/...; restore it so
  // the routes below (and the NFT module, which reads req.url) see the original address.
  const rewritten = url.searchParams.get("__path");
  if (rewritten && rewritten.startsWith("/api")) {
    url.searchParams.delete("__path");
    url.pathname = rewritten;
    req.url = url.pathname + url.search;
  }
  const pathname = url.pathname;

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
    await nft.handle(req, res, url);
    return;
  }

  try {
    if (req.method === "POST" && pathname === "/api/register") {
      try {
        const body = await readJsonBody(req);
        const email = String(body.email || "").trim();
        const name = String(body.name || "").trim();
        const password = String(body.password || "");
        if (!email || !name || !password) {
          writeJson(res, 400, { error: "Missing fields" });
          return;
        }
        const exists = await findUserByEmail(email);
        if (exists) {
          writeJson(res, 409, { error: "Account exists" });
          return;
        }
        const mustVerify = verificationRequired();
        if (mustVerify && !mailConfigured()) {
          writeJson(res, 503, { error: "Email sending is not configured on the server." });
          return;
        }
        const doc = await registerUser({ email, name, password });
        const withWallet = body?.ownWallet === true
          ? await nft.markSelfCustody(doc.email)
          : await nft.ensureWallet(doc.email);
        if (!mustVerify) {
          writeJson(res, 201, {
            id: doc.id,
            email: doc.email,
            name: doc.name,
            wallet_address: doc.wallet_address,
            evmWallet: withWallet?.evmWallet || null,
            createdAt: doc.createdAt,
            token: issueAuthToken(doc.email),
          });
          return;
        }
        // No session yet: the account works only after the emailed link is clicked.
        let sendError = "";
        try {
          await emailVerification.sendVerification(doc, publicBaseUrl(req));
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
        });
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if (req.method === "GET" && pathname === "/api/verify-email") {
      try {
        await emailVerification.handleVerifyLink(req, res, url);
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/resend-verification") {
      try {
        const body = await readJsonBody(req);
        await emailVerification.resend(body.email, publicBaseUrl(req));
        writeJson(res, 200, { ok: true });
      } catch (e) {
        writeJson(res, e?.status || 500, { error: e?.message || "Server error", code: e?.code });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/avatar") {
      try {
        const body = await readJsonBody(req);
        const email = String(body.email || "").trim().toLowerCase();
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
        const users = await getUsersCollection();
        const result = await users.findOneAndUpdate({ email }, { $set: { avatarUrl } }, { returnDocument: "after" });
        if (!result) {
          writeJson(res, 404, { error: "Account not found" });
          return;
        }
        writeJson(res, 200, { email, avatarUrl: result.avatarUrl || "" });
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/login") {
      try {
        const body = await readJsonBody(req);
        const email = String(body.email || "").trim();
        const password = String(body.password || "");
        if (!email || !password) {
          writeJson(res, 400, { error: "Missing fields" });
          return;
        }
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
          wallet_address: user.wallet_address,
          evmWallet: (await nft.ensureWallet(user.email))?.evmWallet || null,
          createdAt: user.createdAt,
          token: issueAuthToken(user.email),
        });
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if (req.method === "POST" && (pathname === "/api/songs" || pathname === "/api/songs/")) {
      try {
        const upload = await parseSongUpload(req);
        const email = upload.fields.email.trim().toLowerCase();
        if (!email || !upload.fields.title) {
          writeJson(res, 400, { error: "Missing email or title" });
          return;
        }
        const discardUploads = async () => {
          const { audioBucket: aBucket, artworkBucket: wBucket } = await ensureBuckets();
          if (upload.audioId) await aBucket.delete(new ObjectId(String(upload.audioId))).catch(() => {});
          for (const t of upload.tracks) {
            if (t.audioFileId) await aBucket.delete(new ObjectId(String(t.audioFileId))).catch(() => {});
          }
          if (upload.artworkId) await wBucket.delete(new ObjectId(String(upload.artworkId))).catch(() => {});
        };
        const user = await findUserByEmail(email);
        if (!user) {
          await discardUploads();
          writeJson(res, 404, { error: "Account not found" });
          return;
        }
        // Every song is released as an NFT edition: price and copies are required.
        const releaseTerms = {
          pricePln: upload.fields.pricePln,
          maxSupply: upload.fields.maxSupply,
          royaltyBps: upload.fields.royaltyBps || 500,
          priceEth: upload.fields.priceEth,
          acceptTerms: upload.fields.acceptTerms === "true",
        };
        if (upload.fields.releaseType === "album") {
          // One NFT for the whole album; every track becomes a song of it.
          try {
            const album = await nft.publishAlbumUpload(req, {
              email,
              title: upload.fields.title,
              description: upload.fields.description || "",
              tags: upload.fields.tags
                .split(/[,\s]+/)
                .map((t) => t.replace(/^#+/, "").toLowerCase().replace(/[^a-z0-9_]/g, ""))
                .filter((t) => t && t.length <= 30)
                .filter((t, i, all) => all.indexOf(t) === i)
                .slice(0, 10),
              artworkFileId: upload.artworkId,
              tracks: upload.tracks,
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
        const doc = {
          id: crypto.randomUUID(),
          ownerEmail: email,
          title: upload.fields.title,
          description: upload.fields.description || "",
          durationSec: Math.max(0, Math.round(Number(upload.fields.durationSec) || 0)) || null,
          artworkFileId: upload.artworkId,
          audioFileId: upload.audioId,
          createdAt: new Date().toISOString(),
        };
        await col.insertOne(doc);
        let release;
        try {
          release = await nft.publishSongRelease(req, { email, songId: doc.id, ...releaseTerms });
        } catch (e) {
          await col.deleteOne({ id: doc.id });
          await nft.assertSongDeletable(doc.id).catch(() => {});
          await discardUploads();
          writeJson(res, e?.status || 502, { error: e?.message || "Could not publish the NFT release" });
          return;
        }
        writeJson(res, 201, { ...doc, release });
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if (req.method === "GET" && pathname === "/api/feed") {
      try {
        const col = await getSongsCollection();
        const list = await col.find({}).sort({ createdAt: -1 }).toArray();
        writeJson(res, 200, await enrichSongs(list));
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if (req.method === "GET" && pathname.startsWith("/api/songs")) {
      const email = url.searchParams.get("email") || "";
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
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if (req.method === "GET" && pathname === "/api/user") {
      const email = url.searchParams.get("email") || "";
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
          .find({ ownerEmail: String(email).trim().toLowerCase() })
          .sort({ createdAt: -1 })
          .limit(100)
          .toArray();
        writeJson(res, 200, {
          email: user.email,
          name: user.name,
          createdAt: user.createdAt,
          wallet_address: user.wallet_address,
          songs: await enrichSongs(songs),
        });
        return;
      } catch (e) {
        writeJson(res, 500, { error: e?.message || "Server error" });
        return;
      }
    }

    if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/artwork/")) {
      await streamArtwork(req, res, pathname.split("/").pop());
      return;
    }

    if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/audio/")) {
      await streamAudio(req, res, pathname.split("/").pop());
      return;
    }

    writeText(res, 404, "Not Found");
  } catch (e) {
    writeJson(res, 500, { error: e?.message || "Server error" });
  }
}
