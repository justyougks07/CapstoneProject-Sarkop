-- ============================================================================
-- Migration: Customer Display Read-Only RLS & Realtime Access for Role `anon`
-- Target   : /customer & /display (TV Monitor + Mobile QR Scan tanpa login)
-- Scope    : Strictly SELECT-only untuk role `anon` (tanpa INSERT/UPDATE/DELETE)
-- ============================================================================

BEGIN;

-- 1. Pastikan RLS aktif pada seluruh tabel yang dibaca Customer Display
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_transaction_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_item_status_events ENABLE ROW LEVEL SECURITY;

-- 2. Pastikan schema usage tersedia dan cabut seluruh hak tulis dari `anon`
GRANT USAGE ON SCHEMA public TO anon;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.stores,
     public.pos_transactions,
     public.pos_transaction_items,
     public.pos_item_status_events
  FROM anon;

-- 3. Berikan hak baca (SELECT) khusus untuk 4 tabel yang dipakai Customer Display
--    - stores                 : cabang aktif & zona waktu (time_zone)
--    - pos_transactions       : header bill (receipt_number, table_number, customer_name, business_date, occurred_at)
--    - pos_transaction_items  : daftar menu, qty/retur, kategori, status item, done_at
--    - pos_item_status_events : replay status per-unit multi-qty & durasi riwayat
GRANT SELECT ON public.stores TO anon;
GRANT SELECT ON public.pos_transactions TO anon;
GRANT SELECT ON public.pos_transaction_items TO anon;
GRANT SELECT ON public.pos_item_status_events TO anon;

-- 4. Policy RLS SELECT untuk `anon` (idempotent: drop jika sudah ada lalu buat ulang)

-- 4a. public.stores — hanya cabang yang aktif
DROP POLICY IF EXISTS "customer_anon_select_stores" ON public.stores;
CREATE POLICY "customer_anon_select_stores"
  ON public.stores
  FOR SELECT
  TO anon
  USING (active = true);

-- 4b. public.pos_transactions — hanya transaksi hari bisnis aktif (toleransi H-1 untuk beda zona waktu)
--     Catatan: membatasi agar role `anon` tidak bisa menarik seluruh riwayat penjualan historis.
DROP POLICY IF EXISTS "customer_anon_select_pos_transactions" ON public.pos_transactions;
CREATE POLICY "customer_anon_select_pos_transactions"
  ON public.pos_transactions
  FOR SELECT
  TO anon
  USING (business_date >= (CURRENT_DATE - INTERVAL '1 day')::date);

-- 4c. public.pos_transaction_items — baca item aktif & status pengerjaan dapur
DROP POLICY IF EXISTS "customer_anon_select_pos_transaction_items" ON public.pos_transaction_items;
CREATE POLICY "customer_anon_select_pos_transaction_items"
  ON public.pos_transaction_items
  FOR SELECT
  TO anon
  USING (true);

-- 4d. public.pos_item_status_events — baca event status untuk replay multi-unit (mis. 2x kopi beda tahap)
DROP POLICY IF EXISTS "customer_anon_select_pos_item_status_events" ON public.pos_item_status_events;
CREATE POLICY "customer_anon_select_pos_item_status_events"
  ON public.pos_item_status_events
  FOR SELECT
  TO anon
  USING (true);

-- 5. Konfigurasi REPLICA IDENTITY FULL agar Realtime mengirim payload.old saat UPDATE/DELETE
ALTER TABLE public.pos_transactions REPLICA IDENTITY FULL;
ALTER TABLE public.pos_transaction_items REPLICA IDENTITY FULL;
ALTER TABLE public.pos_item_status_events REPLICA IDENTITY FULL;

-- 6. Pastikan tabel terdaftar pada publication `supabase_realtime` secara idempotent
DO $$
DECLARE
  tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'pos_transactions',
      'pos_transaction_items',
      'pos_item_status_events'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
      END IF;
    END LOOP;
  END IF;
END
$$;

COMMIT;
