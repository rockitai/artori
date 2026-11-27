import { neon, Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import crypto from "node:crypto";

const env = process.env;
let _sql;
const dbUrl = () => env.DATABASE_URL || env.POSTGRES_URL || env.STORAGE_URL;
const sql = () => (_sql ??= neon(dbUrl()));
export const q = (text, params = []) => sql().query(text, params);

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });

export async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

export const isUuid = (s) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---- Admin session: signed, HttpOnly cookie (no user table; one shared admin password) ----
const COOKIE = "artori_admin";
const TTL = 60 * 60 * 24 * 7;
// Signing key: SESSION_SECRET if set, otherwise derived from the (secret) DB URL + admin password,
// so changing the admin password also logs out every existing session.
const sessionKey = () => env.SESSION_SECRET || crypto.createHash("sha256").update("artori-session|" + dbUrl() + "|" + env.ADMIN_PASSWORD).digest();
const sign = (data) => crypto.createHmac("sha256", sessionKey()).update(data).digest("base64url");

export function sessionCookie() {
  const exp = Math.floor(Date.now() / 1000) + TTL;
  return `${COOKIE}=${exp}.${sign("admin." + exp)}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${TTL}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function isAdmin(request) {
  if (!env.ADMIN_PASSWORD || !dbUrl()) return false;
  const m = (request.headers.get("cookie") || "").match(/(?:^|;\s*)artori_admin=([^;]+)/);
  if (!m) return false;
  const [exp, sig] = m[1].split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, sign("admin." + exp));
}

// Runs a multi-statement SQL script (schema / seed) over a pooled connection.
export async function runScript(text) {
  neonConfig.webSocketConstructor ??= globalThis.WebSocket ?? ws;
  const pool = new Pool({ connectionString: dbUrl() });
  try { await pool.query(text); } finally { await pool.end(); }
}
