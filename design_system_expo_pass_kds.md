# DESIGN.MD — EXPO PASS (Visual Kitchen Display System)

> **Concept:** *Swiss Expo Pass — Tactile Industrial Minimalism*  
> **Target Environment:** Kitchen Display Monitor / Tablet / Desktop Web App  
> **Usage:** Dokumen ini dirancang sebagai *single source of truth* untuk membangun atau mengiterasi antarmuka **EXPO PASS KDS** di **Antigravity**.

---

## 1. Filosofi Desain & Prinsip Inti

Desain ini menggabungkan presisi tipografi Swiss dengan estetika *expo pass* dapur profesional. Fokus utamanya adalah **keterbacaan jarak jauh**, **kecepatan pemindaian visual (*scannability*)**, dan **disiplin warna fungsional**.

- **Zero Visual Noise:** Tidak ada gradasi dekoratif, efek *neon glow*, *glassmorphism* berlebihan, atau emoji.
- **Color as Signal Only:** Warna cerah (Hijau, Amber, Merah) **hanya** digunakan untuk status SLA, progres masak, dan peringatan alergi/catatan penting.
- **Dual-Mode Native:** Mendukung mode **Daylight Pass** (terang, kertas hangat, ideal untuk dapur terang) dan **Night Service** (gelap matte, ideal untuk bar/dapur redup) dengan transisi instan.
- **Keyboard-First & Touch-Ready:** Dirancang untuk interaksi sentuh cepat maupun kontrol *bump bar* berbasis keyboard.

---

## 2. Design Tokens (CSS Variables)

Gunakan atribut `data-theme="light"` (default) dan `data-theme="dark"` pada elemen `<html>`.

### 2.1. Daylight Pass (`data-theme="light"`)
| Token | Nilai | Penggunaan |
| :--- | :--- | :--- |
| `--bg-canvas` | `#F3F2EE` | Latar utama papan tiket (*warm paper*) |
| `--bg-surface` | `#FFFFFF` | Kartu tiket, header, drawer, panel rekap |
| `--bg-subtle` | `#EAE8E1` | Segmented control, badge qty, tombol sekunder |
| `--bg-hover` | `#F7F6F2` | Hover baris item menu |
| `--border-hairline` | `#E3E1D9` | Garis pemisah 1px & dot-matrix canvas |
| `--border-strong` | `#C9C6BC` | Border checkbox kosong, scrollbar, tombol sekunder |
| `--ink-primary` | `#141413` | Teks utama, nomor tiket, judul |
| `--ink-secondary` | `#73716A` | Nama pelanggan, label metrik, catatan biasa |
| `--ink-muted` | `#9E9B92` | Label stasiun kecil, ikon nonaktif, placeholder |
| `--btn-primary-bg` | `#141413` | Tombol CTA utama (`+ Simulasi`, `Bump`) |
| `--btn-primary-ink` | `#FFFFFF` | Teks di atas tombol CTA utama |
| `--card-shadow` | `0 1px 2px rgba(20, 20, 19, 0.04)` | Elevasi ultra-tipis kartu tiket |

### 2.2. Night Service (`data-theme="dark"`)
| Token | Nilai | Penggunaan |
| :--- | :--- | :--- |
| `--bg-canvas` | `#111110` | Latar utama papan tiket (*matte charcoal*) |
| `--bg-surface` | `#1A1A18` | Kartu tiket, header, drawer, panel rekap |
| `--bg-subtle` | `#232320` | Segmented control, badge qty, tombol sekunder |
| `--bg-hover` | `#20201D` | Hover baris item menu |
| `--border-hairline` | `#2A2A27` | Garis pemisah 1px & dot-matrix canvas |
| `--border-strong` | `#3E3E39` | Border checkbox kosong, scrollbar |
| `--ink-primary` | `#F4F3EE` | Teks utama, nomor tiket |
| `--ink-secondary` | `#9A988E` | Label metrik, nama pelanggan |
| `--ink-muted` | `#6E6C64` | Label stasiun kecil, footer |
| `--btn-primary-bg` | `#F4F3EE` | Tombol CTA utama |
| `--btn-primary-ink` | `#111110` | Teks di atas tombol CTA utama |
| `--card-shadow` | `0 1px 2px rgba(0, 0, 0, 0.25)` | Elevasi tipis kartu tiket |

