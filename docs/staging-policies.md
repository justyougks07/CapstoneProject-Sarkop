# Kebijakan RLS & Izin Supabase Staging (Serah-Terima ke Tim Staging)

> **Catatan Penting:**
> - SQL di bawah ini **belum diuji langsung** ke database staging oleh tim frontend.
> - Periksa terlebih dahulu nama tabel, kolom, dan nama policy yang sudah ada di proyek Supabase staging sebelum menjalankan SQL ini.
> - Ganti `<UID_CHECKER>` dengan UUID akun checker yang dibuat di **Supabase Dashboard > Authentication > Users**.
> - **Peringatan:** Jika akun checker dihapus lalu dibuat ulang, `auth.uid()` akan berubah dan policy di bawah harus diperbarui dengan UUID yang baru.

---

## 1. Policy Write & Read untuk Akun Checker KDS (`role authenticated`)

```sql
-- Hanya satu akun yang boleh mengubah status
create policy "kds_update_status" on pos_transaction_items
  for update to authenticated
  using (auth.uid() = '<UID_CHECKER>'::uuid)
  with check (auth.uid() = '<UID_CHECKER>'::uuid);

create policy "kds_insert_event" on pos_item_status_events
  for insert to authenticated
  with check (auth.uid() = '<UID_CHECKER>'::uuid);

-- Batasi kolom yang boleh diubah (RLS tidak bisa membatasi kolom)
revoke update on pos_transaction_items from authenticated;
grant update (status, done_at) on pos_transaction_items to authenticated;

-- KDS yang sudah login juga perlu bisa membaca
create policy "kds_select_items" on pos_transaction_items
  for select to authenticated using (true);
create policy "kds_select_tx" on pos_transactions
  for select to authenticated using (true);
create policy "kds_select_events" on pos_item_status_events
  for select to authenticated using (true);
```

*(Pastikan juga role `authenticated` memiliki `GRANT` berikut bila belum diberikan di database):*

```sql
grant usage on schema public to authenticated;
grant select on public.stores, public.pos_transactions, public.pos_transaction_items, public.pos_item_status_events to authenticated;
grant insert on public.pos_item_status_events to authenticated;
grant usage, select on all sequences in schema public to authenticated;
```

---

## 2. Kebutuhan Customer Display (`role anon`, Tanpa Login)

Customer Display (`/customer`) berjalan tanpa sesi login menggunakan publishable/anon key:
- Butuh `GRANT SELECT` dan RLS policy `SELECT` untuk role `anon` pada `pos_transactions` dan `pos_transaction_items` (serta `stores` untuk membaca `time_zone`).
- Role `anon` **tidak boleh** diberi izin `INSERT`, `UPDATE`, atau `DELETE`.

```sql
grant usage on schema public to anon;
grant select on public.stores, public.pos_transactions, public.pos_transaction_items to anon;

revoke insert, update, delete on public.stores, public.pos_transactions, public.pos_transaction_items, public.pos_item_status_events from anon;

create policy "customer_select_stores" on public.stores
  for select to anon using (true);
create policy "customer_select_tx" on public.pos_transactions
  for select to anon using (true);
create policy "customer_select_items" on public.pos_transaction_items
  for select to anon using (true);
```

---

## 3. Konfigurasi Supabase Realtime

Aktifkan publikasi `supabase_realtime` dan `REPLICA IDENTITY FULL` pada ketiga tabel berikut agar event `INSERT`, `UPDATE`, dan `DELETE` (termasuk `payload.old`) terkirim ke KDS dan Customer Display:
1. `pos_transactions`
2. `pos_transaction_items`
3. `pos_item_status_events`

---

## 4. Pengaturan Authentication

- Buat akun checker secara manual di **Supabase Dashboard > Authentication > Users** (email + password).
- Nonaktifkan pendaftaran publik: **Authentication > Providers > Email > matikan "Allow new users to sign up"**.
