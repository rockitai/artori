import { neon } from "@neondatabase/serverless";
import crypto from "node:crypto";

const env = process.env;
let _sql;
const sql = () => (_sql ??= neon(env.DATABASE_URL));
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
const sign = (data) => crypto.createHmac("sha256", env.SESSION_SECRET).update(data).digest("base64url");

export function sessionCookie() {
  const exp = Math.floor(Date.now() / 1000) + TTL;
  return `${COOKIE}=${exp}.${sign("admin." + exp)}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${TTL}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function isAdmin(request) {
  if (!env.SESSION_SECRET) return false;
  const m = (request.headers.get("cookie") || "").match(/(?:^|;\s*)artori_admin=([^;]+)/);
  if (!m) return false;
  const [exp, sig] = m[1].split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, sign("admin." + exp));
}