### 2.3. Semantic SLA Colors
| Status | Ambang Batas | Light Mode (`solid` / `soft`) | Dark Mode (`solid` / `soft`) |
| :--- | :--- | :--- | :--- |
| **Safe (Aman)** | `0 – 7 menit` | `#15803D` / `rgba(21, 128, 61, 0.10)` | `#22C55E` / `rgba(34, 197, 94, 0.14)` |
| **Warning (Peringatan)** | `7 – 12 menit` | `#C26D0A` / `rgba(194, 109, 10, 0.11)` | `#F59E0B` / `rgba(245, 158, 11, 0.14)` |
| **Late (Terlambat)** | `> 12 menit` | `#DC2626` / `rgba(220, 38, 38, 0.10)` | `#EF4444` / `rgba(239, 68, 68, 0.15)` |

---

## 3. Sistem Tipografi

- **UI & Menu (`font-sans`):** `Plus Jakarta Sans`, fallback `system-ui, sans-serif`.
- **Data, Timer & Kode (`font-mono`):** `JetBrains Mono`, fallback `monospace`.
- **Aturan Wajib Angka:** Seluruh timer, jumlah porsi, jam digital, dan metrik KPI **wajib** menggunakan `font-variant-numeric: tabular-nums` agar angka tidak bergeser saat berubah setiap detik.

| Elemen | Font | Ukuran | Weight | Tracking / Gaya |
| :--- | :--- | :--- | :--- | :--- |
| Brand (`EXPO PASS`) | Sans | `13px` | `800` | `0.14em`, uppercase |
| Nomor Tiket (`#101`) | Mono | `20px` (`text-xl`) | `700` | `-0.02em`, `leading-none` |
| Timer SLA (`13:40`) | Mono | `14px` (`text-sm`) | `700` | `tabular-nums` |
| Nama Menu | Sans | `13.5px` | `600` | `leading-snug` |
| Catatan / Alergi | Sans | `11.5px` | `400` / `600` | Border kiri `2px` |
| Metrik KPI & Badge | Mono | `10px – 11px` | `600 – 700` | Uppercase, `tabular-nums` |

---

## 4. Arsitektur Layout

Aplikasi menggunakan layout *full-viewport* (`h-screen flex flex-col overflow-hidden`) tanpa scroll pada level `body`.

1. **Header Utility Rail (`h-[60px]`, `border-b`):**
   - **Kiri:** Live status dot + Brand `EXPO PASS` + Jam Digital (`HH:MM:SS`) + *Segmented Control* filter stasiun (`Semua`, `Dapur Utama`, `Minuman`, `Dessert`) dengan counter jumlah tiket.
   - **Tengah (Desktop `xl+`):** Metrik operasional inline (`ANTRE / PROSES / TERLAMBAT / SELESAI | AVG`). Pada layar `< xl`, metrik dipindahkan ke sub-bar ringkas di bawah header.
   - **Kanan:** Tombol ikon suara bel, tombol tema siang/malam, tombol toggle `Rekap`, tombol `Recall` (dengan badge counter), dan tombol CTA utama `+ Simulasi`.
2. **Main Workspace (`flex-1 flex overflow-hidden`):**
   - **Ticket Board (`flex-1 overflow-y-auto`):** Latar *Swiss Dot Matrix* (`radial-gradient(var(--border-hairline) 1px, transparent 1px)`, `24px × 24px`). Grid responsif: `1 col` (mobile), `2 cols` (`sm`), `3 cols` (`lg`), `4 cols` (`2xl`), `gap-4`, `items-start`.
   - **Collapsible All-Day Summary (`w-[300px]`, `border-l`):** Panel kanan untuk rekap total porsi per stasiun. Dapat dilipat menjadi `width: 0px` dengan transisi `200ms cubic-bezier(0.16, 1, 0.3, 1)`.
3. **Bump Bar Footer (`h-9`, `border-t`, `hidden sm:flex`):**
   - Menampilkan legenda pintasan keyboard (`1–9`, `N`, `R`, `D`, `B`, `Esc`) di sisi kiri dan `SLA TARGET: 12:00` di sisi kanan.
4. **Slide-Over Recall Drawer (`max-w-md`, kanan):**
   - Overlay gelap `bg-black/45 backdrop-blur-[1px]` dengan daftar tiket selesai beserta durasi total dan tombol `Kembalikan (Recall)`.

---

## 5. Anatomi Komponen Utama

