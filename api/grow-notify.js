import { q, json, isUuid } from "../lib/util.js";

// Grow server-to-server callback. Grow documents no signature, so we verify by order id,
// the processToken stored at creation, and the exact sum.
function nest(flat) {
  const out = {};
  for (const [k, v] of Object.entries(flat)) {
    const parts = k.replace(/\]/g, "").split("[");
    let o = out;
    parts.forEach((p, i) => { if (i === parts.length - 1) o[p] = v; else o = o[p] ??= {}; });
  }
  return out;
}

export async function POST(request) {
  const env = process.env;
  const ok = () => json({ ok: true });
  let payload;
  try {
    if ((request.headers.get("content-type") || "").includes("json")) payload = await request.json();
    else { const flat = {}; (await request.formData()).forEach((v, k) => { flat[k] = String(v); }); payload = nest(flat); }
  } catch (e) { console.error("unparseable callback", e); return ok(); }

  const d = payload?.data ?? payload ?? {};
  console.log("grow callback", JSON.stringify(payload));
  const orderId = d?.customFields?.cField1 ?? d?.cField1;
  const transactionId = String(d?.transactionId ?? "");
  if (!isUuid(orderId) || !transactionId) return ok();

  const [order] = await q("select * from orders where id=$1", [orderId]);
  if (!order) return ok();
  if (order.grow_process_token && String(d?.processToken ?? "") !== order.grow_process_token) { console.error("token mismatch", order.order_number); return ok(); }
  if (Math.abs(Number(d?.sum) - Number(order.total)) > 0.01) { console.error("sum mismatch", order.order_number); return ok(); }

  if (String(d?.statusCode ?? "") === "2") await q("select mark_order_paid($1,$2)", [order.id, transactionId]);
  else await q("update orders set payment_status='failed' where id=$1 and payment_status<>'paid'", [order.id]);

  try { // acknowledgement to Grow (best effort; the payment is processed either way)
    const fd = new FormData();
    fd.set("pageCode", env.GROW_PAGE_CODE ?? "");
    fd.set("transactionId", transactionId);
    for (const k of ["transactionToken", "processId", "processToken"]) if (d?.[k]) fd.set(k, String(d[k]));
    await fetch(`${env.GROW_API_BASE || "https://sandbox.meshulam.co.il"}/api/light/server/1.0/approveTransaction`, { method: "POST", body: fd });
  } catch (e) { console.error("approveTransaction failed", e); }
  return ok();
}
