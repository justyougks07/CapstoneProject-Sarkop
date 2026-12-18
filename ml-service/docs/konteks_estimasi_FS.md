# Konteks lengkap: estimasi waktu pesanan untuk tim FS

Dokumen ini merangkum semua yang perlu tim FS ketahui untuk memakai fitur estimasi waktu dari `ml-service`. Sumber
rinci: `ml-service/docs/api-contract.md` (versi `0.5.0-draft`) dan `ml-service/README.md` bagian 4a.

> **Status: DRAFT.** Semua angka estimasi masih berasal dari label **sintetis** (`is_synthetic: true`), dan jumlah
> slot dapur (`kitchen_slots = 5`) masih **asumsi**. Akurasinya di dapur Sarkop belum diketahui. Model akan dilatih
> ulang setelah data dapur asli dikumpulkan.

---

## 1. Ringkasan

| Hal | Isi |
|---|---|
| Tujuan | Menampilkan perkiraan kapan pesanan siap di layar pelanggan (Customer Display). |
| Cara hitung | Estimasi selesai = waktu tunggu giliran di antrean dapur + waktu masak pesanan itu sendiri + waktu menyajikan. |
| Yang dihitung | Seluruh antrean dapur: pesanan yang sedang dimasak, yang menunggu, menu yang bisa dimasak sekaligus, dan pesanan yang ditahan (hold). |
| Endpoint utama | `POST /predict-queue` (baru, DRAFT) |
| Endpoint lama | `POST /predict` (sudah dipakai FS, **tidak berubah** perilaku maupun skemanya) |
| Endpoint pendukung | `GET /menu-items` (daftar menu untuk opsi centang), `GET /health` |
| Versi service | `0.5.0` |

**Perbedaan `/predict` dan `/predict-queue`:**

| | `/predict` | `/predict-queue` |
|---|---|---|
| Input | Satu bill | Semua pesanan aktif di toko |
| Beban dapur | Hanya `queue_size` (jumlah bill 15 menit terakhir) | Isi antrean lengkap: status, waktu mulai masak, menu tiap pesanan |
| Penggabungan menu sama | Tidak | Ya, bila aturan `batching` dikirim |
| Pesanan hold | Tidak | Ya |
| Output | Satu estimasi + pesan Gemini (opsional) | Estimasi semua pesanan aktif, posisi antrean, jam siap |
| Status | Dipakai | DRAFT, belum dipakai FS |

---

## 2. Alur sistem

```
Kasir/POS (Core)  ──►  Back-end FS  ──POST /predict-queue──►  ml-service
                          │                                       │
                          │◄──────────── estimasi tiap pesanan ───┘
                          ▼
               Customer Display (monitor pelanggan)
               Dashboard pemilik (pengaturan penggabungan)
```

1. Back-end FS mengambil **semua pesanan aktif** di satu toko dari Core, berikut status dapurnya.
2. Back-end FS mengambil **pengaturan penggabungan** yang disimpan pemilik (menu yang dicentang dan batasnya).
3. Back-end FS memanggil `POST /predict-queue` dengan header `X-API-Key`.
4. Hasilnya ditampilkan di Customer Display.

Di dalam ml-service, setiap panggilan melalui langkah ini:
1. Keluarkan pesanan `hold` dari antrean.
2. Urutkan pesanan menurut `ordered_at` (FIFO).
3. Cek penggabungan: apakah menu yang dicentang bisa ikut wajan pesanan di depannya.
4. Jadwalkan ke `kitchen_slots` (5) slot dapur.
5. Model menghitung rentang menit dan jam siap.

**Penting:** ml-service **tidak menyimpan** data apa pun antar panggilan. Status hold dan aturan penggabungan harus
dikirim lengkap setiap kali.

---

## 3. Aturan umum

- **Base URL lokal:** `http://localhost:8000`. Swagger UI: `GET /docs`.
- **Autentikasi:** bila `SERVICE_API_KEY` diisi di server, `/predict`, `/predict-queue`, `/menu-items`, `/chat`, dan
  `/sentiment` wajib memakai header `X-API-Key`. **Panggil dari back-end, jangan dari browser**, supaya key tidak bocor.
- **Waktu:** ISO 8601 **wajib dengan zona waktu**, mis. `2026-12-14T19:30:00+08:00`. Tanpa zona waktu = error 422.
- **Kolom opsional bernilai `null`:** dilewati, tidak membuat error, dan tidak diganti angka bawaan.
- **Kolom wajib** (`store_id`, `now`, `orders`, `order_id`, `ordered_at`, `items`) tetap wajib, karena tanpa itu
  tidak ada yang bisa dihitung.
