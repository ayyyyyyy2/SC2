// Vercel entry point. vercel.json sends every /api/... address here as
// /api?__path=/api/...; restore the original address and hand the request to the same
// handler the local server uses (server.js), so the live site runs identical code.
import { handleRequest } from "../server.js";

export const config = { api: { bodyParser: false } };

export default function handler(req, res) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const rewritten = url.searchParams.get("__path");
  if (rewritten && rewritten.startsWith("/api")) {
    url.searchParams.delete("__path");
    req.url = rewritten + url.search;
  }
  return handleRequest(req, res);
}
