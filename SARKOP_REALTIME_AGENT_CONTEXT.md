# Sarkop POS — Supabase Realtime & Status Management Context (AI Agent Guide)

Dokumen ini adalah referensi teknis untuk AI agent yang mengembangkan **KDS (Kitchen Display System)**, dashboard monitoring, atau aplikasi klien lain yang terhubung ke database Supabase Sarkop POS.

---

## 1. Konfigurasi & Koneksi Supabase

### Environment Variables
| Variabel | Kegunaan | Boleh di Frontend/Browser? |
| --- | --- | --- |
| `SUPABASE_URL` | Base URL project Supabase | Ya |
| `SUPABASE_PUBLISH_KEY` (`sb_publishable_...` / `anon`) | Membaca snapshot, subscribe Supabase Realtime (`postgres_changes`), dan operasi klien sesuai RLS | Ya |
| `SUPABASE_SECRET_KEY` (`sb_secret_...` / `service_role`) | Hanya di backend/server/worker (bypass RLS) | **TIDAK PERNAH** |

### Inisialisasi Client (`@supabase/supabase-js` v2.x+)
> SDK `@supabase/supabase-js` modern mendukung format key baru `sb_publishable_...` dan `sb_secret_...` (bukan JWT).

```ts
import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISH_KEY, {
  auth: {
    persistSession: false, // set true jika aplikasi memakai Supabase Auth login
    autoRefreshToken: false,
  },
});
```

### Prasyarat Database untuk Realtime via Publish Key (`role anon`)
Agar browser/KDS dengan `SUPABASE_PUBLISH_KEY` benar-benar menerima event `postgres_changes`, keempat syarat ini **wajib aktif** di Postgres:
1. `GRANT USAGE ON SCHEMA public TO anon, authenticated;` dan `GRANT SELECT ON TABLE public.stores, public.pos_transactions, public.pos_transaction_items, public.pos_item_status_events TO anon, authenticated;`
2. Tabel `pos_transactions`, `pos_transaction_items`, dan `pos_item_status_events` terdaftar dalam publication `supabase_realtime`.
3. `REPLICA IDENTITY FULL` pada ketiga tabel agar event `DELETE` menyertakan kolom lama (`payload.old`).
4. RLS `SELECT` policy aktif untuk `anon` / `authenticated` pada tabel-tabel tersebut.
   - **Catatan Write dari KDS**: Jika KDS mengubah status langsung dari frontend memakai `SUPABASE_PUBLISH_KEY` (tanpa lewat backend API), tambahkan juga policy `UPDATE` pada `pos_transaction_items` dan `INSERT` pada `pos_item_status_events` (atau jalankan mutasi status melalui endpoint backend yang memakai `SUPABASE_SECRET_KEY`).

---

## 2. Struktur Data & Relasi Tabel (Schema `public`)

### 2.1 `stores`
Master outlet/cabang.
- **Primary Key**: `(id)`

| Kolom | Tipe Postgres | Default | Keterangan |
| --- | --- | --- | --- |
| `id` | `uuid` | - | PK, direferensikan oleh `store_id` di seluruh tabel POS |
| `name` | `text` | - | Nama toko (mis. `Sarkop Tanjung Satu`) |
| `time_zone` | `text` | - | IANA timezone (mis. `Asia/Makassar`, `Asia/Jakarta`) |
| `utc_offset` | `text` | - | Offset teks (mis. `+08:00`, `+07:00`) |
| `is_default` | `boolean` | `false` | Penanda toko default |
| `active` | `boolean` | `true` | Hanya toko aktif yang ditampilkan |
| `created_at` | `timestamptz` | - | Waktu pembuatan (UTC) |
| `updated_at` | `timestamptz` | - | Waktu update terakhir (UTC) |

### 2.2 `pos_transactions`
Header setiap transaksi/pesanan POS.
- **Primary Key**: `(store_id, transaction_code)`
- **Foreign Key**: `store_id -> stores.id`

