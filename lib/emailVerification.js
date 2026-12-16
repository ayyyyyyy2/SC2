// Email verification (optional): with REQUIRE_EMAIL_VERIFICATION=true new accounts must click
// a link sent by email before they can log in. Off by default.
//
// Sending (first one configured wins):
//   SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASS, SMTP_SECURE ("true" for port 465)
//   RESEND_API_KEY            – https://resend.com HTTP API
//   MAIL_FROM                 – sender, e.g. "SC22 <no-reply@yourdomain.com>"
// Without either, links are printed to the server log (local development only;
// on Vercel / NODE_ENV=production registration is refused instead).
import crypto from "node:crypto";
import nodemailer from "nodemailer";

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;

export class VerificationError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Off unless REQUIRE_EMAIL_VERIFICATION=true: then new accounts must click the emailed link.
export function verificationRequired() {
  return String(process.env.REQUIRE_EMAIL_VERIFICATION || "").trim().toLowerCase() === "true";
}

export function mailConfigured() {
  return Boolean((process.env.SMTP_HOST || "").trim() || (process.env.RESEND_API_KEY || "").trim());
}

function isProduction() {
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}

let transport = null;
async function sendMail({ to, subject, text, html }) {
  const from = (process.env.MAIL_FROM || "").trim() || "SC22 <onboarding@resend.dev>";
  if ((process.env.SMTP_HOST || "").trim()) {
    transport ||= nodemailer.createTransport({
      host: process.env.SMTP_HOST.trim(),
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || "").toLowerCase() === "true" || Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } : undefined,
    });
    await transport.sendMail({ from, to, subject, text, html });
    return "smtp";
  }
  if ((process.env.RESEND_API_KEY || "").trim()) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    if (!res.ok) throw new Error(`Email provider error (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return "resend";
  }
  if (isProduction()) throw new VerificationError(503, "Email sending is not configured on the server.", "MAIL_NOT_CONFIGURED");
  console.warn(`[email] No SMTP_HOST / RESEND_API_KEY set – not sending. Message for ${to}:\n${text}\n`);
  return "log";
}

export function publicBaseUrl(req) {
  const explicit = (process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3003").split(",")[0].trim();
  return `${proto}://${host}`;
}

export function createEmailVerification({ getUsersCollection }) {
  // Accounts created before verification existed have no emailVerified field and stay valid.
  function isVerified(user) {
    if (!verificationRequired()) return true;
    return user?.emailVerified !== false;
  }

  async function sendVerification(user, baseUrl) {
    const users = await getUsersCollection();
    const token = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    await users.updateOne(
      { email: user.email },
      {
        $set: {
          emailVerified: false,
          emailVerifyTokenHash: hashToken(token),
          emailVerifyExpiresAt: new Date(now + TOKEN_TTL_MS).toISOString(),
          emailVerifySentAt: new Date(now).toISOString(),
        },
      },
    );
    const link = `${baseUrl}/api/verify-email?token=${encodeURIComponent(token)}`;
    const name = user.name || user.email.split("@")[0];
    const via = await sendMail({
      to: user.email,
      subject: "Confirm your email for SC22",
      text: `Hi ${name},\n\nConfirm your email address to finish creating your SC22 account:\n${link}\n\nThe link is valid for 24 hours. If you didn't sign up, ignore this email.`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1d1230">
  <h2 style="margin:0 0 12px">Confirm your email</h2>
  <p>Hi ${escapeHtml(name)}, click the button to finish creating your SC22 account.</p>
  <p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:linear-gradient(135deg,#f0a060,#b04fd8);color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700">Verify email</a></p>
  <p style="font-size:13px;color:#666">Or open this link: <br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
  <p style="font-size:13px;color:#666">The link is valid for 24 hours. If you didn't sign up, ignore this email.</p>
</div>`,
    });
    return { via, link: via === "log" ? link : undefined };
  }

  async function verifyToken(token) {
    const t = String(token || "").trim();
    if (!t) return null;
    const users = await getUsersCollection();
    const user = await users.findOneAndUpdate(
      { emailVerifyTokenHash: hashToken(t), emailVerifyExpiresAt: { $gt: new Date().toISOString() } },
      {
        $set: { emailVerified: true, emailVerifiedAt: new Date().toISOString() },
        $unset: { emailVerifyTokenHash: "", emailVerifyExpiresAt: "" },
      },
      { returnDocument: "after" },
    );
    return user || null;
  }

  // Always answers the same way so it can't be used to find out which emails have accounts.
  async function resend(email, baseUrl) {
    const users = await getUsersCollection();
    const user = await users.findOne({ email: String(email || "").trim().toLowerCase() });
    if (!user || isVerified(user)) return;
    const last = Date.parse(user.emailVerifySentAt || 0) || 0;
    if (Date.now() - last < RESEND_COOLDOWN_MS) {
      throw new VerificationError(429, "Wait a minute before requesting another email.", "RESEND_COOLDOWN");
    }
    await sendVerification(user, baseUrl);
  }

  // GET /api/verify-email?token=… → back to the app with ?verified=1 or ?verified=invalid
  async function handleVerifyLink(req, res, url) {
    const user = await verifyToken(url.searchParams.get("token"));
    const appBase = (process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "") || publicBaseUrl(req);
    const target = `${appBase}/?verified=${user ? "1" : "invalid"}${user ? `&email=${encodeURIComponent(user.email)}` : ""}`;
    res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
    res.end();
  }

  return { isVerified, sendVerification, verifyToken, resend, handleVerifyLink };
}
