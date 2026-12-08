AGENTS.md — Arahan Antigravity untuk Capstone Sarkop
Dokumen ini adalah aturan kerja proyek capstone Asah Indonesia 2026 bersama UMKM Sarkop. Gunakan sebagai konteks utama sebelum membaca, merancang, atau mengubah kode proyek.
1. Identitas dan tujuan proyek
- Program: Asah Indonesia 2026 — Capstone Project.
- ID tim: A26-CS080.
- Mitra UMKM: Sarkop, bidang Food and Beverage.
- Teknologi utama yang telah ditentukan: React, Supabase, dan AI.
- Fokus produk yang sedang dikembangkan:
  1. Kitchen Display System (KDS) untuk menampilkan pesanan dari Kasir Pintar (Kaspin), memudahkan checker memverifikasi item, dan menandai bill selesai.
  2. Customer Display untuk menampilkan status pesanan kepada pelanggan.
Gunakan kebutuhan operasional terbaru dari pengguna sebagai acuan utama. Dokumen project plan lama dapat memuat cakupan use case sebelumnya; jangan mengembalikan fokus ke inventaris atau menambahkan fitur lama tanpa instruksi pengguna.
2. Cara bekerja dengan pengguna
- Berkomunikasilah dalam Bahasa Indonesia.
- Pengguna masih belajar pemrograman. Berikan penjelasan yang runtut, bertahap, dan mudah diikuti.
- Sebelum mengubah kode, pahami pertanyaan atau permintaan pengguna. Jika pengguna hanya bertanya atau meminta konfirmasi, jawab pertanyaannya terlebih dahulu dan jangan melakukan perubahan tambahan.
- Jangan menambahkan fitur, library, tabel, endpoint, alur, atau abstraksi yang tidak diminta.
- Jangan mengasumsikan isi repository. Periksa struktur folder, file konfigurasi, dependensi, dan implementasi yang sudah ada sebelum memilih pendekatan.
- Pertahankan pola kode dan dependensi yang sudah digunakan apabila masih sesuai. Jangan mengganti stack atau melakukan refactor besar tanpa alasan dan persetujuan.
- Untuk pekerjaan besar, sampaikan rencana singkat, kerjakan secara bertahap, lalu jelaskan file yang berubah dan cara menjalankan atau mengujinya.
- Jangan menimpa atau menghapus pekerjaan yang sudah ada. Periksa perubahan lokal sebelum mengedit file.
- Jangan pernah mengklaim fitur sudah berjalan atau pengujian berhasil jika belum benar-benar dijalankan.
3. Arsitektur dua Supabase
Proyek menggunakan dua proyek/database Supabase dengan tanggung jawab berbeda.
3.1 Supabase Core
Core adalah sumber data pesanan dari Kasir Pintar dan dipakai hanya untuk membaca.

Tabel sumber yang digunakan:
- pos_transactions: informasi/header transaksi, termasuk store_id, transaction_code, nomor struk, tanggal bisnis, dan waktu transaksi (occurred_at).
- pos_transaction_items: detail setiap item dalam transaksi, termasuk store_id, transaction_code, line_number, item_code, item_name, category, quantity, returned_quantity, dan gross_sales.
Aturan Core:
- Jangan mengubah, menghapus, atau menulis status operasional KDS ke Core.
- Jangan memakai tabel lain di Core sebagai sumber data fitur ini, kecuali pengguna memintanya secara eksplisit.
- Jangan mengandalkan transaction_code saja untuk mengenali transaksi karena data dapat berasal dari lebih dari satu store.
3.2 Supabase Non-Core
Non-Core adalah tempat pencatatan item yang sudah diverifikasi checker.
- Non-Core hanya memiliki satu tabel item transaksi yang strukturnya mengikuti tabel item transaksi di Core.
- Tidak ada tabel pos_transactions/header transaksi di Non-Core.
- Tidak ada tabel status terpisah.
- Tidak ada kolom status atau kolom status tambahan.
- Jangan membuat tabel lain, menambah kolom status, atau mengganti struktur tanpa instruksi eksplisit pengguna.
- Baris item hanya dimasukkan ke Non-Core ketika checker mencentang item sebagai hasil verifikasi.
- Jika checklist item dibatalkan sebelum bill selesai, hapus baris pasangan item tersebut dari Non-Core agar item kembali dianggap belum diverifikasi.
Gunakan nama tabel yang benar-benar tersedia di proyek Non-Core. Jangan rename tabel yang sudah ada hanya karena penamaan pada dokumen berbeda.
3.3 Identitas untuk mencocokkan item
Pada schema yang telah diberikan, primary key item bersifat gabungan:
(store_id, transaction_code, line_number)
Gunakan ketiga nilai tersebut untuk mencocokkan item Core dan Non-Core. Jangan mencocokkan hanya berdasarkan nama menu, item_code, atau transaction_code.

