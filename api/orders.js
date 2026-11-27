import { q, json, readJson, isUuid } from "../lib/util.js";

// Creates a pending order (prices and stock come from the DB, never the client) and a Grow payment page.
export async function POST(request) {
  const env = process.env;
  const body = await readJson(request);
  if (!body) return json({ error: "bad_json" }, 400);

  const c = body.customer ?? {};
  const name = String(c.name ?? "").trim();
  const phone = String(c.phone ?? "").replace(/[^0-9]/g, "");
  const email = String(c.email ?? "").trim();
  const method = body.shipping_method === "pickup" ? "pickup" : "delivery";
  if (name.split(/\s+/).length < 2) return json({ error: "invalid_name", message: "נא למלא שם פרטי ושם משפחה" }, 400);
  if (!/^05\d{8}$/.test(phone)) return json({ error: "invalid_phone", message: "נא להזין טלפון נייד תקין" }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "invalid_email", message: "אימייל לא תקין" }, 400);
  if (method === "delivery" && (!String(c.city ?? "").trim() || !String(c.street ?? "").trim()))
    return json({ error: "invalid_address", message: "נא למלא עיר ורחוב" }, 400);

  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 50) return json({ error: "empty_cart" }, 400);
  const qty = new Map();
  for (const i of items) {
    if (!isUuid(i?.product_id) || !Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 99) return json({ error: "bad_items" }, 400);
    qty.set(i.product_id, (qty.get(i.product_id) ?? 0) + i.quantity);
  }

  const prods = await q("select * from products where is_active and id = any($1::uuid[])", [[...qty.keys()]]);
  const byId = new Map(prods.map((p) => [p.id, p]));
  const lines = [];
  let subtotal = 0;
  for (const [pid, n] of qty) {
    const p = byId.get(pid);
    if (!p) return json({ error: "product_unavailable", message: "אחד המוצרים כבר לא זמין" }, 409);
    if (p.stock_status === "out_of_stock" || (p.stock_qty != null && p.stock_qty < n))
      return json({ error: "out_of_stock", message: `"${p.name}" אזל מהמלאי` }, 409);
    const unit = Number(p.sale_price ?? p.price);
    subtotal += unit * n;
    lines.push({ product_id: p.id, name: p.name, sku: p.sku, image: p.images?.[0] ?? null, unit_price: unit, quantity: n });
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const [cfgRow] = await q("select value from site_settings where key='shipping'");
  const cfg = cfgRow?.value ?? { delivery_fee: 35, free_over: 300 };
  const shipping = method === "pickup" ? 0 : subtotal >= Number(cfg.free_over ?? 1e9) ? 0 : Number(cfg.delivery_fee ?? 0);
  const total = Math.round((subtotal + shipping) * 100) / 100;

  // Order and items in one statement, so they are created atomically.
  const [order] = await q(`
    with o as (
      insert into orders (customer_name,customer_phone,customer_email,shipping_method,shipping_city,shipping_street,
                          shipping_house,shipping_apartment,shipping_zip,notes,subtotal,shipping_total,total)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id, order_number),
    i as (
      insert into order_items (order_id,product_id,name,sku,image,unit_price,quantity)
      select o.id, x.product_id, x.name, x.sku, x.image, x.unit_price, x.quantity
        from o, jsonb_to_recordset($14::jsonb) as x(product_id uuid, name text, sku text, image text, unit_price numeric, quantity int))
    select id, order_number from o`,
    [name, phone, email, method === "pickup" ? "איסוף עצמי" : "משלוח", c.city ?? null, c.street ?? null, c.house ?? null,
     c.apartment ?? null, c.zip ?? null, body.notes ? String(body.notes).slice(0, 1000) : null, subtotal, shipping, total, JSON.stringify(lines)]);

  const base = env.GROW_API_BASE || "https://sandbox.meshulam.co.il";
  const site = (env.SITE_URL || new URL(request.url).origin).replace(/\/$/, "");
  const fd = new FormData();
  fd.set("pageCode", env.GROW_PAGE_CODE ?? "");
  fd.set("userId", env.GROW_USER_ID ?? "");
  fd.set("sum", total.toFixed(2));
  fd.set("successUrl", `${site}/thank-you/?order=${order.order_number}`);
  fd.set("cancelUrl", `${site}/?payment=cancelled`);
  fd.set("description", `הזמנה ${order.order_number}`);
  fd.set("pageField[fullName]", name);
  fd.set("pageField[phone]", phone);
  fd.set("pageField[email]", email);
  fd.set("cField1", order.id);
  fd.set("notifyUrl", `${site}/api/grow-notify`);

  let gj;
  try {
    const r = await fetch(`${base}/api/light/server/1.0/createPaymentProcess`, { method: "POST", body: fd });
    gj = await r.json();
  } catch (e) {
    console.error("grow request failed", e);
    return json({ error: "payment_unavailable", message: "שירות התשלום אינו זמין כרגע" }, 502);
  }
  const url = gj?.data?.url;
  if (!url) {
    console.error("grow bad response", JSON.stringify(gj));
    return json({ error: "payment_unavailable", message: "לא ניתן ליצור דף תשלום" }, 502);
  }
  await q("update orders set grow_process_id=$2, grow_process_token=$3 where id=$1",
    [order.id, gj.data.processId != null ? String(gj.data.processId) : null, gj.data.processToken ?? null]);
  return json({ url, order_number: order.order_number });
}