- **Teks `warnings`** hanya untuk log/debug. **Jangan ditampilkan ke pelanggan.**
- **Item tidak dikenal bukan error.** Item dimasukkan ke kategori `Lainnya` dan dicatat di `warnings`.

---

## 4. `POST /predict-queue` (DRAFT)

### 4.1 Request

| Field | Tipe | Wajib | Aturan |
|---|---|---|---|
| `store_id` | string | ya | 1–64 karakter, sama dengan `store_id` di Core. |
| `now` | datetime | ya | Waktu sekarang, dengan zona waktu. |
| `orders` | array | ya | 1–200 pesanan **aktif** (belum selesai) di toko ini. |
| `orders[].order_id` | string | ya | 1–64 karakter, unik. Boleh dikirim dengan nama `transaction_code`. |
| `orders[].ordered_at` | datetime | ya | Jam pesanan masuk. Tidak boleh lebih dari 1 menit setelah `now`. |
| `orders[].items` | array | ya | `item_name` (1–200 karakter) dan `quantity` (> 0, ≤ 100), sama seperti `/predict`. |
| `orders[].status` | string/null | tidak | `waiting`, `cooking`, atau `hold`. `null` = ditentukan dari urutan FIFO dan slot dapur. |
| `orders[].started_at` | datetime/null | tidak | Jam mulai dimasak. Hanya untuk `cooking`. |
| `target_order_id` | string/null | tidak | Bila diisi, hanya estimasi pesanan ini yang dikembalikan. |
| `batching` | object/null | tidak | Aturan penggabungan. `null` = tanpa penggabungan. |
| `batching.items` | array/null | tidak | Opsi centang menu (maks. 500). `null`, kosong, atau tidak ada yang dicentang = penggabungan tidak dipakai. |
| `batching.items[].item_name` | string/null | tidak | Nama menu dari `GET /menu-items`. `null` = baris dilewati. |
| `batching.items[].checked` | boolean/null | tidak | Tidak dikirim = dicentang. `false` atau `null` = dilewati. |
| `batching.items[].max_portions` | integer/null | tidak | Porsi maksimal sekali masak (1–100). `null` = tanpa batas. |
| `batching.allow_overtake` | boolean/null | tidak | Izin penyalipan. `false` = hanya boleh bergabung tanpa menyalip. `null` = dilewati. |
| `batching.max_overtake_orders` | integer/null | tidak | Batas antrean: berapa pesanan menunggu yang boleh disalip (0–200). `null` = tanpa batas. |
| `batching.join_window_minutes` | number/null | tidak | Boleh ikut wajan yang sudah mulai dimasak sampai X menit setelah mulai (0–30). `null` = hanya bergabung dengan pesanan yang belum dimasak. |

Menu yang dikirim dua kali di `batching.items` tidak membuat error: digabung, dan batas porsi terkecil yang dipakai.
FS boleh mengirim **seluruh daftar menu** beserta centangnya, atau **hanya menu yang dicentang**.

### 4.2 Response `200 OK`

| Field | Tipe | Keterangan |
|---|---|---|
| `method` | string | `model`, `simulation`, `fallback` (model gagal dimuat, memakai simulasi), atau `none` (tidak ada yang diestimasi, mis. target sedang hold). |
| `model_version` | string | Mis. `eta-queue-20261218093917-synthetic`. |
| `is_synthetic` | boolean | `true` selama label sintetis. |
| `kitchen_slots` | integer | Asumsi jumlah pesanan yang dimasak bersamaan (5). |
| `warnings` | array of string | Hanya untuk log. |
| `held_order_ids` | array of string | Pesanan berstatus `hold`; tidak ada di `estimates`. |
| `estimates[].order_id` | string | |
| `estimates[].position_in_queue` | integer | Posisi di antrean aktif, mulai 1. |
| `estimates[].queue_status` | string | `cooking` atau `waiting`. |
| `estimates[].estimate_minutes` | integer | Menit **sejak dipesan** (bukan sisa waktu). |
| `estimates[].range_min`, `range_max` | integer | Rentang "sekitar X–Y menit sejak dipesan". |
| `estimates[].estimated_ready_at` | datetime | Perkiraan jam siap, dibulatkan ke menit, zona waktu sama dengan `now`. |
| `estimates[].batched_with` | array of string | `order_id` lain yang (sebagian) menunya dimasak sekaligus dengan pesanan ini. |
| `estimates[].status_source` | string | `input` (status dari FS) atau `antrean` (status `null`, ditentukan dari FIFO). |

