import { q, json } from "../lib/util.js";

// Public catalog: active categories and products.
export async function GET() {
  const [categories, products] = await Promise.all([
    q("select id,parent_id,name,name_en,slug,image,sort_order from categories where is_active order by sort_order,name"),
    q(`select id,category_id,name,name_en,slug,description,sku,price,sale_price,images,stock_status,stock_qty,is_featured,sort_order
         from products where is_active order by sort_order, created_at desc`),
  ]);
  return json({ categories, products }, 200, { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" });
}