Satu bill dikelompokkan berdasarkan:
(store_id, transaction_code)
Header bill dibaca dari pos_transactions di Core, sedangkan baris item dibaca dari pos_transaction_items di Core.
4. Aturan status KDS — status dihitung, bukan disimpan
Status utama yang boleh ditampilkan hanya:
- Dalam Proses
- Selesai
Jangan membuat status perantara seperti Menunggu Checker, Siap Diperiksa, atau Ke Checker.

Status diturunkan dari perbandingan baris item Core dan Non-Core:
1. Item ada di Core tetapi belum memiliki pasangan di Non-Core: item belum diverifikasi.
2. Item Core memiliki pasangan dengan kunci gabungan yang sama di Non-Core: item sudah diverifikasi.
3. Jika masih ada setidaknya satu item bill yang belum memiliki pasangan, bill berstatus Dalam Proses.
4. Jika semua item bill sudah memiliki pasangan di Non-Core, mulai countdown finalisasi 30 detik.
5. Selama countdown berjalan, bill tetap berstatus Dalam Proses.
6. Setelah 30 detik berlalu dan semua pasangan item masih lengkap, bill ditampilkan sebagai Selesai.
Status Selesai adalah hasil perhitungan aplikasi, bukan nilai yang ditulis ke kolom status atau tabel transaksi.
5. Peran checker dan interaksi KDS
- Checker adalah satu-satunya pengguna yang berinteraksi dengan checklist pada KDS.
- Staf dapur tidak perlu mencentang, mengubah, atau memperbarui data melalui KDS.
- Setiap item di dalam bill memiliki checkbox sendiri.
- Saat checker mencentang item, buat/simpan baris item yang cocok ke tabel item Non-Core.
- Saat checker membatalkan checklist, hapus baris item yang cocok dari Non-Core selama bill belum selesai.
- Tampilkan perubahan checklist secara jelas, misalnya tanda centang dan teks item tercoret.
- Jangan menganggap seluruh bill selesai hanya karena satu item dicentang.
6. Aturan countdown 30 detik
- Countdown hanya dimulai setelah semua item dari satu bill di Core memiliki pasangan di Non-Core.
- Waktu mulai countdown adalah waktu verifikasi item terakhir pada bill tersebut.
- Waktu verifikasi diwakili oleh occurred_at pada data Non-Core sesuai rancangan pengguna.
- Sisa waktu dihitung dari timestamp yang tersimpan, bukan hanya dari timer lokal di browser. Dengan demikian countdown tidak kembali ke 30 detik ketika halaman direfresh atau monitor dibuka ulang.
- Rumus konseptual:
verification_completed_at = waktu verifikasi item terakhir di Non-Core
elapsed_seconds = waktu_sekarang - verification_completed_at
remaining_seconds = max(0, 30 - elapsed_seconds)
- Jika salah satu pasangan item dihapus sebelum countdown berakhir, bill kembali ke Dalam Proses dan countdown tidak lagi berlaku.
- Jika item tersebut diverifikasi kembali, gunakan timestamp verifikasi terbaru sebagai acuan countdown baru.
- Gunakan timestamp bertipe waktu yang konsisten dan parsing timestamp secara benar. Jangan mengasumsikan zona waktu lokal dari string timestamp.
- Tampilan angka countdown boleh diperbarui setiap detik di frontend, tetapi sumber waktunya harus berasal dari timestamp tersimpan.
- Jangan menambahkan kolom atau tabel untuk menyimpan status/countdown.
- Jangan membuat kebijakan koreksi setelah bill berstatus Selesai tanpa arahan pengguna.
7. Hal penting yang harus diverifikasi sebelum implementasi timestamp
Ada perbedaan yang perlu diperiksa pada struktur yang pernah diberikan:
- Dalam schema.json sebelumnya, occurred_at berada di tabel pos_transactions, bukan di pos_transaction_items.
- Pengguna menginginkan occurred_at Core sebagai waktu pesanan masuk dan occurred_at Non-Core sebagai waktu item selesai diverifikasi, sementara tabel Non-Core mengikuti struktur tabel item.
Karena itu, sebelum menulis kode sinkronisasi atau query timestamp:
1. Periksa schema aktual kedua proyek Supabase.
2. Pastikan apakah tabel item Non-Core yang benar-benar tersedia memiliki kolom occurred_at.
3. Jangan memindahkan kolom, menambah kolom, membuat tabel baru, atau mengubah schema secara otomatis.
4. Jika schema aktual tidak mendukung pencatatan waktu verifikasi sesuai rancangan, jelaskan konflik tersebut kepada pengguna dan minta keputusan sebelum mengubah database.
Jangan menyelesaikan ketidaksesuaian schema dengan asumsi tersembunyi.
8. Batas penggunaan data
Untuk kebutuhan KDS, gunakan hanya:
- Core: pos_transactions dan pos_transaction_items.
- Non-Core: satu tabel item transaksi untuk menyimpan item yang sudah diverifikasi.
Jangan menggunakan tabel stores, integration_credentials, sync_runs, app_users, view pos_hourly_item_sales, atau file items.csv sebagai sumber fitur KDS kecuali pengguna meminta secara eksplisit.

