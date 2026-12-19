# Dokumen Guideline — Panduan Penggunaan Aplikasi Sarkop Kitchen (Tim A26-CS080)

Panduan ini disusun sebagai acuan penggunaan produk **Sarkop Kitchen** untuk pelaku UMKM Sarkop dan asesor Capstone Asah 2026, mulai dari membuka aplikasi, menjalankan seluruh fitur utama **Kitchen Display System (KDS)**, **Customer Display**, hingga **Dashboard Analitik Bisnis**, beserta arti setiap indikator, status, dan pesan sistem.

---

## 1. Ringkasan Akses & Peran Pengguna

| Komponen / Rute | Pengguna Utama | Fungsi | Kebutuhan Akses |
| :--- | :--- | :--- | :--- |
| **KDS Checker** (`/`) | Checker Dapur | Memantau antrean pesanan *real-time* dari Kasir Pintar, memverifikasi item per unit, mengatur sesi shift, dan melihat rekap produksi. | Login akun checker (kredensial demo dikirim melalui kanal terbatas). |
| **Customer Display** (`/customer` atau `/display`) | Pelanggan di Area Tunggu | Melihat nomor struk pesanan yang berstatus **Dalam Proses** dan **Selesai** secara *real-time* tanpa kontrol internal checker. | Menggunakan sesi login aktif pada browser monitor. |
| **Dashboard Analitik Bisnis** ([Streamlit Live](https://capstoneproject-sarkop-jgnpb29paxtw3sqdzk93bs.streamlit.app/)) | Pemilik / Pengelola UMKM | Memantau omzet, perbandingan 2 cabang, *rush hour* 5 shift, menu terlaris, pasangan menu (*bundling*), dan Asisten AI. | Akses akun demo melalui kanal terbatas. |

---

## 2. Langkah 1 — Membuka Aplikasi & Login Akun Checker

1. Buka tautan aplikasi web KDS melalui browser di laptop, tablet, monitor dapur (disarankan lanskap 16:9), atau ponsel.
2. Pada halaman **Masuk Checker KDS**, masukkan **Email** dan **Kata Sandi** akun checker (atau akun demo asesor).
3. Klik tombol **Masuk**.
   - Selama proses verifikasi berjalan, layar menampilkan teks **`Memeriksa sesi checker`**.
   - Jika berhasil, pengguna langsung masuk ke halaman utama **SARKOP · KITCHEN**.

### Arti Pesan pada Halaman Login
| Pesan yang Muncul | Arti & Tindak Lanjut |
| :--- | :--- |
| *`Email atau kata sandi salah. Periksa kembali akun checker Anda.`* | Kredensial tidak cocok; periksa kembali penulisan email/password (perhatikan huruf besar-kecil). |
| *`Akun email belum dikonfirmasi oleh admin Supabase.`* | Akun baru belum diaktifkan; admin perlu mencentang *Auto Confirm User* di Supabase Auth. |
| *`Terlalu banyak percobaan login. Tunggu sebentar lalu coba lagi.`* | Terkena batas *rate limit* percobaan gagal; tunggu beberapa saat sebelum mencoba lagi. |
| *`Sesi Anda telah kedaluwarsa. Silakan masuk kembali.`* | Token sesi telah berakhir; cukup login ulang untuk melanjutkan operasional. |
| *`Konfigurasi Supabase belum diisi di .env...`* | Variabel `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` belum terpasang pada lingkungan hosting/lokal. |

---

## 3. Langkah 2 — Membuka Sesi Tampilan Dapur (Shift)

Saat pertama kali masuk, papan antrean berada dalam kondisi **`SESI TUTUP`** agar pesanan lama dari shift sebelumnya tidak langsung memenuhi layar.

1. Pilih salah satu opsi pada layar **Sesi tampilan dapur belum dibuka**:
   - **`Buka Sesi Baru (Mulai Sekarang)`** — hanya menampilkan pesanan yang masuk sejak sesi dibuka *(cocok untuk operasional shift baru)*.
   - **`Buka Sesi (Semua Hari Ini)`** — menampilkan seluruh transaksi yang tercatat pada tanggal bisnis hari ini *(cocok untuk mengecek antrean berjalan atau demo)*.
   - **`Lanjutkan Sesi #...`** — muncul jika sebelumnya pernah menutup sesi, untuk membuka kembali sesi terakhir.
   - **`Coba Tutorial (Data Dummy)`** — masuk ke Mode Tutorial aman tanpa membuka sesi data asli.
2. Jika tersedia lebih dari 1 cabang aktif, pilih cabang yang dipantau melalui dropdown cabang di header kiri.
3. Untuk mengubah cakupan data (**Sejak Buka** ↔ **Semua Hari Ini**) atau menutup sesi di akhir shift, klik tombol **`Sesi #...`** di header (atau tekan tombol **`S`**).
   - **Catatan Keamanan:** Sesi tetap terbuka meski halaman di-*refresh*. Jika Anda menekan **Tutup Sesi** saat masih ada bill `Dalam Proses`, sistem meminta konfirmasi **`Ya, Tutup Sesi`** terlebih dahulu.

---

## 4. Langkah 3 — Memverifikasi Pesanan di Kitchen Display System (KDS)

Setiap pesanan dari Kasir Pintar muncul otomatis sebagai **Kartu Bill** dengan informasi: nomor struk (`#...`), status bill (`Dalam Proses` / `Selesai`), nama pelanggan & nomor meja (bila tersedia), waktu masuk, kode transaksi, *SLA Pace Bar* & timer durasi, daftar item menu, dan footer progres.

### 4.1. Tahapan Status Item & Cara Interaksi
Setiap unit item berjalan mengikuti urutan:
**`Antrean` → `Disiapkan` → `Dimasak` → `Siap Saji` → `Selesai`**

Checker dapat mengoperasikan baris item dengan 4 cara:
1. **Klik 1× pada baris item:**
   - Pada mode **Bertahap** *(default)*: menaikkan 1 unit item ke tahap berikutnya (mis. `Antrean` → `Disiapkan`).
   - Pada mode **Langsung Selesai** *(via menu Personalisasi)*: 1× klik langsung menandai 1 unit item **`Selesai`**.
2. **Geser ke kanan (*Swipe Right*) pada baris item:** langsung menandai 1 unit item **`Selesai`** (ditandai latar hijau `Selesai`).
3. **Geser ke kiri (*Swipe Left*) pada baris item:** membatalkan 1 tahap ke status sebelumnya (*smart undo*: jika sebelumnya baru saja lompat `Antrean` → `Selesai`, geser kiri mengembalikan langsung ke `Antrean`).
4. **Tahan (*Long-Press* ±0,5 detik) atau Klik Kanan pada baris item:** membuka **Menu Aksi Cepat (*ItemHoldMenu*)** untuk:
   - Memilih target **`Semua (N×)`** atau **`1×`** pada menu berkuantitas banyak,
   - Melompat langsung ke tahap status mana pun,
   - Melihat **Log Riwayat Waktu Item**, atau
   - Menyelesaikan seluruh bill sekaligus (dengan konfirmasi 2 langkah).
5. **Geser ke kanan pada bagian Header Kartu Bill:** menyelesaikan seluruh item pada bill tersebut sekaligus.
6. **Atur urutan kartu (Drag & Drop):** seret ikon titik enam (`⋮⋮`) di pojok kanan atas kartu untuk memindahkan posisi bill sesuai prioritas dapur.

### 4.2. Hitung Mundur Finalisasi 10 Detik & Status Bill
- Status bill **tidak perlu tombol selesai manual** — sistem menghitungnya secara otomatis:
  - Selama masih ada minimal 1 unit item belum `Selesai`, bill berstatus **`Dalam Proses`** dan footer menampilkan progres (*`Tersisa X item belum selesai`*).
  - Begitu seluruh item aktif berstatus **`Selesai`**, muncul panel kuning **`Finalisasi Otomatis`** dengan hitung mundur **`00:10` → `00:00`**.
  - Selama hitung mundur berlangsung, bill tetap berstatus **`Dalam Proses`** sehingga checker masih sempat mengoreksi (klik/geser kiri item untuk membatalkan hitung mundur).
  - Sisa waktu dihitung dari *timestamp* `done_at` di database, sehingga **tidak kembali ke 10 detik** bila halaman di-*refresh*.
  - Setelah mencapai `00:00` tanpa pembatalan, bill otomatis tampil sebagai **`Selesai`** (panel hijau **`Pesanan Selesai — Verifikasi checker lengkap — siap disajikan`**) dan tercatat di drawer **Riwayat**.

---

## 5. Langkah 4 — Menggunakan Fitur Pendukung KDS

1. **Filter Status Bill (`1` / `2` / `3`)**  
   Pilih **`Semua`**, **`Dalam Proses`**, atau **`Selesai`** di header kiri untuk menyaring tampilan kartu tanpa mengubah data di database.
2. **Personalisasi (`P`)**  
   Klik tombol **Personalisasi** di header kanan (pengaturan otomatis tersimpan di browser perangkat):
   - **Aksi Klik Checklist Menu:** pilih **Bertahap** atau **Langsung Selesai** (penanda `1× Selesai` muncul di header saat mode cepat aktif).
   - **Ukuran Kartu Bill:** pilih **Standar**, **Besar** *(default)*, atau **Ekstra** untuk menyesuaikan ukuran huruf dan tombol dengan jarak pandang monitor dapur.
3. **Rekap Produksi / *All-Day Summary* (`B`)**  
   Panel di sisi kanan merangkum total porsi item yang masih aktif per kategori. **Klik salah satu nama menu** di panel rekap untuk menyorot semua kartu bill yang memuat menu tersebut (kartu lain meredup). Klik **`Reset (Esc)`** untuk kembali normal.
4. **Riwayat Pesanan Selesai (`R`)**  
   Klik tombol **Riwayat** di header kanan untuk membuka drawer daftar pesanan yang telah `Selesai` beserta total durasi penyelesaian dan rincian log waktunya.
5. **Tema Siang/Malam (`D`), Suara Bel, dan Layar Penuh (`F`)**  
   Gunakan tombol ikon di header kanan untuk berganti antara **Daylight Pass** (terang) dan **Night Service** (gelap), menyalakan/mematikan notifikasi bel pesanan baru & selesai, atau masuk ke mode layar penuh.

---

## 6. Langkah 5 — Mencoba Mode Tutorial (Latihan Aman dengan Data Dummy)

Fitur ini sangat direkomendasikan bagi pegawai baru maupun asesor yang ingin menguji seluruh interaksi tanpa mengubah data transaksi sebenarnya:

1. Klik tombol **`Tutorial`** pada header kanan (atau **`Coba Tutorial (Data Dummy)`** saat sesi tutup).
2. Banner biru **`MODE TUTORIAL`** dan panduan *spotlight* interaktif akan muncul memandu langkah demi langkah (klik naik tahap, geser kanan selesai, geser kiri batal, tahan menu batch, hingga menyelesaikan bill).
3. Klik **`+ Pesanan Dummy`** untuk menambahkan tiket contoh baru, **`Reset`** untuk mengulang dari awal, atau **`Keluar Tutorial`** untuk kembali ke data sesi asli.

---

## 7. Langkah 6 — Memantau Customer Display (`/customer`)

1. Buka rute **`/customer`** (atau `/display`) pada tab/monitor area tunggu pelanggan (dalam sesi login aktif).
2. Layar menampilkan dua kolom besar yang selalu sinkron secara *real-time* dengan KDS:
   - **Dalam Proses** — nomor struk pesanan yang sedang disiapkan dapur (termasuk yang masih dalam jeda hitung mundur 10 detik).
   - **Selesai** — nomor struk pesanan yang sudah terverifikasi lengkap dan siap diambil/disajikan.
3. Tidak ada tombol checklist pada layar ini agar tampilan pelanggan tetap bersih dan aman.

---

## 8. Langkah 7 — Membuka Dashboard Analitik Bisnis (Pemilik UMKM)

1. Buka tautan Dashboard Streamlit: https://capstoneproject-sarkop-jgnpb29paxtw3sqdzk93bs.streamlit.app/
2. Masuk menggunakan akun demo yang diberikan melalui kanal terbatas.
3. Gunakan **filter cabang** (*Semua Cabang*, *Sarkop Tanjung Satu*, *Sarkop Jatinangor*) dan **rentang tanggal** (*7 Hari*, *30 Hari*, *Semua*, atau *Kustom*) pada sidebar untuk melihat 7 halaman analitik: KPI omzet & AOV, perbandingan cabang, *rush hour* 5 shift, heatmap hari×jam, menu terlaris, pasangan menu (*market basket*), serta halaman **Asisten AI**.

---

## 9. Kamus Arti Indikator, Warna SLA, dan Pesan Sistem

### Indikator Koneksi Realtime (Titik di Pojok Kiri Atas Header)
| Warna Titik | Status | Arti |
| :--- | :--- | :--- |
| **Hijau** | `Realtime Online` | Koneksi WebSocket Supabase aktif; pesanan baru dan perubahan status masuk otomatis tanpa perlu *refresh*. |
| **Kuning / Amber** | `Menyambung ke Supabase` | Aplikasi sedang membangun ulang koneksi ke server. |
| **Merah** | `Koneksi Terputus` | Internet atau koneksi Realtime terputus; periksa jaringan perangkat. |

### Warna *SLA Pace Bar* & Timer pada Kartu Bill
| Warna | Rentang Waktu | Arti |
| :--- | :--- | :--- |
| **Hijau (Aman)** | `00:00 – 06:59` | Pesanan berjalan dalam batas waktu normal (atau bill sudah `Selesai`). |
| **Kuning / Amber (Peringatan)** | `07:00 – 11:59` | Pesanan mendekati target SLA `12:00`; perlu perhatian checker/dapur. |
| **Merah + Titik Berdenyut (Terlambat)** | `>= 12:00` | Pesanan melewati target SLA `12:00` dan dihitung pada metrik **`Terlambat`** di footer. |

### Pesan Error / Peringatan Operasional
| Pesan | Arti & Cara Mengatasi |
| :--- | :--- |
| *`Tidak punya izin mengubah status. Pastikan login dengan akun checker.`* | Kebijakan RLS Supabase menolak perubahan karena akun yang login belum memiliki UUID izin *write* pada `pos_transaction_items` / `pos_item_status_events`. Login menggunakan akun checker resmi atau perbarui policy RLS. |
| *`Gagal membaca ...` / banner merah di atas papan* | Gangguan jaringan atau kesalahan query Supabase; periksa koneksi internet dan ulangi aksi. |
| *`Menunggu pesanan baru pada Sesi #...`* | Sesi aktif memakai cakupan **Sejak Buka** dan belum ada transaksi baru sejak jam buka sesi. Klik **`Tampilkan Semua Hari Ini`** bila ingin melihat pesanan sebelum sesi dibuka. |

---

## 10. Ringkasan Pintasan Keyboard KDS

| Tombol | Aksi |
| :--- | :--- |
| `1` / `2` / `3` | Filter `Semua` / `Dalam Proses` / `Selesai` |
| `S` | Buka / tutup panel Manajemen Sesi |
| `P` | Buka / tutup panel Personalisasi |
| `D` | Ganti tema *Daylight Pass* ↔ *Night Service* |
| `B` | Lipat / buka panel Rekap Produksi |
| `R` | Buka / tutup drawer Riwayat Pesanan Selesai |
| `F` | Masuk / keluar mode Layar Penuh |
| `Esc` | Reset sorotan menu, tutup panel/drawer, kembali ke filter `Dalam Proses` |
