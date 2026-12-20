# Kontrak API — ml-service Estimasi Waktu Pesanan

> **Status: DRAFT, belum disepakati dengan tim FS.** Perubahan nama field atau kode
> error masih mungkin. Versi kontrak: `0.5.0-draft`.
>
> Perubahan 0.5.0 (hanya `/predict-queue`, DRAFT): semua kolom `batching` boleh `null` dan dilewati tanpa error
> (termasuk `items`), kolom centang `items[].checked`, izin penyalipan `allow_overtake`, menu ganda tidak lagi error,
> hanya menu yang dicentang yang ikut digabung (menu lain dalam pesanan yang sama tetap mengantre), dan field respons
> `estimates[].status_source`. Tanpa `batching`, hasil sama dengan 0.4.0.
>
> Perubahan 0.4.0 (hanya `/predict-queue`, masih **DRAFT**): status `hold`, objek opsional `batching` (menu sama
> dimasak sekaligus), field respons `held_order_ids` dan `estimates[].batched_with`, endpoint baru `GET /menu-items`.
> Tanpa `batching` dan tanpa `hold`, hasilnya sama dengan 0.3.0, kecuali satu perbaikan: status kosong tidak lagi
> ditebak `cooking` bila slot dapur sudah penuh oleh pesanan berstatus `cooking`. `/predict` tidak berubah.
>
> Perubahan 0.3.0: endpoint baru `POST /predict-queue` (**DRAFT**, belum dipakai FS). `/predict`, `/chat`, dan
> `/sentiment` tidak berubah.
>
> Perubahan 0.2.0: endpoint baru `POST /chat` dan `POST /sentiment`, header `X-API-Key` (bila diaktifkan), dan kode
> error `UNAUTHORIZED`. Skema `/predict` tetap.
>
> Perubahan 0.1.1 (perilaku saja, skema tetap): pesan menyebut "sejak dipesan", pesan yang sama dilayani dari
> cache, dan ada alasan fallback baru `busy`.

- Base URL lokal: `http://localhost:8000`
- Format: JSON (UTF-8). Waktu memakai ISO 8601 **dengan zona waktu** (contoh `2026-12-14T12:30:00Z` atau `2026-12-14T20:30:00+08:00`).
- Dokumentasi interaktif: `GET /docs` (Swagger UI), skema: `GET /openapi.json`.
- Autentikasi: bila `SERVICE_API_KEY` diisi di server, `/predict`, `/predict-queue`, `/menu-items`, `/chat`, dan `/sentiment` wajib memakai header `X-API-Key`. Key hanya untuk back-end, **jangan ditaruh di frontend**. `/health`, `/model-info`, dan `/docs` tetap terbuka. CORS diatur lewat env `CORS_ALLOW_ORIGINS`.
- **Label model masih SINTETIS** (`is_synthetic: true`). Angka estimasi belum mewakili waktu nyata dapur.

---

## 1. `POST /predict`

Memprediksi berapa menit sampai satu bill selesai, dihitung sejak pesanan masuk di kasir.

### Request body

| Field | Tipe | Wajib | Aturan |
|---|---|---|---|
| `store_id` | string | ya | 1–64 karakter. Sama dengan `store_id` di Core. |
| `ordered_at` | string (datetime ISO 8601) | ya | Wajib ada zona waktu. Pakai `occurred_at` dari `pos_transactions`. |
| `items` | array | ya | 1–100 elemen. |
| `items[].item_name` | string | ya | 1–200 karakter. Nama seperti di `pos_transaction_items.item_name`. |
| `items[].quantity` | number | ya | > 0 dan ≤ 100. Pakai net quantity (quantity − returned_quantity). |
| `queue_size` | integer | tidak | 0–500. Jumlah bill **lain** di toko yang sama yang masuk dalam **15 menit sebelum** `ordered_at`. Bila kosong, service memakai rata-rata historis toko pada jam itu dan memberi peringatan. |
| `include_message` | boolean | tidak | Default `false`. Bila `true`, respons memuat pesan untuk customer (Gemini, dengan fallback template). |