### 5.1. Ticket Card (`rounded-lg`, `border 1px`)
1. **SLA Pace Bar (Atas):** Tinggi `3px`, lebar penuh. Terisi otomatis dari `0%` hingga `100%` berdasarkan durasi terhadap target `12:00`, dengan warna dinamis sesuai status SLA.
2. **Card Header:**
   - Kiri: Nomor tiket (`#101`) + keycap pintasan (`1`–`9`), baris kedua berisi pill channel (`DINE-IN · M04`, `DELIVERY`, `TAKEAWAY`) dan nama pelanggan.
   - Kanan: Pill timer SLA (dengan titik indikator berkedip halus jika `>12 menit`) + rasio progres item (`2/3 item`).
3. **Checklist Item Menu:**
   - Klik seluruh baris untuk menandai selesai (*toggle done*). Item selesai memiliki `opacity: 0.45` dan teks dicoret (`line-through`).
   - Struktur baris: Badge kuantitas (`2×` mono) → Nama menu + tag stasiun (`DAPUR`/`BAR`/`DESSERT`) → Custom checkbox `16px × 16px`.
   - **Catatan / Alergi:** Menggunakan garis aksen kiri `2px` (`--sla-warn` untuk catatan biasa, `--sla-late` + teks bold untuk alergi/penting).
4. **Smart Action Footer:**
   - Status `pending` → Tombol sekunder: **`MULAI MASAK`**.
   - Status `cooking` (belum semua item dicentang) → Tombol primer: **`SELESAI / BUMP`**.
   - Status `cooking` (semua item sudah dicentang) → Tombol hijau (`--sla-safe`, teks putih): **`SIAP SAJI — BUMP`**.

### 5.2. Rekap Produksi (All-Day Summary) & Cross-Highlighting
- Dikelompokkan berdasarkan stasiun (`DAPUR`, `BAR`, `DESSERT`) dan diurutkan dari porsi terbanyak.
- Setiap baris memiliki **Proportion Bar** transparan di belakang teks (`width` proporsional terhadap item terbanyak).
- **Interaksi:** Mengklik item akan menyorot seluruh tiket aktif yang mengandung item tersebut (`border-color: var(--ink-primary)` + ring `1px`) dan meredupkan tiket lainnya (`opacity: 0.32`), disertai banner reset di atas grid.

---

## 6. Motion, Audio & Pintasan Keyboard

### 6.1. Animasi
- **Ticket Enter:** `translateY(10px) scale(0.99)` → normal (`200ms cubic-bezier(0.16, 1, 0.3, 1)`).
- **Tear-Off Bump Out:** Efek sobek/angkat ke atas (`translateY(4px)` lalu `translateY(-28px) scale(0.96)`, `opacity: 0`, durasi `240ms`).
- **SLA Late Pulse:** Denyut halus pada titik merah (`1.4s ease-in-out infinite`) — bukan mengedipkan seluruh kartu agar tidak melelahkan mata.
- **Undo Toast:** Muncul di kiri bawah selama `5000ms` setelah *bump* dengan tombol **`URUNGKAN`** untuk mengembalikan tiket secara instan.

### 6.2. Audio Feedback (Web Audio API)
- **Pesanan Baru:** Nada sine lembut 2-ketuk (`E5 659.25Hz` → `A5 880Hz`).
- **Bump / Selesai:** Nada sine tunggal (`C5 523.25Hz`).

### 6.3. Pintasan Keyboard (KDS Bump Bar)
| Tombol | Aksi |
| :--- | :--- |
| `1` – `9` | Mulai Masak (jika antre) atau Bump (jika sedang diproses) tiket ke-1 s/d ke-9 |
| `N` | Tambah pesanan simulasi baru |
| `R` | Buka / tutup drawer Riwayat & Recall |
| `D` | Ganti tema (*Daylight Pass* ↔ *Night Service*) |
| `B` | Lipat / buka panel Rekap Produksi |
| `Esc` | Reset sorotan menu, tutup drawer, dan kembali ke filter `Semua` |

---

## 7. Guardrails untuk Agent (Antigravity Rules)

Saat mengembangkan atau memodifikasi UI berdasarkan dokumen ini, **PATUHI** batasan berikut:
1. **DILARANG** menambahkan *box-shadow* besar, *drop-shadow* berwarna, atau gradasi latar belakang.
2. **DILARANG** menggunakan emoji di dalam UI; gunakan ikon SVG stroke `1.75px` yang konsisten.
3. **WAJIB** mempertahankan `tabular-nums` pada semua elemen angka yang berubah dinamis.
4. **WAJIB** menjaga seluruh warna melalui CSS Custom Properties agar mode *Daylight Pass* dan *Night Service* selalu sinkron.