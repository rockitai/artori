import { put } from "@vercel/blob";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { q, json, readJson, isUuid, safeEqual, isAdmin, sessionCookie, clearCookie, runScript } from "../lib/util.js";

// Admin API. One endpoint, routed by ?r=. Everything except login requires the signed session cookie.
const ORDER_ST = ["pending", "paid", "processing", "shipped", "completed", "cancelled", "refunded"];
const PAY_ST = ["unpaid", "paid", "failed", "refunded"];
const STOCK_ST = ["in_stock", "out_of_stock", "on_backorder"];

const slugify = (s) => (String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item") + "-" + Math.random().toString(36).slice(2, 7);
const num = (v) => (v === "" || v == null ? null : Number(v));

function productRow(b) {
  const price = Number(b.price), sale = num(b.sale_price), qty = num(b.stock_qty);
  if (!String(b.name ?? "").trim()) throw "חסר שם";
  if (!(price >= 0)) throw "מחיר לא תקין";
  if (sale != null && !(sale >= 0)) throw "מחיר מבצע לא תקין";
  if (qty != null && !(Number.isInteger(qty) && qty >= 0)) throw "כמות לא תקינה";
  if (b.category_id && !isUuid(b.category_id)) throw "קטגוריה לא תקינה";
  return [String(b.name).trim(), b.category_id || null, b.sku || null, price, sale, STOCK_ST.includes(b.stock_status) ? b.stock_status : "in_stock",
    qty, b.description || null, (Array.isArray(b.images) ? b.images : []).map(String), !!b.is_active, !!b.is_featured, parseInt(b.sort_order, 10) || 0];
}
function categoryRow(b) {
  if (!String(b.name ?? "").trim()) throw "חסר שם";
  if (b.parent_id && !isUuid(b.parent_id)) throw "קטגוריית אב לא תקינה";
  return [String(b.name).trim(), b.parent_id || null, parseInt(b.sort_order, 10) || 0, !!b.is_active];
}

async function handle(request) {
  const url = new URL(request.url);
  const r = url.searchParams.get("r");
  const id = url.searchParams.get("id");
  const m = request.method;

  if (r === "login" && m === "POST") {
    const b = await readJson(request);
    const pw = process.env.ADMIN_PASSWORD;
    if (!pw) return json({ error: "not_configured", message: "ADMIN_PASSWORD לא מוגדר" }, 500);
    if (!b || !safeEqual(b.password ?? "", pw)) { await new Promise((s) => setTimeout(s, 800)); return json({ error: "bad_password" }, 401); }
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie() });
  }
  if (r === "logout") return json({ ok: true }, 200, { "Set-Cookie": clearCookie() });

  if (!isAdmin(request)) return json({ error: "unauthorized" }, 401);
  if (id && !isUuid(id)) return json({ error: "bad_id" }, 400);
  // Mutations must be JSON (or multipart for uploads): blocks plain cross-site form posts.
  const ct = request.headers.get("content-type") || "";
  if (m !== "GET" && r !== "upload" && m !== "DELETE" && !ct.includes("application/json")) return json({ error: "bad_content_type" }, 415);

  if (r === "me") return json({ ok: true });

  // One-time (idempotent) DB setup: schema + seed files bundled from /db.
  if (r === "setup" && m === "POST") {
    const dir = path.join(process.cwd(), "db");
    const files = ["schema.sql", "seed_1_categories.sql", "seed_2_products_1.sql", "seed_3_products_2.sql", "seed_4_products_3.sql", "seed_5_products_4.sql"];
    for (const f of files) await runScript(await readFile(path.join(dir, f), "utf8"));
    const [c] = await q("select (select count(*) from categories)::int as categories, (select count(*) from products)::int as products");
    return json({ ok: true, ...c });
  }

  if (r === "data" && m === "GET") {
    const [categories, products, orders] = await Promise.all([
      q("select * from categories order by sort_order, name"),
      q("select * from products order by sort_order, created_at desc"),
      q(`select o.*, coalesce((select json_agg(i order by i.name) from order_items i where i.order_id=o.id),'[]') as order_items
           from orders o order by o.created_at desc limit 1000`),
    ]);
    return json({ categories, products, orders });
  }

  if (r === "product") {
    if (m === "DELETE") { await q("delete from products where id=$1", [id]); return json({ ok: true }); }
    const b = await readJson(request) ?? {};
    let row; try { row = productRow(b); } catch (e) { return json({ error: "invalid", message: e }, 400); }
    const cols = "name,category_id,sku,price,sale_price,stock_status,stock_qty,description,images,is_active,is_featured,sort_order";
    if (m === "POST") {
      const [p] = await q(`insert into products (${cols},slug) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`, [...row, slugify(row[0])]);
      return json(p);
    }
    if (m === "PUT") {
      const [p] = await q(`update products set (${cols}) = ($2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) where id=$1 returning *`, [id, ...row]);
      return p ? json(p) : json({ error: "not_found" }, 404);
    }
  }

  if (r === "category") {
    if (m === "DELETE") { await q("delete from categories where id=$1", [id]); return json({ ok: true }); }
    const b = await readJson(request) ?? {};
    let row; try { row = categoryRow(b); } catch (e) { return json({ error: "invalid", message: e }, 400); }
    if (m === "POST") {
      const [c] = await q("insert into categories (name,parent_id,sort_order,is_active,slug) values ($1,$2,$3,$4,$5) returning *", [...row, slugify(row[0])]);
      return json(c);
    }
    if (m === "PUT") {
      if (row[1] === id) return json({ error: "invalid", message: "קטגוריה לא יכולה להיות אב של עצמה" }, 400);
      const [c] = await q("update categories set (name,parent_id,sort_order,is_active) = ($2,$3,$4,$5) where id=$1 returning *", [id, ...row]);
      return c ? json(c) : json({ error: "not_found" }, 404);
    }
  }

  if (r === "order" && m === "PATCH") {
    const b = await readJson(request) ?? {};
    if (!ORDER_ST.includes(b.status) || !PAY_ST.includes(b.payment_status)) return json({ error: "invalid" }, 400);
    const [o] = await q("update orders set status=$2, payment_status=$3, admin_notes=$4 where id=$1 returning id",
      [id, b.status, b.payment_status, b.admin_notes ? String(b.admin_notes).slice(0, 5000) : null]);
    return o ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }

  if (r === "upload" && m === "POST") {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") return json({ error: "no_file" }, 400);
    if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(file.type)) return json({ error: "invalid", message: "רק קבצי תמונה" }, 400);
    if (file.size > 8 * 1024 * 1024) return json({ error: "invalid", message: "תמונה עד 8MB" }, 400);
    const ext = file.type.split("/")[1].replace("jpeg", "jpg");
    const blob = await put(`products/${Date.now()}.${ext}`, file, { access: "public", addRandomSuffix: true, contentType: file.type });
    return json({ url: blob.url });
  }

  return json({ error: "not_found" }, 404);
}

const run = (req) => handle(req).catch((e) => { console.error(e); return json({ error: "server_error" }, 500); });
export const GET = run, POST = run, PUT = run, PATCH = run, DELETE = run;