### 4.3 Aturan antrean

**Hold**
- Pesanan `hold` tidak ikut beban antrean dan tidak diestimasi. Muncul di `held_order_ids`.
- Bila `target_order_id` sedang hold: `estimates` kosong, `method: "none"`, dan ada peringatan.
- Begitu hold dilepas, kirim lagi dengan status `waiting` atau `cooking`. Estimasinya muncul kembali.

**Penggabungan dan penyalipan.** Pesanan P yang menunggu boleh ikut wajan pesanan Q di depannya bila **semua** syarat
terpenuhi:
1. P punya menu yang **dicentang** dan menu itu juga ada di Q. **Hanya menu itu** yang ikut wajan Q.
2. Total porsi menu itu tidak melebihi `max_portions`.
3. Q belum mulai dimasak, atau baru mulai dalam `join_window_minutes`.
4. Bila P harus menyalip pesanan lain: `allow_overtake` tidak `false`, dan jumlah yang disalip ≤ `max_overtake_orders`.
5. P selesai **lebih cepat** daripada menunggu giliran sendiri. Jadi penggabungan praktis hanya terjadi **saat dapur
   penuh**; bila ada slot kosong, pesanan langsung dimasak.

Bila salah satu syarat tidak terpenuhi, P **tidak menyalip** dan tetap di urutannya.

Akibatnya:
- Menu yang digabung dihitung sebagai menu terberat + tambahan per porsi, **bukan dijumlahkan**.
- Bila semua menu P ikut wajan, P dan Q mendapat **jam siap yang sama**.
- Menu lain di P yang tidak dicentang atau tidak ada di Q **tetap mengantre** di posisi P. P siap saat bagian
  terakhirnya selesai.
- Q bisa mundur sedikit karena porsinya bertambah. Pesanan lain bisa ikut bergeser sedikit.
- Satu pesanan hanya ikut satu wajan.
- Keputusan ini dihitung ulang **setiap kali endpoint dipanggil**.

**Sistem hanya memperkirakan, tidak mengatur dapur.** Bila juru masak tidak benar-benar menggabungkan wajan,
estimasi pesanan yang digabung akan terlalu cepat.

**Tanpa `batching`:** estimasi sebuah pesanan hanya dihitung dari pesanan di depannya, jadi pesanan baru tidak
mengubah estimasi pesanan yang sudah ada.

### 4.4 Contoh request

Lima pesanan sedang dimasak (5 slot penuh), TRX-0107 ditahan, TRX-0108 memesan nasi goreng (sama dengan TRX-0106) dan
teh (tidak dicentang).

```json
{
  "store_id": "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e",
  "now": "2026-12-14T19:30:00+08:00",
  "orders": [
    {"order_id": "TRX-0101", "ordered_at": "2026-12-14T19:24:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}], "status": "cooking", "started_at": "2026-12-14T19:25:00+08:00"},
    {"order_id": "TRX-0102", "ordered_at": "2026-12-14T19:25:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}], "status": "cooking", "started_at": "2026-12-14T19:26:00+08:00"},
    {"order_id": "TRX-0103", "ordered_at": "2026-12-14T19:26:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}], "status": "cooking", "started_at": "2026-12-14T19:27:00+08:00"},
    {"order_id": "TRX-0104", "ordered_at": "2026-12-14T19:27:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}], "status": "cooking", "started_at": "2026-12-14T19:28:00+08:00"},
    {"order_id": "TRX-0105", "ordered_at": "2026-12-14T19:28:00+08:00", "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 1}], "status": "cooking", "started_at": "2026-12-14T19:29:00+08:00"},
    {"order_id": "TRX-0106", "ordered_at": "2026-12-14T19:29:00+08:00", "items": [{"item_name": "Nasi Goreng Beef Shortplate", "quantity": 1}], "status": "waiting"},
    {"order_id": "TRX-0107", "ordered_at": "2026-12-14T19:29:00+08:00", "items": [{"item_name": "Indomie Goreng Jumbo Special", "quantity": 1}], "status": "hold"},
    {"order_id": "TRX-0108", "ordered_at": "2026-12-14T19:30:00+08:00", "items": [{"item_name": "Nasi Goreng Beef Shortplate", "quantity": 1}, {"item_name": "Teh Susu Creamy", "quantity": 1}], "status": "waiting"}
  ],
  "batching": {
    "items": [
      {"item_name": "Nasi Goreng Beef Shortplate", "checked": true, "max_portions": 3},
      {"item_name": "Nasi Beef Shortplate", "checked": false, "max_portions": null}
    ],
    "allow_overtake": true,
    "max_overtake_orders": 1,
    "join_window_minutes": null
  }
}
```