| Kolom | Tipe Postgres | Default | Keterangan |
| --- | --- | --- | --- |
| `store_id` | `uuid` | - | PK & FK ke `stores.id` |
| `transaction_code` | `text` | - | PK, kode unik transaksi per toko (mis. `20261208191628`) |
| `receipt_number` | `int64` | - | Nomor struk |
| `business_date` | `date` (`YYYY-MM-DD`) | - | **Tanggal bisnis lokal toko** (kunci filter harian!) |
| `business_hour` | `int32` (`0`–`23`) | - | Jam bisnis lokal toko |
| `occurred_at` | `timestamptz` | - | Waktu transaksi dalam **GMT+0 (UTC)** |
| `subtotal` | `numeric` | `0` | Subtotal transaksi |
| `grand_total` | `numeric` | `0` | Total akhir transaksi |
| `payment_type` | `text` | `'unknown'` | Metode pembayaran (mis. `tunai`, `qris`) |
| `synced_at` | `timestamptz` | `now()` | Waktu data masuk/sinkron ke Supabase (UTC) |

### 2.3 `pos_transaction_items`
Detail item per baris dalam satu transaksi — **unit utama yang dikelola KDS**.
- **Primary Key**: `(store_id, transaction_code, line_number)`
- **Relasi**: Terhubung ke `pos_transactions` melalui `(store_id, transaction_code)` (cascade delete saat transaksi dihapus).

| Kolom | Tipe Postgres | Default | Keterangan |
| --- | --- | --- | --- |
| `store_id` | `uuid` | - | PK & FK ke `stores.id` |
| `transaction_code` | `text` | - | PK, kode transaksi induk |
| `line_number` | `int32` | - | PK, indeks baris item mulai dari `0` (`0, 1, 2, ...`) |
| `item_code` | `text` | - | Kode SKU/menu (mis. `NSP001`) |
| `item_name` | `text` | - | Nama menu yang tampil di KDS |
| `category` | `text` | `'Uncategorized'` | Kategori menu (bisa dipakai untuk routing station KDS: dapur/bar/snack) |
| `quantity` | `numeric` | `0` | Jumlah pesanan |
| `returned_quantity` | `numeric` | `0` | Jumlah retur/batal parsial (net qty = `max(quantity - returned_quantity, 0)`) |
| `gross_sales` | `numeric` | `0` | Nilai penjualan kotor baris item |
| `status` | `text` | `'pending'` | Status pengerjaan KDS saat ini |
| `done_at` | `timestamptz` (nullable) | `null` | Diisi timestamp UTC saat `status = 'done'`, selain itu `null` |

### 2.4 `pos_item_status_events`
Audit log setiap perpindahan status item (dipakai untuk riwayat & SLA/durasi masak).
- **Primary Key**: `(id, store_id, transaction_code, line_number)` (dengan `id` unik `int64` auto-increment)

| Kolom | Tipe Postgres | Default | Keterangan |
| --- | --- | --- | --- |
| `id` | `int64` | auto | ID urutan kronologis event |
| `store_id` | `uuid` | - | FK ke `stores.id` |
| `transaction_code` | `text` | - | Kode transaksi |
| `line_number` | `int32` | - | Nomor baris item |
| `from_status` | `text` | - | Status asal sebelum perubahan |
| `to_status` | `text` | - | Status tujuan setelah perubahan |
| `changed_at` | `timestamptz` | `now()` | Waktu perubahan status (UTC) |

---

## 3. Aturan Timezone & Tanggal Bisnis (WAJIB DIPERHATIKAN)

1. **Semua kolom timestamp (`occurred_at`, `synced_at`, `done_at`, `changed_at`) disimpan dalam GMT+0 (UTC).**
2. **Selalu filter pesanan hari ini memakai `business_date`**, **BUKAN** dengan memotong tanggal dari `occurred_at` UTC!
   - Contoh nyata: Transaksi pukul `00:02:52 WITA (GMT+8)` pada `2026-12-08` memiliki:
     - `business_date = '2026-12-08'`
     - `business_hour = 0`
     - `occurred_at = '2026-12-07T16:02:52+00:00'` *(tanggal UTC masih H-1!)*
3. **Di UI KDS**, tampilkan timestamp dalam waktu lokal device/toko dengan format 24 jam (`hour12: false`), dan gunakan tanggal lokal device untuk default `business_date`.
4. **Saat membandingkan `business_date` dari payload Realtime**, normalisasi dengan `String(row.business_date || "").slice(0, 10)`.

