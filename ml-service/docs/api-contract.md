# Kontrak API — ml-service Estimasi Waktu Pesanan

> **Status: DRAFT, belum disepakati dengan tim FS.** Perubahan nama field atau kode
> error masih mungkin. Versi kontrak: `0.2.0-draft`.
>
> Perubahan 0.2.0: endpoint baru `POST /chat` dan `POST /sentiment`, header `X-API-Key` (bila diaktifkan), dan kode
> error `UNAUTHORIZED`. Skema `/predict` tetap.
>
> Perubahan 0.1.1 (perilaku saja, skema tetap): pesan menyebut "sejak dipesan", pesan yang sama dilayani dari
> cache, dan ada alasan fallback baru `busy`.

- Base URL lokal: `http://localhost:8000`
- Format: JSON (UTF-8). Waktu memakai ISO 8601 **dengan zona waktu** (contoh `2026-12-14T12:30:00Z` atau `2026-12-14T20:30:00+08:00`).
- Dokumentasi interaktif: `GET /docs` (Swagger UI), skema: `GET /openapi.json`.
- Autentikasi: bila `SERVICE_API_KEY` diisi di server, `/predict`, `/chat`, dan `/sentiment` wajib memakai header `X-API-Key`. Key hanya untuk back-end, **jangan ditaruh di frontend**. `/health`, `/model-info`, dan `/docs` tetap terbuka. CORS diatur lewat env `CORS_ALLOW_ORIGINS`.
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