### 4.5 Contoh response (asli, dari service lokal)

```json
{
  "method": "model",
  "model_version": "eta-queue-20261218093917-synthetic",
  "is_synthetic": true,
  "kitchen_slots": 5,
  "warnings": ["1 pesanan hold tidak dihitung di antrean: TRX-0107", "1 pesanan digabung dengan pesanan lain yang menunya sama. Aturan penggabungan dari request; model belum dilatih dengan data penggabungan nyata."],
  "held_order_ids": ["TRX-0107"],
  "estimates": [
    {"order_id": "TRX-0101", "position_in_queue": 1, "queue_status": "cooking", "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:35:00+08:00", "batched_with": [], "status_source": "input"},
    {"order_id": "TRX-0102", "position_in_queue": 2, "queue_status": "cooking", "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:36:00+08:00", "batched_with": [], "status_source": "input"},
    {"order_id": "TRX-0103", "position_in_queue": 3, "queue_status": "cooking", "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:37:00+08:00", "batched_with": [], "status_source": "input"},
    {"order_id": "TRX-0104", "position_in_queue": 4, "queue_status": "cooking", "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:38:00+08:00", "batched_with": [], "status_source": "input"},
    {"order_id": "TRX-0105", "position_in_queue": 5, "queue_status": "cooking", "estimate_minutes": 11, "range_min": 8, "range_max": 14, "estimated_ready_at": "2026-12-14T19:39:00+08:00", "batched_with": [], "status_source": "input"},
    {"order_id": "TRX-0106", "position_in_queue": 6, "queue_status": "waiting", "estimate_minutes": 14, "range_min": 11, "range_max": 17, "estimated_ready_at": "2026-12-14T19:43:00+08:00", "batched_with": ["TRX-0108"], "status_source": "input"},
    {"order_id": "TRX-0108", "position_in_queue": 7, "queue_status": "waiting", "estimate_minutes": 13, "range_min": 10, "range_max": 16, "estimated_ready_at": "2026-12-14T19:43:00+08:00", "batched_with": ["TRX-0106"], "status_source": "input"}
  ]
}
```

Tanpa `batching`, request yang sama memberi TRX-0106 siap 19.42 dan TRX-0108 siap 19.44. Dengan penggabungan,
keduanya siap 19.43. Teh TRX-0108 tidak dicentang, jadi tetap mengantre, tetapi selesai lebih dulu daripada nasi
gorengnya.

### 4.6 Error

Format sama untuk semua endpoint:

```json
{"error": {"code": "INVALID_INPUT", "message": "Input tidak valid.", "details": [{"field": "now", "issue": "Input should have timezone info"}]}}
```

| HTTP | `code` | Kapan |
|---|---|---|
| 422 | `INVALID_INPUT` | Field wajib hilang, tipe salah, waktu tanpa zona waktu, `order_id` ganda, `target_order_id` tidak ada di `orders`, `ordered_at` setelah `now`, `started_at` tanpa `cooking`, angka di luar batas (mis. `max_portions: 0`), field tak dikenal. |
| 401 | `UNAUTHORIZED` | `X-API-Key` tidak ada atau salah. |
| 503 | `MODEL_UNAVAILABLE` | Artefak `models/queue/` tidak ada. `/predict` tetap jalan. |
| 500 | `INTERNAL_ERROR` | Kesalahan tak terduga (detail hanya di log server). |

---

## 5. `GET /menu-items` (DRAFT)

Daftar 362 menu dari profil waktu masak, yang dibangun dari pemetaan menu tim DS. Dipakai untuk opsi centang
"boleh digabung" di dashboard. Memakai `X-API-Key` bila diaktifkan.

```json
{
  "is_synthetic": true,
  "note": "Nilai kategori berasal dari aturan sintetis di config, belum diukur di dapur Sarkop. ...",
  "items": [
    {"item_name": "Americano", "category": "Lainnya", "base_minutes": 1.0, "per_extra_qty_minutes": 0.75, "source": "category_rule"}
  ]
}
```

