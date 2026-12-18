# Kontrak API: chatbot-service (chatbot owner dan sentimen ulasan Sarkop)

> **Status: DRAFT, belum disepakati dengan tim dashboard.** Versi kontrak: `0.5.0-draft`.
>
> Perubahan 0.5.0: request `/owner/chat` boleh membawa `store` dan `period` dari tombol pilihan. Respons menambah `visual`
> (kartu angka, grafik, peringkat) dan `data_until`. Endpoint baru `GET /owner/info`. Semua tambahan bersifat opsional,
> jadi pemanggil lama tetap jalan.
>
> Perubahan 0.4.0: dipisah dari service estimasi. Skema `/owner/chat` dan `/sentiment` tidak berubah. Base URL lokal pindah ke
> port 8002, dan `/health` punya isi sendiri.

- Base URL lokal: `http://localhost:8002`
- Format: JSON (UTF-8).
- Dokumentasi interaktif: `GET /docs` (Swagger UI), skema: `GET /openapi.json`.
- Autentikasi: `/owner/chat` selalu wajib memakai header `X-Owner-Key` (isi `OWNER_API_KEY`). Bila `SERVICE_API_KEY` diisi, `/sentiment` wajib memakai `X-API-Key`. Key **jangan ditaruh di frontend**. `/health` dan `/docs` tetap terbuka.

---

## 1. `POST /owner/chat` (khusus owner)
Header wajib: `X-Owner-Key`. Halaman siap pakai: `GET /owner`, cukup ditautkan dari dashboard.

| Field request | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `message` | string | ya | 1–500 karakter. |
| `previous` | object \| null | tidak | Isi `filters` dari jawaban sebelumnya, supaya "kalau jatinangor?" dipahami. |
| `store` | string \| null | tidak | Pilihan tombol cabang: nama cabang dari `/owner/info` atau `"semua"`. |
| `period` | string \| null | tidak | Pilihan tombol periode: `hari_ini`, `kemarin`, `minggu_ini`, `7_hari`, `bulan_ini`, `bulan_lalu`, `30_hari`. |

Urutan prioritas filter: yang disebut di kalimat, lalu tombol pilihan, lalu `previous`. Jadi "jam ramai tanjung satu" tetap
Tanjung Satu walau tombol Jatinangor sedang aktif.

| Field respons | Tipe | Keterangan |
|---|---|---|
| `reply` | string | Teks siap tampil, bisa berisi baris baru. |
| `intent`, `confidence` | string, number | Hasil model intent. |
| `action` | string | `answer`, `clarify`, `refuse`, atau `unavailable` (data tidak ada atau dashboard gagal). |
| `source` | string | `gemini` atau `template`. |
| `fallback_reason` | string \| null | Alasan Gemini tidak dipakai, atau `dashboard_*` bila data gagal diambil. |
| `facts` | array of string | Fakta penjualan yang menjadi dasar jawaban. |
| `references` | array of string | Sumbernya, termasuk apakah data dari API dashboard atau `items_all.csv`. |
| `filters` | object | `intent`, `store`, `start`, `end`, `unit` yang dipakai. |
| `visual` | object \| null | Angka yang sama dengan `facts`, siap digambar: `cards` (`label`, `value` teks jadi), `chart` (`title`, `unit`, `labels`, `values`, `highlight` = indeks tertinggi), `ranking` (`title`, `rows` berisi `label`, `value`, `display`). Masing-masing bisa tidak ada. |
| `data_until` | string \| null | Tanggal terakhir yang ada datanya (YYYY-MM-DD), untuk keterangan "Data sampai …". |

Isi `visual` per topik: ringkasan omzet → 4 kartu + grafik omzet harian; tren → kartu periode, pembanding, perubahan; jam ramai
→ 2 kartu + grafik pesanan per jam; menu laris → peringkat 5 menu (atau kartu bila menanyakan satu menu); cabang → peringkat
omzet dengan persen + kartu belanja per pesanan; paket → peringkat pasangan menu; pembayaran → peringkat metode.

### `GET /owner/info` (khusus owner)
Header wajib: `X-Owner-Key`. Respons: `stores` (daftar cabang), `data_from`, `data_until`, dan `periods` (kode → label tombol).
Dipakai halaman `/owner` untuk mengisi tombol dan keterangan tanggal data.

## 2. `POST /sentiment`
Body: `{"text": "tempatnya nyaman"}` (1–2000 karakter). Respons: `{"label": "positif", "confidence": 0.98, "scores": {"positif": 0.98, "netral": 0.01, "negatif": 0.01}}`.

## 3. `GET /health`

`200 OK`:
```json
{"status": "ok", "owner_chat_ready": true, "sentiment_loaded": true, "gemini_configured": true}
```
`status` bernilai `degraded` bila chatbot owner belum aktif (`OWNER_API_KEY` kosong atau model intent tidak ada). Endpoint ini selalu menjawab `200`.

---

## 4. Format error (semua endpoint)

```json
{"error": {"code": "INVALID_INPUT", "message": "Input tidak valid.", "details": [{"field": "message", "issue": "String should have at least 1 character"}]}}
```
`details` hanya ada untuk `INVALID_INPUT`. Stack trace tidak pernah dikirim.

| HTTP | `code` | Kapan |
|---|---|---|
| 422 | `INVALID_INPUT` | Body bukan JSON valid, `message` kosong atau lebih dari 500 karakter, dsb. |
| 401 | `UNAUTHORIZED` | `X-Owner-Key` tidak ada atau salah, atau `X-API-Key` salah di `/sentiment`. |
| 503 | `OWNER_CHAT_DISABLED` | `OWNER_API_KEY` di server kosong atau kurang dari 16 karakter. |
| 503 | `MODEL_UNAVAILABLE` | Model intent atau sentimen tidak ada. |
| 404 | `NOT_FOUND` | Path tidak ada. |
| 405 | `METHOD_NOT_ALLOWED` | Method salah. |
| 500 | `INTERNAL_ERROR` | Kesalahan tak terduga (detail hanya di log server). |

Catatan: kegagalan Gemini atau dashboard **bukan** error HTTP. Chatbot tetap menjawab `200` dengan fakta apa adanya
(`source: "template"`) atau penjelasan bahwa data belum bisa diambil (`action: "unavailable"`).

## 5. Hal yang perlu disepakati dengan tim dashboard
1. Halaman chatbot di dashboard cukup menautkan `GET /owner`, atau memanggil `POST /owner/chat` dari server dashboard.
2. Kode akses owner (`OWNER_API_KEY`) hanya dipegang owner dan server, tidak ditaruh di kode frontend.
3. URL API dashboard untuk `DASHBOARD_API_URL` di server online.
