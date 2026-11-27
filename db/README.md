# Artori store backend: Neon + Vercel

## Pieces
- `db/schema.sql`: tables (categories, products, orders, order_items, site_settings) and `mark_order_paid()`.
- `db/seed_*.sql`: 49 categories and 120 products from the original site. Run in numeric order. They are safe to re-run.
- `original/api/catalog.js`: `GET /api/catalog`, the public catalog.
- `original/api/orders.js`: `POST /api/orders`. Creates a pending order with server-side prices and stock, then returns a Grow payment URL.
- `original/api/grow-notify.js`: `POST /api/grow-notify`, the Grow payment callback. Marks the order paid and decrements stock.
- `original/api/admin.js`: the admin API (password login, products, categories, orders, image upload).
- `original/admin/`: the admin UI at `/admin/`.

## Setup (once)
1. Vercel → project → Storage → Connect **Neon** (Marketplace). This sets `DATABASE_URL`.
2. In the Neon SQL editor, run `db/schema.sql`, then the `db/seed_*.sql` files in order.
3. Vercel → Storage → Create **Blob** store and connect it. This sets `BLOB_READ_WRITE_TOKEN` for image uploads.
4. Vercel → Settings → Environment Variables:
   - `ADMIN_PASSWORD`: the admin password.
   - `SESSION_SECRET`: a long random string, for example `openssl rand -base64 32`.
   - `SITE_URL`: e.g. `https://artori-indol.vercel.app`.
   - `GROW_USER_ID`, `GROW_PAGE_CODE`: from Grow.
   - `GROW_API_BASE` (optional): defaults to the sandbox `https://sandbox.meshulam.co.il`.
5. Redeploy.

## Grow: unverified points (check on the first sandbox payment, see the function logs)
- The `createPaymentProcess` response is assumed to be `data.url / data.processId / data.processToken`.
- A successful payment is assumed to have `statusCode === "2"`.
- The `approveTransaction` fields are undocumented, so it is sent best-effort.

Note: the Vercel project Root Directory is `original`, so the functions live in `original/api/` and `package.json` is in `original/`.
