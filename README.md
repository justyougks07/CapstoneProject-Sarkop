# Ekosistem Digital Warung Sarkop — Portal, KDS, Customer Display & Dashboard (Capstone Asah 2026 · A26-CS080)

Aplikasi web terpadu untuk mitra UMKM **Sarkop** berbasis **React 19 + Vite 8 + Supabase Realtime (WebSocket `postgres_changes` + Authentication & Row Level Security)** yang terintegrasi dengan layanan **Estimasi Waktu ML (`ml-service`)** dan **Dashboard Analitik & Asisten AI (Streamlit)**.

Repositori ini merupakan bagian dari proyek Capstone **Asah 2026 led by Dicoding supported by GoTo** oleh **Tim A26-CS080**:
- **Branch `main`** *(branch ini)* — Aplikasi Web Terpadu: **Portal Utama (`/`)**, **Kitchen Display System (`/kds`)**, **Customer Display Desktop & QR Meja Mobile (`/customer`)**, serta **Dashboard Embed (`/dashboard`)** (AI Full-Stack).
- **Branch [`dashboard`](https://github.com/justyougks07/CapstoneProject-Sarkop/tree/dashboard)** — Pipeline Data Science, Dashboard Analitik Streamlit 7 halaman ([Live Dashboard](https://capstoneproject-sarkop-dfnxxz5rsrjoedwpn2rnfj.streamlit.app/)), API publik FastAPI, dan dokumentasi analisis DS.
- **Branch [`leo`](https://github.com/justyougks07/CapstoneProject-Sarkop/tree/leo)** — Modul `ml-service` (Next-Gen AI: estimasi durasi pesanan `/predict-queue`, `/predict`, `/menu-items`, klasifikasi intent, dan RAG).

---

## Fitur Utama

### 1. Portal Layanan Terpadu (`/` atau `/portal`)
- Satu pintu akses menuju **Dashboard Penjualan & AI (`/dashboard`)**, **Kitchen Display System (`/kds`)**, **Customer Display (`/customer`)**, serta tautan dokumentasi Swagger REST API **ML Service**.
- Dilengkapi pemeriksaan kesehatan layanan (*health check*) otomatis dan tombol **Cek Status**, indikator akun aktif, serta sakelar tema siang/malam.

### 2. Kitchen Display System (`/kds`)
- **Autentikasi Checker & Guard Rute:** Melindungi operasional dapur melalui Supabase Auth (`KdsLoginPage.jsx`) dengan kebijakan RLS (`docs/staging-policies.md`).
- **Pelacakan Status Per Unit, Timer Estimasi ML & Hitung Mundur Otomatis:**
  - Status item berjalan bertahap (`Antrean → Disiapkan → Dimasak → Siap Saji → Selesai`) dan dicatat ke `pos_item_status_events` untuk pelacakan durasi tiap tahap.
  - Setiap kartu bill menampilkan **timer mundur estimasi ML / SLA** yang otomatis berubah warna (**Hijau** aman, **Amber** mendekati target, **Merah `+MM:SS`** melewati target).
  - Status bill hanya terdiri dari **`Dalam Proses`** dan **`Selesai`** yang dihitung dinamis. Saat seluruh item aktif pada satu bill selesai, panel **`FINALISASI OTOMATIS`** menjalankan hitung mundur **10 detik** berbasis *timestamp* `done_at` terbaru (tetap akurat meski halaman di-*refresh*) sebelum otomatis berpindah ke **`Selesai`**.
  - Mendukung interaksi **klik**, **geser kanan** (langsung selesai 1 unit), **geser kiri** (*smart undo* ke tahap sebelumnya), **tahan / klik kanan** (*ItemHoldMenu* untuk lompat status, target 1 item / semua unit, aksi *batch*, atau selesaikan seluruh bill), dan **geser kanan pada header bill**.
- **Bilah Utilitas Bawah (`KdsFooter`) & Personalisasi (`P`):**
  - **Mode Klik Checklist:** pilih antara **Bertahap** atau **Langsung Selesai** (1× klik langsung menandai item selesai).
  - **Ukuran Kartu Bill:** pilih **Standar**, **Besar** *(default)*, atau **Ekstra** agar nyaman dibaca dan disentuh di monitor dapur.
  - Menyediakan kontrol suara bel (Web Audio API), ganti tema **Daylight Pass (Terang)** ↔ **Night Service (Gelap)** (`D`), layar penuh (`F`), **Tutorial**, dan pintasan cepat ke **Customer Display**.
- **Manajemen Sesi Tampilan (`S`):** Buka/tutup sesi shift secara manual (tetap aktif saat *refresh*) dengan pilihan cakupan **Sejak Buka** atau **Semua Hari Ini**, serta pemilih cabang aktif (`stores`).
- **Rekap Produksi (`B`) & *Cross-Highlighting*:** Panel kanan dengan tab **Per Menu** dan **Antrian Pintar**; klik nama menu untuk menyorot seluruh kartu bill yang memuat menu tersebut.
- **Riwayat & Log Durasi (`R`):** Drawer geser kanan menampilkan daftar bill `Selesai` beserta durasi penyelesaian dan rincian event.
- **Tata Letak Fleksibel & Mode Tutorial Interaktif:** Mendukung *drag-and-drop* urutan kartu (`react-grid-layout`) dan panduan *spotlight* 6 tahap menggunakan data dummy lokal (`src/utils/tutorialDummy.js`) tanpa mengubah database asli.

### 3. Customer Display (`/customer` atau `/display`)
- **Monitor Area Tunggu Desktop (`/customer`):** Menampilkan kartu antrean aktif dengan **estimasi waktu tunggu dinamis** dari `ml-service` (`POST /predict-queue`, otomatis *fallback* deterministik bila layanan ML offline), estimasi per item (`± X mnt`), serta spanduk **`PESANAN SELESAI`** dengan hitung mundur hilang otomatis dari layar.
- **Mode Ponsel QR Meja (`/customer?meja=04`):** Pada layar ponsel (`≤ 768px`) atau via parameter `?meja=<nomor>`, tampilan mengunci fokus pada **`MONITORING MEJA ANDA`** sehingga pelanggan hanya melihat pesanan mejanya sendiri.
- **Mode Preview Demo (`/customer?demo=1`):** Memungkinkan pengujian tampilan desktop maupun mobile QR (`/customer?demo=1&meja=04`) dengan dataset contoh secara langsung.

### 4. Dashboard Penjualan & Asisten AI (`/dashboard`)
- Menanamkan Dashboard Analitik Penjualan Streamlit (7 halaman: KPI omzet & AOV, perbandingan cabang, *rush hour* 5 shift, heatmap hari×jam, menu terlaris, pasangan menu/*bundling*, serta **Asisten AI**) langsung di dalam aplikasi web melalui `VITE_DASHBOARD_UI_URL`, dilengkapi tombol **Buka Tab Baru** dan navigasi kembali ke Portal.

---

## Panduan Penggunaan

> Panduan penggunaan lengkap (PDF 12 halaman disertai 10 tangkapan layar aplikasi final, arti setiap indikator, warna SLA, dan pesan sistem) tersedia pada **[docs/user-guideline.pdf](docs/user-guideline.pdf)** atau baca langsung via **[Google Drive](https://drive.google.com/file/d/1qDG0gPUfDk_QgE55tQHNzznHGGrbb65a/view?usp=sharing)**.

Ringkasan alur cepat:

1. **Buka Portal Utama (`/`):** Pilih kartu layanan (**Dashboard Penjualan & AI**, **Kitchen Display System**, atau **Customer Display**) dan cek status layanan melalui tombol **Cek Status**.
2. **Login Checker & Buka Sesi (`/kds`):** Masuk menggunakan akun checker Supabase Auth, pilih cabang aktif di header kiri, lalu klik **Buka Sesi Baru (Mulai Sekarang)** atau **Buka Sesi (Semua Hari Ini)**.
3. **Verifikasi Pesanan di KDS:** Klik baris item (mode *Bertahap* / *Langsung Selesai*), geser kanan untuk langsung selesai 1 unit, geser kiri untuk *smart undo*, tahan/klik kanan untuk *Menu Aksi Cepat* (*batch* / lompat status), atau geser kanan pada header bill untuk menyelesaikan seluruh bill.
4. **Personalisasi & Tutorial:** Gunakan `KdsFooter` di bagian bawah untuk membuka **Personalisasi (`P`)**, mengganti tema **Daylight Pass ↔ Night Service (`D`)**, menyalakan/mematikan bel, atau mencoba **Mode Tutorial** dengan data dummy aman.
5. **Pantau Customer Display & Dashboard:** Buka `/customer` (atau `/customer?demo=1` / `/customer?meja=04`) untuk papan antrean pelanggan, serta `/dashboard` untuk analitik penjualan & Asisten AI.

### Pintasan Keyboard KDS
| Tombol | Fungsi |
| :--- | :--- |
| `1` / `2` / `3` | Filter `Semua` / `Dalam Proses` / `Selesai` |
| `S` | Buka / tutup panel Manajemen Sesi |
| `P` | Buka / tutup panel Personalisasi (Mode Klik & Ukuran Kartu) |
| `D` | Ganti tema *Daylight Pass* ↔ *Night Service* |
| `B` | Lipat / buka panel Rekap Produksi |
| `R` | Buka / tutup drawer Riwayat Selesai |
| `F` | Masuk / keluar mode Layar Penuh |
| `Esc` | Reset sorotan menu, tutup panel/drawer, kembali ke filter `Dalam Proses` |

---

## Struktur Proyek (`main`)

```text
public/
└── _redirects                           # Aturan rewrite SPA untuk deployment Netlify
src/
├── App.jsx                              # Router (/, /kds, /customer, /dashboard) & guard Supabase Auth
├── assets/
│   └── sarkop-icon.jpg                  # Ikon & favicon resmi Warung Sarkop
├── components/
│   ├── AllDaySummary.jsx                # Panel Rekap Produksi (Per Menu & Antrian Pintar)
│   ├── BillCard.jsx                     # Kartu bill KDS, timer ML/SLA, checklist & gestur swipe/hold
│   ├── CustomerBillCard.jsx             # Kartu pesanan pelanggan (estimasi ML & banner selesai)
│   ├── CustomerProductionSidebar.jsx    # Sidebar ringkasan produksi Customer Display
│   ├── HistoryDrawer.jsx                # Drawer riwayat pesanan selesai & durasi event
│   ├── ItemHoldMenu.jsx                 # Menu aksi cepat (lompat status, batch & selesaikan bill)
│   ├── KdsFooter.jsx                    # Bilah utilitas bawah (KPI, Personalisasi, tema, Tutorial, Customer)
│   ├── KdsHeader.jsx                    # Header cabang, filter status, sesi, rekap, riwayat & keluar
│   ├── StatsRow.jsx                     # Metrik operasional dapur & rata-rata durasi
│   ├── StatusFilters.jsx                # Segmented filter status bill
│   ├── TutorialBanner.jsx               # Banner kontrol Mode Tutorial
│   └── TutorialCoach.jsx                # Spotlight walkthrough interaktif 6 tahap
├── hooks/
│   ├── useDisplaySession.js             # Manajemen sesi tampilan KDS (persisten lokal)
│   ├── useEtaEstimates.js               # Hook estimasi waktu tunggu ML (/predict-queue + fallback)
│   ├── useKdsOrders.js                  # Sinkronisasi data, Realtime WebSocket & mutasi status
│   ├── useKdsPreferences.js             # Preferensi mode klik checklist & ukuran kartu
│   ├── useLiveClock.js                  # Jam digital & ticker SLA/countdown
│   ├── useSimOrders.js                  # Simulasi pesanan lokal untuk pengujian
│   ├── useTheme.js                      # Dual-mode Daylight Pass / Night Service
│   └── useTutorialOrders.js             # State & alur data dummy Mode Tutorial
├── lib/supabaseClient.js                # Inisialisasi client Supabase & validasi keamanan key
├── pages/
│   ├── PortalPage.jsx                   # Portal layanan terpadu (/ & /portal)
│   ├── KdsLoginPage.jsx                 # Halaman login akun checker
│   ├── KdsPage.jsx                      # Halaman utama KDS (/kds, react-grid-layout)
│   ├── CustomerDisplayPage.jsx          # Halaman Customer Display (/customer, ?meja=, ?demo=1)
│   └── DashboardEmbedPage.jsx           # Halaman embed Dashboard Streamlit (/dashboard)
├── services/
│   ├── etaClient.js                     # Klien HTTP ML Service (/predict-queue) & fallback
│   └── kdsRepository.js                 # Query tabel stores, transaksi, item & event + Realtime
├── styles/kds.css                       # Sistem desain Swiss Expo Pass & responsif mobile/desktop
└── utils/                               # kdsLogic, routeAccess, customerEstimate, dateTime, sla, sound, tutorial
docs/
├── api-contract.md                      # Kontrak data Supabase & REST API lintas FS, DS, dan Gen AI (v1.0.0 Final)
├── staging-policies.md                  # Panduan kebijakan RLS, GRANT, Realtime & Auth Supabase
└── user-guideline.pdf                   # Dokumen guideline lengkap (PDF 12 halaman + 10 screenshot final)
tests/
├── kdsLogic.test.mjs                    # 35 skenario pengujian otomatis logika KDS & guard rute
└── etaClient.test.mjs                   # 7 skenario pengujian otomatis klien estimasi ML & fallback
.env.example                             # Templat variabel lingkungan frontend (lokal & Netlify)
```

---

## Cara Menjalankan di Lokal

1. Pastikan Node.js (v20+) terpasang, lalu instal dependensi:
   ```bash
   npm install
   ```
2. Salin `.env.example` menjadi `.env` di root proyek dan isi konfigurasi Anda (**jangan pernah** menaruh `sb_secret_*` / *service-role key* pada variabel `VITE_*`):
   ```env
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<publishable-atau-anon-key>
   VITE_ML_SERVICE_URL=http://localhost:18000
   VITE_DASHBOARD_UI_URL=http://localhost:8501
   VITE_DASHBOARD_API_URL=
   ```
3. Pastikan tabel (`stores`, `pos_transactions`, `pos_transaction_items`, `pos_item_status_events`), kebijakan **RLS**, publikasi **Supabase Realtime**, dan akun checker telah dikonfigurasi sesuai [docs/staging-policies.md](docs/staging-policies.md).
4. Jalankan server pengembangan:
   ```bash
   npm run dev
   ```
   Untuk pengujian lintas perangkat (misalnya memindai QR meja dari ponsel pada jaringan Wi-Fi yang sama):
   ```bash
   npm run dev -- --host
   ```

---

## Pemeriksaan Kualitas & Pengujian

```bash
npm run lint
npm run build
node --test tests/kdsLogic.test.mjs tests/etaClient.test.mjs
```

Hasil pengujian terbaru pada branch `main`:
- **`npm run lint`**: 0 error, 0 warning.
- **`node --test tests/kdsLogic.test.mjs tests/etaClient.test.mjs`**: **42/42 pengujian lulus** (`35` di `kdsLogic.test.mjs` + `7` di `etaClient.test.mjs` — mencakup status bertahap & langsung selesai, hitung mundur 10 detik berbasis `done_at`, isolasi multi-cabang, deteksi penolakan RLS, guard rute & autentikasi, manajemen sesi, penataan grid, *replay* per unit, *batch hold*, dataset tutorial, serta klien estimasi antrean ML & mekanisme *fallback*).
- **`npm run build`**: *production bundle* terbangun bersih tanpa error.