Contoh:
```json
{
  "store_id": "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e",
  "ordered_at": "2026-12-14T12:30:00Z",
  "items": [
    {"item_name": "Nasi Beef Shortplate", "quantity": 2},
    {"item_name": "Earl Grey (Dilmah)", "quantity": 1}
  ],
  "queue_size": 4,
  "include_message": true
}
```

### Response `200 OK`

| Field | Tipe | Keterangan |
|---|---|---|
| `estimate_minutes` | integer | Estimasi titik (menit, dibulatkan). |
| `range_min` | integer | Batas bawah rentang ("sekitar X–Y menit"). |
| `range_max` | integer | Batas atas rentang. Semua menit dihitung **sejak pesanan dibuat**, bukan sisa waktu. |
| `method` | string | `"model"` atau `"fallback"` (median per kombinasi macro_category). |
| `model_version` | string | Versi artefak model, mis. `eta-20261215055918-synthetic`. |
| `is_synthetic` | boolean | `true` bila model dilatih dengan label sintetis. |
| `warnings` | array of string | Peringatan non-fatal (item tidak dikenal, store tidak dikenal, queue_size kosong, fallback). Bisa kosong. |
| `customer_message` | object \| null | `null` jika `include_message=false`. |
| `customer_message.text` | string | 1–2 kalimat bahasa Indonesia. Angkanya selalu sama dengan `range_min`/`range_max`. |
| `customer_message.source` | string | `"gemini"` atau `"template"` (fallback). |
| `customer_message.fallback_reason` | string \| null | Mis. `not_configured`, `timeout`, `rate_limited`, `busy`, `network_error`, `http_error`, `client_error`, `invalid_output`, `internal_error`. Hanya untuk log/debug. |

Contoh:
```json
{
  "estimate_minutes": 12,
  "range_min": 10,
  "range_max": 14,
  "method": "model",
  "model_version": "eta-20261215055918-synthetic",
  "is_synthetic": true,
  "warnings": [],
  "customer_message": {
    "text": "Terima kasih sudah menunggu! Pesanan Anda diperkirakan siap sekitar 10-14 menit sejak dipesan.",
    "source": "template",
    "fallback_reason": "not_configured"
  }
}
```

## 1a. `POST /predict-queue` — DRAFT

Estimasi tiap pesanan aktif dari **isi antrean dapur** (FIFO, `kitchen_slots` pesanan dimasak bersamaan) dan waktu masak
tiap menu. Semua angka masih **sintetis** dan `kitchen_slots` = 5 masih asumsi (lihat README bagian 4a).

### Request body

| Field | Tipe | Wajib | Aturan |
|---|---|---|---|
| `store_id` | string | ya | 1–64 karakter. |
| `now` | datetime ISO 8601 | ya | Waktu sekarang, wajib dengan zona waktu. |
| `orders` | array | ya | 1–200 pesanan **aktif** (belum selesai) di store ini. |
| `orders[].order_id` | string | ya | 1–64 karakter, unik. Boleh dikirim dengan nama `transaction_code`. |
| `orders[].ordered_at` | datetime ISO 8601 | ya | Dengan zona waktu, tidak boleh lebih dari 1 menit setelah `now`. |
| `orders[].items` | array | ya | Sama dengan `/predict`: `item_name`, `quantity` (> 0, ≤ 100). |
| `orders[].status` | string | tidak | `waiting`, `cooking`, atau `hold`. `hold` = pesanan ditahan: tidak ikut antrean dan tidak diestimasi. Kosong: diperkirakan dari simulasi (FIFO). |
| `orders[].started_at` | datetime ISO 8601 | tidak | Hanya untuk `cooking`; tidak boleh sebelum `ordered_at` atau setelah `now`. |
| `target_order_id` | string | tidak | Bila diisi, hanya estimasi pesanan ini yang dikembalikan (mode pesanan baru). |
| `batching` | object/null | tidak | Aturan penggabungan menu sama. `null` atau tidak dikirim = tanpa penggabungan. |
| `batching.items` | array/null | tidak | Opsi centang menu (maks. 500), nama dari `GET /menu-items`. `null`, kosong, atau tidak ada yang dicentang = penggabungan tidak dipakai. Menu ganda tidak error: digabung, batas porsi terkecil dipakai. |
| `batching.items[].item_name` | string/null | tidak | Nama menu. `null` = baris dilewati. |
| `batching.items[].checked` | boolean/null | tidak | Centang "boleh digabung". Tidak dikirim = dicentang. `false` atau `null` = dilewati. FS boleh mengirim seluruh daftar menu dengan centangnya, atau hanya yang dicentang. |
| `batching.items[].max_portions` | integer/null | tidak | Porsi maksimal sekali masak (1–100). `null` = tanpa batas. |
| `batching.allow_overtake` | boolean/null | tidak | Izin penyalipan. `false` = boleh bergabung hanya bila tidak menyalip pesanan lain. `null` = dilewati. |
| `batching.max_overtake_orders` | integer/null | tidak | Batas antrean: berapa pesanan menunggu yang boleh disalip saat bergabung (0–200). `null` = tanpa batas. |
| `batching.join_window_minutes` | number/null | tidak | Pesanan boleh ikut wajan yang sudah mulai dimasak sampai X menit setelah mulai (0–30). `null` = aturan dilewati: hanya bergabung dengan pesanan yang belum mulai dimasak. |

