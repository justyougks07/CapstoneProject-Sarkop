# Sarkop Kitchen — KDS & Customer Display (Capstone Asah 2026 · A26-CS080)

Aplikasi **Kitchen Display System (KDS)** dan **Customer Display** untuk mitra UMKM **Sarkop** berbasis **React 19 + Vite 8 + Supabase Realtime (WebSocket `postgres_changes` + Authentication & Row Level Security)**.

Repositori ini merupakan bagian dari proyek Capstone **Asah 2026 led by Dicoding supported by GoTo** oleh **Tim A26-CS080**:
- **Branch `main`** *(branch ini)* — Aplikasi Web **KDS Checker** & **Customer Display** (AI Full-Stack).
- **Branch [`dashboard`](https://github.com/justyougks07/CapstoneProject-Sarkop/tree/dashboard)** — Pipeline Data Science, Dashboard Analitik Streamlit 7 halaman ([Live Dashboard](https://capstoneproject-sarkop-jgnpb29paxtw3sqdzk93bs.streamlit.app/)), API publik FastAPI, dan dokumentasi analisis DS.
- **Branch [`leo`](https://github.com/justyougks07/CapstoneProject-Sarkop/tree/leo)** — Modul `ml-service` (Next-Gen AI: estimasi durasi pesanan, klasifikasi intent, dan RAG).

---

## Fitur Utama

### 1. Kitchen Display System (`/`)
- **Autentikasi Checker & Guard Rute:** Melindungi operasional dapur melalui Supabase Auth (`KdsLoginPage.jsx`) dengan kebijakan RLS (`docs/staging-policies.md`).
- **Pelacakan Status Per Unit & Hitung Mundur Otomatis:**
  - Status item berjalan bertahap (`Antrean → Diproses → Dimasak → Siap → Selesai`) dan dicatat ke `pos_item_status_events` untuk pelacakan durasi tiap tahap.
  - Status bill hanya terdiri dari **`Dalam Proses`** dan **`Selesai`** yang dihitung dinamis. Saat seluruh item aktif pada satu bill selesai, hitung mundur **10 detik** dimulai dari *timestamp* `done_at` terbaru (tetap akurat meski halaman di-*refresh*) sebelum otomatis berpindah ke **`Selesai`**.
  - Mendukung interaksi **klik**, **geser kanan** (langsung selesai 1 unit), **geser kiri** (*smart undo* ke tahap sebelumnya), dan **tahan / klik kanan** (*ItemHoldMenu* untuk lompat status atau aksi *batch* semua unit).
  - **Geser kanan pada header bill** untuk menyelesaikan seluruh bill sekaligus.
- **Personalisasi Tampilan & Aksi Klik (`P`):**
  - **Mode Klik Checklist:** pilih antara **Bertahap** atau **Langsung Selesai** (1× klik langsung menandai item selesai).
  - **Ukuran Kartu Bill:** pilih **Standar**, **Besar** *(default)*, atau **Ekstra** agar nyaman dibaca dan disentuh di monitor dapur.
- **Manajemen Sesi Tampilan (`S`):** Buka/tutup sesi shift secara manual (tetap aktif saat *refresh*) dengan pilihan cakupan **Sejak Buka** atau **Semua Hari Ini**, serta pemilih cabang aktif (`stores`).
- **Rekap Produksi (*All-Day Summary*, `B`) & *Cross-Highlighting*:** Menampilkan total porsi aktif per kategori; klik nama menu untuk menyorot seluruh tiket yang memuat menu tersebut.
- **Riwayat & Log Durasi (`R`):** Drawer geser kanan menampilkan daftar bill `Selesai` beserta durasi penyelesaian dan rincian event.
- **Tata Letak Fleksibel & Desain *Swiss Expo Pass*:**
  - Mendukung *drag-and-drop* urutan kartu bill (`react-grid-layout`), indikator SLA (`0–7 menit` Aman, `7–12 menit` Peringatan, `>12 menit` Terlambat), notifikasi suara bel (Web Audio API), dan mode tema ganda **Daylight Pass (Terang)** ↔ **Night Service (Gelap)** (`D`).
- **Mode Tutorial Interaktif:** Panduan *spotlight* langkah demi langkah menggunakan data dummy lokal (`src/utils/tutorialDummy.js`) sehingga staf baru dapat berlatih tanpa mengubah database.

### 2. Customer Display (`/customer` atau `/display`)
- Menampilkan antrean pesanan pelanggan dalam dua kolom jelas (**`Dalam Proses`** dan **`Selesai`**) secara *real-time* menggunakan fungsi perhitungan status yang sama persis dengan KDS (`buildBills`), tanpa kontrol internal checker.

---

## Panduan Penggunaan

> Panduan penggunaan lengkap beserta arti setiap status, warna SLA, dan pesan sistem tersedia pada dokumen PDF: **[docs/user-guideline.pdf](docs/user-guideline.pdf)** (atau baca langsung via **[Google Drive](https://drive.google.com/file/d/1qDG0gPUfDk_QgE55tQHNzznHGGrbb65a/view?usp=sharing)**).

Ikuti langkah berikut untuk menjalankan fitur utama aplikasi:

1. **Masuk Akun Checker**
   - Buka halaman utama `/` (atau `/customer` untuk layar pelanggan).
   - Masukkan email dan kata sandi akun checker yang terdaftar di Supabase Auth, lalu klik **Masuk**.
   - Jika kredensial salah atau sesi kedaluwarsa, aplikasi menampilkan pesan kesalahan yang jelas dan mengarahkan ulang ke halaman login.
2. **Buka Sesi Tampilan Dapur**
   - Setelah masuk ke KDS, klik **Buka Sesi Baru (Mulai Sekarang)** untuk hanya menampilkan pesanan sejak sesi dibuka, atau **Buka Sesi (Semua Hari Ini)** untuk melihat seluruh transaksi pada tanggal bisnis berjalan.
   - Jika memiliki lebih dari satu cabang aktif, pilih cabang pada dropdown di header kiri.
3. **Verifikasi Pesanan pada Kartu Bill**
   - **Klik baris item:** menaikkan status 1 tahap (mode *Bertahap*) atau langsung menandai `Selesai` (mode *Langsung Selesai*).
   - **Geser kanan pada baris item:** menandai 1 unit item langsung `Selesai`.
   - **Geser kiri pada baris item:** membatalkan 1 tahap ke status sebelumnya (berfungsi juga saat hitung mundur berjalan).
   - **Tahan (*long-press*) atau klik kanan pada baris item:** membuka menu aksi cepat untuk lompat ke tahap tertentu, proses *batch* semua unit, atau melihat log waktu item.
   - **Geser kanan pada header kartu bill:** menyelesaikan seluruh item dalam bill sekaligus.
   - Saat semua item aktif selesai, hitung mundur **10 detik** berjalan otomatis. Jika tidak ada pembatalan, bill berpindah ke status **`Selesai`** dan tercatat di drawer **Riwayat**.
4. **Gunakan Rekap Produksi, Filter, dan Personalisasi**
   - Gunakan filter di header (**Semua**, **Dalam Proses**, **Selesai**) atau pintasan keyboard **`1`**, **`2`**, **`3`**.
   - Klik salah satu menu pada panel kanan **Rekap** (`B`) untuk menyorot tiket terkait; tekan **`Esc`** untuk reset.
   - Klik **Personalisasi** (`P`) untuk mengganti mode klik checklist (*Bertahap* / *Langsung Selesai*) dan ukuran kartu (*Standar* / *Besar* / *Ekstra*).
   - Gunakan ikon tema (`D`), suara bel, layar penuh (`F`), atau **Riwayat** (`R`) di header kanan.
5. **Latihan Aman dengan Mode Tutorial**
   - Klik tombol **Tutorial** di header (atau **Coba Tutorial** di layar sesi tutup) untuk mencoba seluruh gestur menggunakan data dummy lokal tanpa memengaruhi database produksi.
6. **Pantau Status di Customer Display**
   - Buka rute `/customer` pada monitor area tunggu (dalam sesi login aktif) untuk menampilkan status pesanan **Dalam Proses** dan **Selesai** secara *real-time*.

### Pintasan Keyboard KDS
| Tombol | Fungsi |
| :--- | :--- |
| `1` / `2` / `3` | Filter `Semua` / `Dalam Proses` / `Selesai` |
| `S` | Buka / tutup panel Manajemen Sesi |
| `P` | Buka / tutup panel Personalisasi |
| `D` | Ganti tema *Daylight Pass* ↔ *Night Service* |
| `B` | Lipat / buka panel Rekap Produksi |
| `R` | Buka / tutup drawer Riwayat Selesai |
| `F` | Masuk / keluar mode Layar Penuh |
| `Esc` | Reset sorotan menu, tutup panel/drawer, kembali ke filter `Dalam Proses` |

---

## Struktur Proyek (`main`)

```text
src/
├── App.jsx                      # Router & guard autentikasi Supabase Auth
├── components/
│   ├── AllDaySummary.jsx        # Panel Rekap Produksi & cross-highlighting
│   ├── BillCard.jsx             # Kartu bill, SLA pace bar, checklist & gestur swipe/hold
│   ├── HistoryDrawer.jsx        # Drawer riwayat pesanan selesai & durasi event
│   ├── ItemHoldMenu.jsx         # Menu aksi cepat (lompat status & batch unit)
│   ├── KdsHeader.jsx            # Header utilitas, sesi, personalisasi, tema, tutorial
│   ├── StatsRow.jsx             # Metrik operasional dapur & rata-rata durasi
│   ├── StatusFilters.jsx        # Segmented filter status bill
│   ├── TutorialBanner.jsx       # Banner kontrol Mode Tutorial
│   └── TutorialCoach.jsx        # Spotlight walkthrough interaktif
├── hooks/
│   ├── useDisplaySession.js     # Manajemen sesi tampilan KDS (persisten lokal)
│   ├── useKdsOrders.js          # Sinkronisasi data, Realtime WebSocket & mutasi status
│   ├── useKdsPreferences.js     # Preferensi mode klik checklist & ukuran kartu
│   ├── useLiveClock.js          # Jam digital & ticker SLA/countdown
│   ├── useTheme.js              # Dual-mode Daylight Pass / Night Service
│   └── useTutorialOrders.js     # State & alur data dummy Mode Tutorial
├── lib/supabaseClient.js        # Inisialisasi client Supabase & validasi keamanan key
├── pages/
│   ├── KdsLoginPage.jsx         # Halaman login akun checker
│   ├── KdsPage.jsx              # Halaman utama KDS (react-grid-layout)
│   └── CustomerDisplayPage.jsx  # Halaman Customer Display (/customer)
├── services/kdsRepository.js    # Query tabel stores, transaksi, item & event + Realtime
├── styles/kds.css               # Sistem desain Swiss Expo Pass & responsif
└── utils/                       # Logika status/grid, tanggal/waktu, SLA, audio, tutorial
docs/
├── api-contract.md              # Kontrak data Supabase & REST API lintas FS, DS, dan Gen AI (v1.0.0 Final)
├── staging-policies.md          # Panduan kebijakan RLS, GRANT, Realtime & Auth Supabase
└── user-guideline.pdf           # Dokumen guideline lengkap (PDF) penggunaan produk & arti pesan sistem
tests/
└── kdsLogic.test.mjs            # 29 skenario pengujian otomatis logika KDS
```

---

## Cara Menjalankan di Lokal

1. Pastikan Node.js (v20+) terpasang, lalu instal dependensi:
   ```bash
   npm install
   ```
2. Buat file `.env` di root proyek berisi konfigurasi proyek Supabase Anda (**jangan pernah** menaruh `sb_secret_*` / *service-role key* pada variabel `VITE_*`):
   ```env
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<publishable-atau-anon-key>
   ```
3. Pastikan tabel (`stores`, `pos_transactions`, `pos_transaction_items`, `pos_item_status_events`), kebijakan **RLS**, publikasi **Supabase Realtime**, dan akun checker telah dikonfigurasi sesuai [docs/staging-policies.md](docs/staging-policies.md).
4. Jalankan server pengembangan:
   ```bash
   npm run dev
   ```
   Untuk pengujian lintas perangkat pada jaringan Wi-Fi yang sama:
   ```bash
   npm run dev -- --host
   ```

---

## Pemeriksaan Kualitas & Pengujian

```bash
npm run lint
npm run build
node --test tests/kdsLogic.test.mjs
```

Hasil pengujian terbaru pada branch `main`:
- **`npm run lint`**: 0 error, 0 warning.
- **`node --test tests/kdsLogic.test.mjs`**: **29/29 pengujian lulus** (status bertahap & langsung selesai, hitung mundur 10 detik berbasis `done_at`, isolasi multi-cabang dengan kunci gabungan, deteksi penolakan RLS, guard autentikasi, manajemen sesi, penataan grid, *replay* per unit, *batch hold*, dan dataset tutorial).
- **`npm run build`**: *production bundle* terbangun bersih tanpa error.