Jangan menganggap data historis POS sudah mempunyai nomor meja, status pengerjaan dapur, status checker, atau waktu selesai memasak apabila atribut tersebut tidak ditemukan pada sumber aktual.
9. Customer Display
- Customer Display adalah tampilan untuk pelanggan, bukan halaman checklist checker.
- Tampilkan informasi pesanan dan status yang relevan bagi pelanggan.
- Gunakan logika status bill yang sama dengan KDS agar tidak terjadi perbedaan status antara monitor dapur dan monitor pelanggan.
- Jangan menampilkan kontrol checklist atau data internal checker pada Customer Display.
- Jangan mengarang nomor meja atau estimasi waktu. Periksa ketersediaan sumber datanya terlebih dahulu.
10. React, Supabase, AI, dan keamanan
- Gunakan React sebagai frontend dan Supabase sesuai konfigurasi repository yang sudah ada.
- AI merupakan bagian dari cakupan capstone, tetapi fungsi AI spesifik untuk KDS belum ditetapkan. Jangan menambahkan chatbot, prediksi, rekomendasi, atau model AI ke KDS tanpa permintaan pengguna.
- Periksa cara autentikasi dan akses Supabase yang sudah diterapkan sebelum mengubahnya.
- Jangan pernah menaruh Supabase secret key/service-role key di kode frontend atau variabel environment yang diekspos ke browser (misalnya variabel VITE_*).
- Jika operasi membutuhkan secret key, jalankan di lingkungan server yang aman. Jangan memutuskan framework backend baru tanpa memeriksa proyek dan meminta persetujuan bila memang perlu.
- Jangan menonaktifkan Row Level Security (RLS) sebagai jalan pintas.
- Jangan menampilkan credential, token, atau data pelanggan di log, screenshot, atau dokumentasi.
- Simpan credential melalui environment variable dan jangan commit file .env berisi secret.
11. Kualitas implementasi dan pengujian
Sebelum menyatakan fitur selesai, uji setidaknya kondisi berikut:
1. Bill baru di Core tanpa item pasangan di Non-Core tampil Dalam Proses.
2. Hanya sebagian item yang diverifikasi: bill tetap Dalam Proses.
3. Semua item memiliki pasangan: countdown dimulai dari waktu verifikasi item terakhir.
4. Halaman direfresh ketika countdown berjalan: sisa countdown tetap dihitung dari timestamp tersimpan.
5. Satu pasangan item dihapus sebelum 30 detik: countdown dibatalkan dan bill kembali Dalam Proses.
6. Item diverifikasi kembali: countdown baru menggunakan timestamp verifikasi terbaru.
7. Countdown mencapai nol dengan semua pasangan tetap lengkap: bill tampil Selesai.
8. Dua store memiliki transaction_code yang sama: item dan bill tidak boleh tercampur.
9. Operasi insert berulang tidak membuat duplikasi item.
10. KDS dan Customer Display memperoleh hasil status bill yang konsisten.
Gunakan test runner, lint, dan build yang benar-benar tersedia pada repository. Jangan menambahkan tool pengujian baru tanpa kebutuhan yang jelas.
12. Urutan kerja setiap kali menerima tugas
1. Baca instruksi ini dan pahami permintaan terbaru pengguna.
2. Periksa struktur repository dan file terkait sebelum mengedit.
3. Periksa schema aktual Core dan Non-Core bila tugas menyentuh database atau query.
4. Nyatakan rencana singkat dan file yang kemungkinan akan diubah jika pekerjaan mencakup beberapa langkah.
5. Implementasikan hanya ruang lingkup yang diminta.
6. Jalankan pemeriksaan yang tersedia.
7. Laporkan perubahan, cara menjalankan, hasil pengujian, dan hal yang belum dapat diverifikasi.
Prioritas tertinggi: jangan mengubah keputusan arsitektur Core/Non-Core, jangan menambah status atau tabel, dan jangan mengasumsikan struktur data yang belum diverifikasi tanpa persetujuan pengguna.