Urutan antrean = urutan `ordered_at`; bila sama, urutan kiriman. Tanpa `batching`, estimasi sebuah pesanan hanya
dihitung dari pesanan di depannya, jadi pesanan baru **tidak mengubah** estimasi pesanan di depannya.

Field opsional yang bernilai `null` dilewati dan tidak memengaruhi perhitungan: endpoint tidak error dan tidak mengganti
nilainya dengan angka bawaan. Field wajib (`store_id`, `now`, `orders`, `order_id`, `ordered_at`, `items`) tetap wajib,
karena tanpa itu tidak ada yang bisa dihitung. Untuk `status` yang `null`, pesanan ditempatkan menurut urutan
`ordered_at` dan slot dapur (FIFO), dan `status_source` = `"antrean"` menandainya. Data `hold` dan aturan `batching`
tidak disimpan di service: FS mengirimnya setiap kali memanggil endpoint ini.

**Aturan penggabungan.** Pesanan menunggu P boleh ikut wajan pesanan Q di depannya bila semua syarat ini terpenuhi:
1. P punya menu yang **dicentang** di `batching.items` dan menu itu juga ada di Q. Hanya menu itu yang ikut wajan Q.
2. Total porsi tiap menu yang digabung tidak melebihi `max_portions`.
3. Q belum mulai dimasak, atau baru mulai dalam `join_window_minutes`.
4. Bila P harus menyalip pesanan lain: `allow_overtake` tidak `false`, dan jumlah pesanan menunggu yang disalip tidak
   melebihi `max_overtake_orders`.
5. P selesai **lebih cepat** daripada dimasak sendiri. Jadi bila ada slot kosong, pesanan tidak digabung.

Bila salah satu syarat tidak terpenuhi, P tidak menyalip dan tetap di urutan antreannya.

Menu yang digabung dihitung sebagai satu pekerjaan dengan Q: menu terberat ditambah tambahan per porsi, bukan
dijumlahkan penuh. Bila semua menu P ikut wajan, P dan Q mendapat `estimated_ready_at` yang sama. Bila P punya menu lain
yang tidak dicentang atau tidak ada di Q, menu itu tetap dimasak di posisi antrean P, dan P siap saat bagian terakhirnya
selesai. Estimasi Q bisa bertambah sedikit karena porsinya bertambah, dan pesanan lain bisa ikut bergeser sedikit karena
beban dapur di depannya berubah. Satu pesanan hanya ikut satu wajan.
Penyalipan hanya terjadi lewat penggabungan ini. Dengan `batching`, semua pesanan ikut dihitung meski
`target_order_id` diisi, karena pesanan di belakang target bisa ikut wajan target.

