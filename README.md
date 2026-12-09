# Sarkop Kitchen — KDS & Customer Display (Capstone A26-CS080)

Aplikasi **Kitchen Display System (KDS)** dan **Customer Display** untuk UMKM Sarkop berbasis **React + Vite + Supabase Realtime (WebSocket `postgres_changes` + Row Level Security)**.

## Rute Tampilan
- `/` — **Kitchen Display System (KDS)** untuk checker (verifikasi item per bill, countdown 30 detik berbasis timestamp, status terhitung `Dalam Proses` / `Selesai`).
- `/customer` (atau `/display`) — **Customer Display** untuk monitor pelanggan (tanpa kontrol checklist checker, menggunakan logika status yang sama dengan KDS).

## Struktur Branch Database (2 Pilihan Arsitektur)
Proyek ini menyediakan **2 branch** dengan UI & logika countdown yang sama persis, namun strategi tracking verifikasi berbeda:
1. **`feat/single-db-done-at`** — 1 database tanpa tabel baru:
   - `pos_transactions` (+ kolom `notes` untuk nomor meja)
   - `pos_transaction_items` (+ kolom `done_at` sebagai timestamp verifikasi item)
   - SQL setup: `supabase/schema_single_db.sql`
   - CSV siap import: `data-export/single-db/` (atau versi ringan 2 hari terakhir: `data-export/recent-2days/single-db/`)
2. **`feat/tracking-table-pesanan-selesai`** — 1 database dengan tabel tracking terpisah (juga siap dipisah ke 2 proyek Core + Non-Core sesuai `agent.md`):
   - `pos_transactions` (+ kolom `notes`), `pos_transaction_items` *(read-only)*
   - `pesanan_selesai` (PK gabungan `(store_id, transaction_code, line_number)` + `occurred_at`)
   - SQL setup: `supabase/schema_tracking_table.sql`
   - CSV siap import: `data-export/tracking-table/` (atau versi ringan 2 hari terakhir: `data-export/recent-2days/tracking-table/`)

## Cara Menjalankan di Lokal
1. Salin `.env.example` menjadi `.env` dan isi `VITE_SUPABASE_URL` serta `VITE_SUPABASE_PUBLISHABLE_KEY` (**jangan pernah** memakai `sb_secret_*` di variabel `VITE_*`).
2. Jalankan file SQL pada folder `supabase/` di **SQL Editor** proyek Supabase Anda (mengaktifkan tabel, **RLS**, policy, dan **Supabase Realtime**).
3. Import file CSV hasil export Core di folder `data-export/` sesuai branch yang dipilih.
4. Instal dependensi & jalankan aplikasi:
   ```bash
   npm install
   npm run dev
   ```

## Pemeriksaan Kualitas
```bash
npm run lint
npm run build
node --test tests/kdsLogic.test.mjs
```
