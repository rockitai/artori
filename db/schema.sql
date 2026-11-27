-- Artori store schema for Neon (plain Postgres). Access goes only through the
-- Cloudflare Pages Functions in /functions, so no row-level security is needed.

create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references categories(id) on delete set null,
  name text not null,
  name_en text,
  slug text not null unique,
  image text,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references categories(id) on delete set null,
  name text not null,
  name_en text,
  slug text not null unique,
  description text,
  description_en text,
  sku text,
  price numeric(10,2) not null check (price >= 0),
  sale_price numeric(10,2) check (sale_price >= 0),
  images text[] not null default '{}',
  tags text[] not null default '{}',
  stock_status text not null default 'in_stock' check (stock_status in ('in_stock','out_of_stock','on_backorder')),
  stock_qty int,
  is_active boolean not null default true,
  is_featured boolean not null default false,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists products_category_idx on products(category_id);
create index if not exists products_active_idx on products(is_active, sort_order);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  order_number bigint generated always as identity (start with 1001) unique,
  status text not null default 'pending' check (status in ('pending','paid','processing','shipped','completed','cancelled','refunded')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','paid','failed','refunded')),
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  shipping_method text,
  shipping_city text,
  shipping_street text,
  shipping_house text,
  shipping_apartment text,
  shipping_zip text,
  notes text,
  admin_notes text,
  subtotal numeric(10,2) not null default 0,
  shipping_total numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  grow_process_id text,
  grow_process_token text,
  grow_transaction_id text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_created_idx on orders(created_at desc);
create index if not exists orders_status_idx on orders(status);

create table if not exists order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  name text not null,
  sku text,
  image text,
  unit_price numeric(10,2) not null,
  quantity int not null check (quantity > 0)
);
create index if not exists order_items_order_idx on order_items(order_id);

create table if not exists site_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into site_settings(key,value) values
 ('shipping', '{"delivery_fee": 35, "free_over": 300}'::jsonb)
on conflict (key) do nothing;

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists t_cat_upd on categories;
create trigger t_cat_upd before update on categories for each row execute function touch_updated_at();
drop trigger if exists t_prod_upd on products;
create trigger t_prod_upd before update on products for each row execute function touch_updated_at();
drop trigger if exists t_ord_upd on orders;
create trigger t_ord_upd before update on orders for each row execute function touch_updated_at();

-- Marks an order paid exactly once and decrements managed stock.
create or replace function mark_order_paid(p_order_id uuid, p_transaction_id text)
returns boolean language plpgsql as $$
declare v_updated int;
begin
  update orders
     set payment_status='paid', status=case when status='pending' then 'paid' else status end,
         grow_transaction_id=p_transaction_id, paid_at=now()
   where id=p_order_id and payment_status<>'paid';
  get diagnostics v_updated = row_count;
  if v_updated = 0 then return false; end if;
  update products p
     set stock_qty = greatest(p.stock_qty - oi.quantity, 0),
         stock_status = case when p.stock_qty - oi.quantity <= 0 then 'out_of_stock' else p.stock_status end
    from order_items oi
   where oi.order_id = p_order_id and oi.product_id = p.id and p.stock_qty is not null;
  return true;
end $$;