Contoh (mode pesanan baru):
```json
{
  "store_id": "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e",
  "now": "2026-12-14T19:30:00+08:00",
  "orders": [
    {"order_id": "TRX-0104", "ordered_at": "2026-12-14T19:26:00+08:00", "status": "cooking",
     "started_at": "2026-12-14T19:27:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}]},
    {"order_id": "TRX-0105", "ordered_at": "2026-12-14T19:28:00+08:00", "status": "waiting",
     "items": [{"item_name": "Indomie Goreng Jumbo Special", "quantity": 2}]},
    {"order_id": "TRX-0106", "ordered_at": "2026-12-14T19:30:00+08:00", "status": "waiting",
     "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}, {"item_name": "Teh Susu Creamy", "quantity": 1}]}
  ],
  "target_order_id": "TRX-0106"
}
```

Contoh dengan `hold` dan `batching`: lima pesanan sedang dimasak (5 slot penuh), TRX-0107 ditahan, dan TRX-0108
memesan menu yang sama dengan TRX-0106.
```json
{
  "store_id": "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e",
  "now": "2026-12-14T19:30:00+08:00",
  "orders": [
    {"order_id": "TRX-0101", "ordered_at": "2026-12-14T19:24:00+08:00", "status": "cooking",
     "started_at": "2026-12-14T19:25:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}]},
    "... TRX-0102 sampai TRX-0105, sama-sama cooking ...",
    {"order_id": "TRX-0106", "ordered_at": "2026-12-14T19:29:00+08:00", "status": "waiting",
     "items": [{"item_name": "Nasi Goreng Beef Shortplate", "quantity": 1}]},
    {"order_id": "TRX-0107", "ordered_at": "2026-12-14T19:29:00+08:00", "status": "hold",
     "items": [{"item_name": "Indomie Goreng Jumbo Special", "quantity": 1}]},
    {"order_id": "TRX-0108", "ordered_at": "2026-12-14T19:30:00+08:00", "status": "waiting",
     "items": [{"item_name": "Nasi Goreng Beef Shortplate", "quantity": 1}]}
  ],
  "target_order_id": "TRX-0108",
  "batching": {"items": [{"item_name": "Nasi Goreng Beef Shortplate", "checked": true, "max_portions": 3},
                         {"item_name": "Nasi Beef Shortplate", "checked": false, "max_portions": null}],
               "allow_overtake": true, "max_overtake_orders": 1, "join_window_minutes": null}
}
```

### Response `200 OK`

| Field | Tipe | Keterangan |
|---|---|---|
| `method` | string | `"none"` (tidak ada pesanan yang diestimasi, mis. target sedang hold), `"model"`, `"simulation"` (bila simulasi yang terpilih saat pelatihan), atau `"fallback"` (model gagal dimuat, memakai simulasi). |
| `model_version` | string | Mis. `eta-queue-20261218093917-synthetic`. |
| `is_synthetic` | boolean | `true` selama label sintetis. |
| `kitchen_slots` | integer | Asumsi jumlah pesanan yang dimasak bersamaan. |
| `warnings` | array of string | Item/store tidak dikenal, status diperkirakan, slot penuh, fallback, hold, penggabungan. Hanya untuk log. |
| `held_order_ids` | array of string | Pesanan berstatus `hold`; tidak ada di `estimates`. |
| `estimates[].order_id` | string | |
| `estimates[].position_in_queue` | integer | Posisi dalam antrean aktif, mulai 1. |
| `estimates[].queue_status` | string | `cooking` atau `waiting` (dari request atau perkiraan). |
| `estimates[].estimate_minutes` | integer | Menit **sejak dipesan** (bukan sisa waktu). |
| `estimates[].range_min`, `range_max` | integer | Rentang "sekitar X–Y menit sejak dipesan". |
| `estimates[].estimated_ready_at` | datetime | `ordered_at` + estimasi, dibulatkan ke menit, zona waktu sama dengan `now`. |
| `estimates[].batched_with` | array of string | `order_id` lain yang (sebagian) menunya dimasak sekaligus dengan pesanan ini. Kosong bila tidak digabung. |
| `estimates[].status_source` | string | `input` (status dari FS) atau `antrean` (status `null`, ditentukan dari urutan FIFO dan slot dapur). |