---

## 4. Tata Cara Membaca Data Realtime dari Supabase

Gunakan pola **Initial Snapshot → Subscribe Realtime → Incremental State Patch** (jangan polling dan jangan full-reload snapshot setiap kali ada 1 event masuk).

### Langkah 1: Load Snapshot Awal (dengan Pagination & Chunking)
PostgREST membatasi maksimal **1.000 baris per query**, jadi selalu gunakan `.range(from, from + 999)` dan chunk `.in("transaction_code", batch)` per ~100 kode:

```ts
async function fetchSnapshot(storeId: string, businessDate: string) {
  // 1. Ambil semua transaksi untuk store & business_date terpilih
  const { data: transactions, error: txErr } = await supabase
    .from("pos_transactions")
    .select("*")
    .eq("store_id", storeId)
    .eq("business_date", businessDate)
    .order("occurred_at", { ascending: false });
  if (txErr) throw txErr;

  const codes = (transactions ?? []).map((t) => t.transaction_code);
  if (!codes.length) {
    return { transactions: [], items: [], events: [] };
  }

  // 2. Ambil items & events berdasarkan transaction_code (di-chunk per 100 & dipaginasi per 1000)
  const items = await selectByCodes("pos_transaction_items", storeId, codes);
  const events = (await selectByCodes("pos_item_status_events", storeId, codes))
    .sort((a, b) => Number(b.id) - Number(a.id));

  return { transactions: transactions ?? [], items, events };
}

async function selectByCodes(table: string, storeId: string, codes: string[]) {
  const out: any[] = [];
  for (let i = 0; i < codes.length; i += 100) {
    const batch = codes.slice(i, i + 100);
    for (let from = 0; ; from += 1000) {
      let q = supabase
        .from(table)
        .select("*")
        .eq("store_id", storeId)
        .in("transaction_code", batch)
        .order("transaction_code")
        .order("line_number");

      if (table === "pos_item_status_events") {
        q = q.order("id");
      }

      const { data, error } = await q.range(from, from + 999);
      if (error) throw error;
      if (!data?.length) break;
      out.push(...data);
      if (data.length < 1000) break;
    }
  }
  return out;
}
```

### Langkah 2: Subscribe Supabase Realtime (`postgres_changes`)
Subscribe satu channel per `storeId` yang mendengarkan `INSERT`, `UPDATE`, dan `DELETE` (`event: "*"`) pada ketiga tabel:

```ts
const filter = `store_id=eq.${storeId}`;

const channel = supabase
  .channel(`sarkop-kds-${storeId}-${Date.now()}`)
  .on(
    "postgres_changes",
    { event: "*", schema: "public", table: "pos_transactions", filter },
    handleTxChange
  )
  .on(
    "postgres_changes",
    { event: "*", schema: "public", table: "pos_transaction_items", filter },
    handleItemChange
  )
  .on(
    "postgres_changes",
    { event: "*", schema: "public", table: "pos_item_status_events", filter },
    handleEventChange
  )
  .subscribe((status, err) => {
    if (status === "SUBSCRIBED") {
      // Opsional: cek izin baca anon agar langsung terdeteksi jika RLS memblokir
    }
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      // Auto-reconnect dengan backoff (mis. 3-5 detik)
    }
  });

// WAJIB cleanup saat ganti store atau unmount komponen:
// await supabase.removeChannel(channel);
```

### Langkah 3: Aturan Patch Inkremental & Penanganan Edge Case

1. **`pos_transactions`**:
   - `INSERT` / `UPDATE`: Cek `row.store_id === selectedStore` dan `String(row.business_date).slice(0, 10) === selectedDate`. Upsert ke state lokal berdasarkan `transaction_code`, lalu drain buffer `pendingItemsByTx` & `pendingEventsByTx` untuk `transaction_code` tersebut.
   - `DELETE`: Hapus transaksi dari state berdasarkan `payload.old.transaction_code` sekaligus bersihkan item & event terkait di state lokal.