- Diurutkan per `category`, lalu nama.
- `source`: `category_rule` (aturan kategori) atau `manual` (dari `config/menu_time_overrides.csv`).
- **Catatan:** beberapa menu masih salah kategori dari pemetaan DS, mis. Americano dan Indomie Rendang Jumbo masuk
  `Lainnya`. Tampilkan apa adanya; perbaikannya di sisi DS.

---

## 6. `POST /predict` (sudah dipakai, tidak berubah)

Untuk satu bill. Request: `store_id`, `ordered_at`, `items`, opsional `queue_size` dan `include_message`. Respons
memuat `estimate_minutes`, `range_min`, `range_max`, `method`, `model_version`, `is_synthetic`, `warnings`, dan
`customer_message` (pesan Gemini dengan fallback template bila `include_message: true`). Skema lengkap ada di
`docs/api-contract.md` bagian 1.

Contoh respons asli:

```json
{"estimate_minutes": 11, "range_min": 9, "range_max": 14, "method": "model", "model_version": "eta-20261218093915-synthetic", "is_synthetic": true, "warnings": ["queue_size tidak dikirim; memakai rata-rata historis toko pada jam ini."], "customer_message": null}
```

---

## 7. Tampilan di Customer Display

Rancangan visual ada di desain "Customer Display Sarkop - estimasi antrean" (papan Customer Display, menu digabung
dan hold, Cara estimasi dihitung, Pengaturan penggabungan, Catatan FS).

### 7.1 Pemetaan field ke tampilan

| Di layar | Field |
|---|---|
| Nomor pesanan | `order_id` |
| Antrean ke-N | `position_in_queue` |
| Label Dimasak / Menunggu giliran | `queue_status` (`cooking` / `waiting`) |
| "Estimasi sekitar X–Y menit sejak dipesan" | `range_min`, `range_max` |
| "Perkiraan siap sekitar 19.43" | `estimated_ready_at` (ambil jam:menit) |
| Label "(simulasi)" | tampilkan selama `is_synthetic: true` |
| Garis biru + "Dimasak bersama #108" | `batched_with` tidak kosong |
| Kartu abu-abu "Pesanan ditahan sementara" | `order_id` ada di `held_order_ids` |

### 7.2 Mode tampilan

- **Kartu besar** (≤ 8 pesanan aktif): satu kartu per pesanan, dua atau empat kolom.
- **Daftar ringkas** (> 8 pesanan aktif): dua kolom, "Sedang dimasak" dan "Menunggu giliran". Setiap baris berisi
  nomor, menu utama + jumlah menu lain, posisi antrean, rentang menit, dan jam siap.
- Ukuran rancangan 1280×800. Bila monitor Sarkop 1920×1080, tata letak perlu disesuaikan.

### 7.3 Teks yang disarankan

| Situasi | Teks |
|---|---|
| Normal | "Estimasi sekitar 10–16 menit sejak dipesan · Perkiraan siap sekitar 19.43 (simulasi)" |
| Semua menu digabung | "Dimasak bersama #106 · siap bersamaan" |
| Sebagian menu digabung | "Nasi goreng dimasak bersama #106" (jangan tulis "siap bersamaan"; cek apakah `estimated_ready_at` sama) |
| Hold | "Pesanan ditahan sementara. Estimasi muncul lagi setelah dilanjutkan." |
| Service gagal (503/500/timeout) | Sembunyikan estimasi, tampilkan status saja. Jangan tampilkan pesan error mentah. |

### 7.4 Yang tidak ditampilkan ke pelanggan

`warnings`, `method`, `model_version`, `status_source`, `kitchen_slots`.

---

## 8. Dashboard pemilik: pengaturan penggabungan

Halaman yang diusulkan (lihat papan "Pengaturan penggabungan" di desain):

- **Daftar menu** dari `GET /menu-items`, dikelompokkan per kategori, dengan kotak pencarian.
- Per menu: **centang** "boleh dimasak sekaligus" dan **maks porsi** (kosong = tanpa batas).
- **Izinkan menyalip antrean** (sakelar) → `allow_overtake`.
- **Boleh menyalip paling banyak N pesanan** → `max_overtake_orders` (kosong = tanpa batas).
- **Ikut wajan yang sudah mulai dimasak** (sakelar + menit) → `join_window_minutes` (mati = `null`).
- Status hold **tidak** diatur di sini; diambil dari data pesanan di kasir.