Respons asli dari service lokal untuk contoh di atas:
```json
{"method": "model", "model_version": "eta-queue-20261218093917-synthetic", "is_synthetic": true, "kitchen_slots": 5,
 "warnings": [], "estimates": [{"order_id": "TRX-0106", "position_in_queue": 3, "queue_status": "waiting",
 "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:41:00+08:00"}]}
```
Respons 0.3.0 di atas belum punya `held_order_ids`, `batched_with`, dan `status_source`. Sejak 0.5.0 untuk contoh ini
nilainya `[]`, `[]`, dan `"input"`; angka estimasinya tetap sama.

Respons asli untuk contoh hold dan batching (tanpa `batching`, TRX-0108 mendapat 11–17 menit, siap 19.44):
```json
{"method": "model", "model_version": "eta-queue-20261218093917-synthetic", "is_synthetic": true, "kitchen_slots": 5,
 "warnings": ["1 pesanan hold tidak dihitung di antrean: TRX-0107",
              "1 pesanan digabung dengan pesanan lain yang menunya sama. Aturan penggabungan dari request; model belum dilatih dengan data penggabungan nyata."],
 "held_order_ids": ["TRX-0107"],
 "estimates": [{"order_id": "TRX-0108", "position_in_queue": 7, "queue_status": "waiting", "estimate_minutes": 13,
 "range_min": 10, "range_max": 16, "estimated_ready_at": "2026-12-14T19:43:00+08:00", "batched_with": ["TRX-0106"],
 "status_source": "input"}]}
```

Error: `422 INVALID_INPUT` (mis. `order_id` ganda, `target_order_id` tidak ada, `ordered_at` setelah `now`,
`started_at` tanpa `cooking`, angka di luar batas seperti `max_portions: 0`, field tak dikenal), `401 UNAUTHORIZED`,
`503 MODEL_UNAVAILABLE` bila artefak `models/queue/` tidak ada.

## 1b. `GET /menu-items` — DRAFT

Daftar menu untuk opsi centang "boleh digabung". Sumbernya profil waktu masak yang dibangun dari pemetaan menu tim DS
(362 menu). Memakai `X-API-Key` bila diaktifkan.

```json
{"is_synthetic": true, "note": "Nilai kategori berasal dari aturan sintetis di config, belum diukur di dapur Sarkop. ...",
 "items": [{"item_name": "Americano", "category": "Lainnya", "base_minutes": 1.0, "per_extra_qty_minutes": 0.75,
            "source": "category_rule"}, "..."]}
```
Diurutkan per `category` lalu nama. `source`: `category_rule` (aturan kategori) atau `manual` (dari
`config/menu_time_overrides.csv`).

## 2. `GET /health`

`200 OK`:
```json
{"status": "ok", "model_loaded": true, "fallback_available": true, "model_version": "eta-...", "is_synthetic": true}
```
`status`: `ok` (model termuat), `degraded` (hanya fallback), `unavailable` (tidak bisa memprediksi). Endpoint ini selalu menjawab `200` agar mudah dipakai health check. FS sebaiknya membaca field `status`.

## 3. `GET /model-info`

`200 OK`: versi, tanggal latih, nama dan parameter model terpilih, daftar fitur, metrik validasi dan test (MAE/RMSE dalam menit), rentang residual, jam sibuk, `is_synthetic`, dan `synthetic_warning`.
`503 MODEL_UNAVAILABLE` bila metadata tidak ada.

---

## 3a. `POST /chat`
Body: `{"message": "ada minuman jahe?"}` (1–500 karakter).