2. **`pos_transaction_items`** *(tidak punya kolom `business_date`)*:
   - `INSERT` / `UPDATE`: Cek apakah `row.transaction_code` sudah ada di state `transactions` untuk `selectedDate`.
     - Jika **sudah ada**: upsert berdasarkan `(transaction_code, Number(line_number))`.
     - Jika **belum ada**: simpan sementara di `pendingItemsByTx` (TTL ~15 detik) untuk mengantisipasi kondisi race di mana item tiba beberapa milidetik sebelum header `pos_transactions`. Jika header tidak pernah datang (berarti milik tanggal lain), buffer otomatis kedaluwarsa.
   - `DELETE`: Hapus berdasarkan `(payload.old.transaction_code, Number(payload.old.line_number))`.
3. **`pos_item_status_events`**:
   - `INSERT` / `UPDATE`: Cek `hasTx(row.transaction_code)` (atau buffer sementara di `pendingEventsByTx`), upsert berdasarkan `Number(row.id)`, urutkan `id` descending.
   - `DELETE`: Hapus berdasarkan `Number(payload.old.id)`.
4. **Hati-hati `line_number = 0`**: `line_number` dimulai dari `0` (falsy di JS!). Selalu cek `row.line_number != null`, **JANGAN** `if (row.line_number)`.
5. **Silent RLS Drop**: Status WebSocket bisa `SUBSCRIBED` meski role `anon` tidak punya izin baca/RLS. Jika tidak ada event masuk sama sekali, lakukan probe `SELECT ... limit(1)` dengan `SUPABASE_PUBLISH_KEY` untuk mendeteksi `permission denied` atau `0 rows` akibat RLS.
6. **Redundant Upsert Suppression**: Jika sumber data melakukan `upsert` ulang pada `pos_transaction_items` dengan nilai kolom yang **persis sama**, Postgres tidak memancarkan event `UPDATE` baru. Event hanya terpicu saat `INSERT` baru, `UPDATE` yang benar-benar mengubah nilai kolom, atau `DELETE`.
7. **Render Batching**: Saat banyak item masuk sekaligus (mis. batch import / 1 struk berisi 10 item), gabungkan pembaruan UI dalam jendela `16ms` (`setTimeout(..., 16)`) alih-alih `requestAnimationFrame` agar KDS tetap ter-update meski tab sedang di background.

---

## 5. Struktur & Aturan Manajemen Status (KDS State Machine)

### 5.1 Daftar Status Valid
Setiap item di `pos_transaction_items` memiliki kolom `status` (default `'pending'`):

| Status | Makna di KDS | Kelompok |
| --- | --- | --- |
| `ongoing` | Status awal alternatif (perlakuan sama seperti `pending`) | Antrean masuk |
| `pending` | Pesanan baru masuk, belum dikerjakan dapur | Antrean masuk |
| `preparing` | Sedang disiapkan / bahan diracik | Sedang diproses |
| `cooking` | Sedang dimasak / dibuat | Sedang diproses |
| `ready` | Siap disajikan / diantar ke pelanggan | Siap saji |
| `done` | Selesai diserahkan (`done_at` terisi timestamp UTC) | Selesai |
| `cancelled` | Item dibatalkan (tidak dihitung sebagai item aktif) | Batal |

### 5.2 Matriks Transisi Valid (`FLOW`)
Transisi status **WAJIB** mengikuti peta berikut. Elemen pertama (`FLOW[from][0]`) adalah target default untuk tombol **"Maju 1 tahap" (`next`)**:

```ts
export type ItemStatus =
  | "ongoing"
  | "pending"
  | "preparing"
  | "cooking"
  | "ready"
  | "done"
  | "cancelled";

export const STATUS_FLOW: Record<ItemStatus, ItemStatus[]> = {
  ongoing: ["preparing", "cancelled"],
  pending: ["preparing", "cancelled"],
  preparing: ["cooking", "ready", "cancelled"],
  cooking: ["ready", "cancelled"],
  ready: ["done", "cooking"],
  done: ["ready"],           // terminal untuk 'next', boleh undo ke 'ready'
  cancelled: ["pending"],    // terminal untuk 'next', boleh restore ke 'pending'
};
```

Aturan aksi `"next"` (maju 1 tahap per item atau sekaligus seluruh item dalam 1 transaksi):
- Jika status saat ini `done` atau `cancelled` → **abaikan** (tidak dimajukan oleh `next`).
- Selain itu → target `to = STATUS_FLOW[from][0]`:
  `ongoing/pending → preparing → cooking → ready → done`.