## KDS Interface Design Specification

### 1. Design Direction
Build the Kitchen Display System (KDS) according to the previously approved Sarkop KDS interface. Do not redesign, replace, simplify, or introduce a different visual concept without explicit approval.

The interface must be a modern, clean, high-contrast kitchen dashboard optimized for landscape monitors.

### 2. Color Palette
- Main background: #111827 (dark navy).
- Secondary surface: #1F2937.
- Bill background: #F9FAFB.
- Bill border: #E5E7EB.
- Main text on light surfaces: #111827.
- Muted text: #6B7280.
- Process/warning accent: #FBBF24.
- Success accent: #16A34A.
- Checked item background: #DCFCE7.
- Checked item border: #86EFAC.
- Countdown background: #FEF3C7.
- Countdown text: #92400E.
- Completed background: #DCFCE7.
- Completed text: #166534.

### 3. Main Layout
Maintain this component order:
1. Header.
2. Three statistic cards.
3. Order status filters.
4. Bill/order card grid.

Header:
- Left: chef icon, SARKOP KITCHEN title, Kitchen Display System subtitle.
- Right: ONLINE indicator.
- Use dark navy background.

Statistics:
- Total Bill.
- Dalam Proses.
- Selesai.
- Display three equal-width cards in one row.
- Use white, yellow, and green number accents respectively.

Filters:
- Semua.
- Dalam Proses.
- Selesai.
- Display as compact filter controls below statistics.
- Filters only change visible bill cards; they must not change database state.

Order grid:
- Two columns on landscape desktop monitors.
- One column on narrow screens.
- Maintain consistent card spacing, padding, and alignment.
- Cards must be easy to scan from a distance.

### 4. Bill Card Specification
Each bill card must contain:
1. Bill/receipt number as a prominent heading.
2. One of the two statuses: Dalam Proses or Selesai.
3. Table number, when available.
4. Queue number/order information.
5. Item checklist.
6. Item quantity aligned on the right.
7. Verification progress text and progress bar.
8. A state-dependent footer.

Use a light surface (#F9FAFB), rounded corners, and subtle borders (#E5E7EB).

### 5. Item Checklist Appearance
- Each item is a separate, clearly clickable checkbox row.
- Checker is the only person who interacts with these checkboxes.
- Kitchen staff do not interact with the KDS.
- Unchecked items use a white background and dark text.
- Checked items use a pale green background (#DCFCE7), green border, and struck-through text.
- Keep item names readable and quantities visually separated.
- Never use a single checkbox for the entire bill.

### 6. Countdown Appearance and Behavior
- When every item in a bill has a matching verified record in Non-Core, automatically start a 30-second countdown.
- Display a prominent timer in a yellow panel (#FEF3C7), using dark amber text (#92400E).
- Example format: 00:30, 00:29, 00:28.
- During countdown, the bill status remains Dalam Proses.
- When countdown reaches zero, automatically display Selesai.
- If any verified item is unchecked/removed during countdown, cancel the countdown and return the bill to Dalam Proses.
- Do not add a third status or an additional confirmation button.
- The countdown must use a reliable timestamp-based calculation, not depend solely on a browser interval.

### 7. Completed Bill Appearance
- Display a green success panel.
- Show the message Pesanan Selesai.
- Show that checker verification is complete and the order is ready for delivery.
- Disable further checklist modifications for a completed bill unless an authorized correction process is explicitly specified.

### 8. Interaction Restrictions
- Checker is the only KDS operator.
- Checklist interactions are the primary user interaction.
- Do not add kitchen staff buttons, a separate checker page, a separate ready-for-checker status, or a manual complete/submit button.
- Do not add unnecessary charts, sidebars, navigation menus, or decorative widgets.
- Do not add a Reset Demo button to the production interface.

### 9. Responsive Design
- Primary target: landscape 16:9 monitor.
- Desktop and laptop landscape: two bill columns where cards remain readable.
- Tablet: one or two columns depending on available width.
- Mobile: one column.
- Never sacrifice checkbox size or item readability to fit more cards.

### 10. Visual Acceptance Criteria
The implementation is accepted only when:
- The dark navy header and background match the approved design.
- All three statistics are present.
- All three filters are present.
- Bill cards use a two-column desktop grid.
- Each bill displays individually checkable items.
- Checked items have green backgrounds and struck-through names.
- The progress bar reflects verified item count.
- The 30-second countdown is visually prominent.
- Only Dalam Proses and Selesai statuses appear.
- The interface has no kitchen staff interactions or separate checker page.
- The layout remains readable on a landscape monitor.