| Field respons | Tipe | Keterangan |
|---|---|---|
| `reply` | string | Teks siap tampil untuk pelanggan. |
| `intent` | string | `sapaan`, `tanya_produk`, `info_usaha`, `pemesanan`, `status_pesanan`, `keluhan`, `di_luar_konteks`. |
| `confidence` | number | Keyakinan model intent, 0–1. |
| `action` | string | `answer`, `direct_to_cashier`, `forward_to_owner`, `clarify`, `refuse`. |
| `source` | string | `gemini` atau `template`. |
| `fallback_reason` | string \| null | Terisi bila Gemini seharusnya menjawab tetapi gagal. Hanya untuk log. |
| `references` | array of string | Judul dokumen RAG yang dipakai. |
| `forwarded` | boolean | `true` hanya bila keluhan benar-benar terkirim ke Telegram pemilik. |

Contoh respons asli tanpa key Gemini:
```json
{"reply": "Di Sarkop ada Susu Jahe Anget Sari, Sarabba - Jahe Susu Telur. Untuk harga dan ketersediaan, silakan tanya kasir ya, Kak.",
 "intent": "tanya_produk", "confidence": 0.968, "action": "answer", "source": "template",
 "fallback_reason": "not_configured", "references": ["Susu Jahe Anget Sari", "Sarabba - Jahe Susu Telur"], "forwarded": false}
```

## 3b. `POST /sentiment`
Body: `{"text": "tempatnya nyaman"}` (1–2000 karakter). Respons: `{"label": "positif", "confidence": 0.98, "scores": {"positif": 0.98, "netral": 0.01, "negatif": 0.01}}`.

---

## 4. Format error (semua endpoint)

```json
{"error": {"code": "INVALID_INPUT", "message": "Input tidak valid.", "details": [{"field": "items.0.quantity", "issue": "Input should be greater than 0"}]}}
```
`details` hanya ada untuk `INVALID_INPUT`. Stack trace tidak pernah dikirim.

| HTTP | `code` | Kapan |
|---|---|---|
| 422 | `INVALID_INPUT` | Body bukan JSON valid, field hilang, tipe salah, `ordered_at` tanpa zona waktu, quantity ≤ 0, dsb. |
| 401 | `UNAUTHORIZED` | `X-API-Key` tidak ada atau salah (hanya bila `SERVICE_API_KEY` diisi). |
| 404 | `NOT_FOUND` | Path tidak ada. |
| 405 | `METHOD_NOT_ALLOWED` | Method salah, mis. `GET /predict`. |
| 503 | `MODEL_UNAVAILABLE` | Model utama **dan** fallback gagal dimuat, atau model chatbot/sentimen tidak ada. |
| 500 | `INTERNAL_ERROR` | Kesalahan tak terduga (detail hanya di log server). |

Catatan: item tidak dikenal **bukan** error. Item itu dimasukkan ke kategori `Lainnya` dan dicatat di `warnings`. Kegagalan Gemini juga bukan error, karena estimasi tetap dikirim dengan `customer_message.source = "template"`. Pembuatan pesan dibatasi 3,5 detik. Setelah Gemini menjawab 429, semua pesan memakai template selama 60 detik.

## 5. Hal yang perlu disepakati dengan FS
1. Siapa yang menghitung `queue_size` (usul: FS, dari Core `pos_transactions` 15 menit terakhir pada `store_id` yang sama).
2. Bila service online, `/predict` harus dipanggil dari back-end (dengan `X-API-Key`), bukan langsung dari browser. Back-end mana yang dipakai, dan origin CORS mana saja?
3. Kapan memanggil `/predict`: sekali saat bill masuk, atau diperbarui berkala.
4. Teks `warnings` hanya untuk log/debug, tidak untuk ditampilkan ke customer.
5. Apakah `/chat` dan `/sentiment` akan ditampilkan di aplikasi web.
6. `/predict-queue`: siapa yang mengirim daftar pesanan aktif dan statusnya (usul: back-end dari Core), seberapa sering dihitung ulang, dan apakah `kitchen_slots` = 5 sesuai dapur Sarkop.
7. Penggabungan: siapa yang mengisi centang menu dan batasnya (usul: pemilik/kasir di dashboard), dan di mana
   disimpan (usul: di Core, dikirim ke `/predict-queue` setiap kali). Status `hold` dikirim dari data pesanan di Core.