### 5.3 Alur Update Status & Pencatatan `pos_item_status_events`
Saat KDS mengubah status satu item (`lineNumber != null`) atau seluruh item dalam satu transaksi (`lineNumber == null`):

1. Ambil item target (`line_number, status`) dari `pos_transaction_items`.
2. Validasi transisi: `from = item.status || "pending"`, tentukan `to`, pastikan `STATUS_FLOW[from].includes(to)`.
3. Catat `beforeEventId` = `id` event terakhir pada `pos_item_status_events` untuk `(storeId, transactionCode, lineNumber)`.
4. Jalankan `UPDATE` pada `pos_transaction_items`:
   ```ts
   const now = new Date().toISOString(); // selalu GMT+0 (UTC)
   await supabase
     .from("pos_transaction_items")
     .update({
       status: to,
       done_at: to === "done" ? now : null,
     })
     .eq("store_id", storeId)
     .eq("transaction_code", transactionCode)
     .eq("line_number", lineNumber);
   ```
5. **Anti-duplikasi event log**: Cek ulang `lastEventId` setelah `UPDATE`.
   - Jika `afterEventId === beforeEventId` (artinya DB belum punya trigger otomatis yang mengisi `pos_item_status_events`), lakukan `INSERT` manual:
     ```ts
     await supabase.from("pos_item_status_events").insert({
       store_id: storeId,
       transaction_code: transactionCode,
       line_number: lineNumber,
       from_status: from,
       to_status: to,
       changed_at: now,
     });
     ```
   - Jika `afterEventId !== beforeEventId`, berarti database trigger sudah otomatis mencatatnya — jangan insert lagi!

### 5.4 Perhitungan Progres Tiket & SLA di KDS
- **Progres 1 transaksi**:
  - `activeItems = items.filter((i) => i.status !== "cancelled")`
  - `doneItems = items.filter((i) => i.status === "done")`
  - Tiket dianggap selesai di KDS apabila `activeItems.length > 0 && doneItems.length === activeItems.length`.
- **Durasi di status asal (dari `pos_item_status_events`)**:
  - Untuk setiap event `e`, cari event sebelumnya `prev` pada `(transaction_code, line_number)` dengan `prev.id < e.id` terbesar.
  - `durationSeconds = Math.round((Date.parse(e.changed_at) - Date.parse(prev.changed_at)) / 1000)`.
- **Elapsed time pesanan aktif (di layar KDS)**:
  - Hitung dari `Date.now() - Date.parse(tx.occurred_at)` (keduanya epoch UTC sehingga akurat di semua zona waktu).

---

## 6. Checklist Implementasi untuk AI Agent

Saat mengintegrasikan KDS atau aplikasi baru ke Supabase Sarkop:
- [ ] Gunakan `SUPABASE_PUBLISH_KEY` untuk read + Realtime di client; jangan pernah menaruh `SUPABASE_SECRET_KEY` di frontend.
- [ ] Filter transaksi harian memakai `store_id` + `business_date` lokal (bukan potongan tanggal dari `occurred_at` UTC).
- [ ] Load initial snapshot dengan paginasi `range` (kelipatan 1000) & chunk `.in("transaction_code", ...)` (kelipatan 100).
- [ ] Subscribe `postgres_changes` ke `pos_transactions`, `pos_transaction_items`, dan `pos_item_status_events` dengan filter `store_id=eq.${storeId}`, serta bersihkan channel via `removeChannel()` saat berganti store / unmount.
- [ ] Terapkan buffer out-of-order (`pendingItemsByTx` / `pendingEventsByTx`) dan cek `line_number != null` (karena `0` valid).
- [ ] Gunakan matriks `STATUS_FLOW` untuk validasi transisi, isi `done_at` hanya saat `status === "done"`, dan terapkan pengecekan `lastEventId` agar tidak menduplikasi `pos_item_status_events`.
- [ ] Tampilkan semua jam di UI dalam waktu lokal device format 24 jam (`hour12: false`), tetapi kirim semua timestamp ke Supabase dalam ISO GMT+0 (`toISOString()`).