Pengaturan ini disimpan di Core (usul), lalu dikirim sebagai objek `batching` setiap kali `/predict-queue` dipanggil.

---

## 9. Contoh integrasi di back-end (pseudo-code)

```js
// Dipanggil saat pesanan masuk, status berubah, hold dipasang/dilepas, atau berkala.
async function refreshEstimates(storeId) {
  const orders = await core.getActiveOrders(storeId);       // belum selesai, termasuk yang hold
  const rules = await core.getBatchingSettings(storeId);    // centang menu + batas, boleh null

  const body = {
    store_id: storeId,
    now: new Date().toISOString(),                          // ISO 8601 dengan zona waktu
    orders: orders.map(o => ({
      order_id: o.transaction_code,
      ordered_at: o.occurred_at,
      items: o.items.map(i => ({ item_name: i.item_name, quantity: i.quantity - (i.returned_quantity ?? 0) })),
      status: o.kitchen_status ?? null,                    // "waiting" | "cooking" | "hold" | null
      started_at: o.kitchen_status === "cooking" ? (o.cooking_started_at ?? null) : null,
    })),
    batching: rules ?? null,
  };

  const res = await fetch(`${ML_SERVICE_URL}/predict-queue`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": process.env.ML_SERVICE_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) return null;                                 // tampilkan status tanpa estimasi
  return res.json();
}
```

Nama kolom Core di atas (`kitchen_status`, `cooking_started_at`) hanya contoh. Sesuaikan dengan skema Core yang
sebenarnya. Bila Core belum mencatat status dapur, kirim `status: null`; posisi akan ditentukan dari urutan FIFO.

---

## 10. Keterbatasan yang perlu diketahui

1. **Label sintetis.** Model dilatih dari simulasi, bukan data dapur asli. Jangan klaim estimasi sudah akurat.
2. **`kitchen_slots = 5` masih asumsi.** Belum dikonfirmasi ke Sarkop.
3. **Satu bill dianggap dimasak di satu slot.** Bill 8 porsi dihitung sekitar 13 menit. Di dapur nyata mungkin
   dikerjakan dua orang.
4. **Antrean panjang (mis. 15 bill dengan 3–8 menu):** model **meremehkan** waktu tunggu bill paling belakang, sampai
   sekitar 8 menit dibanding simulasi, dan urutan jam siapnya bisa tidak masuk akal. Penyebabnya: data latihan hampir
   tidak pernah punya antrean sepanjang itu. Pengaman yang otomatis beralih ke simulasi untuk kondisi ini **belum
   dibuat**.
5. **Penggabungan belum divalidasi.** Model tidak dilatih ulang untuk fitur ini, dan manfaatnya belum bisa diukur
   karena belum ada data dapur yang mencatat penggabungan. Pada bill berisi banyak menu, efeknya kecil (±1–2 menit).
6. **Pemetaan menu DS** masih menaruh beberapa menu di `Lainnya` (waktu masak 1 menit), sehingga estimasinya terlalu
   singkat untuk menu itu.

---

## 11. Yang perlu disepakati dengan FS

1. Siapa yang mengirim daftar pesanan aktif dan statusnya (usul: back-end dari data Core, bukan browser).
2. Apakah Core bisa mencatat **status dapur** (`waiting` / `cooking` / `hold`) dan **jam mulai dimasak**.
3. Kapan `/predict-queue` dipanggil: saat pesanan masuk, saat status berubah, dan/atau berkala (mis. tiap 30–60 detik).
4. Di mana pengaturan penggabungan disimpan (usul: Core) dan siapa yang mengisinya (usul: pemilik di dashboard).
5. Apakah posisi antrean dan jam siap ditampilkan, atau cukup rentang menit.
6. Ukuran monitor di Sarkop (1280×800 atau 1920×1080).
7. Apakah Customer Display tetap memakai `/predict` sampai `/predict-queue` disetujui, atau langsung pindah.

---

## 12. Menjalankan ml-service secara lokal

```bash
cd ml-service
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                   # isi SERVICE_API_KEY bila ingin menguji X-API-Key

python -m estimator.preprocess     # (opsional) profil waktu masak; butuh data transaksi lokal
python -m estimator.train          # latih ulang /predict dan model antrean -> models/, models/queue/
uvicorn app.main:app --reload --port 8000
# Swagger: http://localhost:8000/docs
```

Tes: `python -m pytest` → 157 passed. File `.env` dan data transaksi tidak ikut di repo.
