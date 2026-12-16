# Sarkop — Dashboard Penjualan, API Publik & KDS

Repositori ini berisi:

- **Dashboard penjualan** (Streamlit, `streamlit_app.py`) — login Supabase, data diperbarui otomatis tiap 2 menit.
- **API publik read-only** (FastAPI, `api/main.py`) — menerima snapshot dari dashboard, tidak mengakses Supabase.
- **Pipeline data** (`sarkop/`) dan CLI `run.py`.
- Aplikasi **KDS & Customer Display** (React + Vite, folder `src/`) — lihat bagian akhir.

```
sarkop/            constants, config, supabase_client, pipeline, metrics, snapshot
streamlit_app.py   dashboard
api/main.py        API publik
run.py             CLI: fetch | prepare | dashboard | api
data/clean/        category_mapping.json + hasil `prepare`
data/raw/          hasil `fetch` (tidak di-commit)
```

## Setup lokal

```bash
python -m venv .venv
.venv\Scripts\activate            # Windows  (Linux/Mac: source .venv/bin/activate)
pip install -r requirements.txt -r api/requirements.txt
```

`.env` (sudah dipakai aplikasi KDS) cukup berisi `VITE_SUPABASE_URL` dan `VITE_SUPABASE_PUBLISHABLE_KEY`.
Bisa juga memakai `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`. Opsional: `API_URL`, `API_PUSH_TOKEN`.

## Perintah `run.py`

| Perintah | Fungsi |
|---|---|
| `python run.py fetch [--incremental]` | Login (env `SUPABASE_EMAIL`/`SUPABASE_PASSWORD` atau ditanya) lalu simpan data ke `data/raw/transaction_items.csv` |
| `python run.py prepare` | Olah `data/raw` → CSV bersih & agregat di `data/clean/` |
| `python run.py dashboard` | Jalankan dashboard (`streamlit run streamlit_app.py`) |
| `python run.py api [--port 8000] [--reload]` | Jalankan API (`uvicorn api.main:app`) |

Dashboard tidak butuh `fetch`/`prepare`; ia mengambil data langsung setelah login.

## Menjalankan Dashboard & API secara lokal

Jalankan di **2 terminal terpisah** (gunakan nilai `API_PUSH_TOKEN` yang sama):

**Terminal 1 — FastAPI:**
```powershell
$env:API_PUSH_TOKEN="token-tes-lokal"
python run.py api --port 8000 --reload
```
Buka `http://127.0.0.1:8000/docs` untuk melihat daftar endpoint.

**Terminal 2 — Dashboard Streamlit:**
```powershell
$env:API_URL="http://127.0.0.1:8000"
$env:API_PUSH_TOKEN="token-tes-lokal"
python run.py dashboard
```
Buka `http://localhost:8501` lalu login. Setelah data dimuat, dashboard otomatis mengirim snapshot ke API sehingga endpoint `GET` (`/kpi`, `/rush-hour`, dll.) langsung bisa diakses. *(Opsional: agar API langsung memiliki data awal tanpa menunggu login dashboard, jalankan `python run.py fetch` lalu `python run.py prepare` terlebih dahulu.)*

## Deploy

### Dashboard — Streamlit Community Cloud
1. New app → pilih repo/branch, **Main file path**: `streamlit_app.py` (atau `dashboard/streamlit_app.py` bila repo induk).
2. Advanced settings → Python 3.12.
3. **Secrets**: tempel isi `.streamlit/secrets.toml.example` lalu isi nilainya
   (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `API_URL`, `API_PUSH_TOKEN`).

### API — Render
1. New → **Blueprint** → pilih repo (memakai `render.yaml`). Bila repo induk, ubah `rootDir` menjadi `dashboard`.
2. Isi env **`API_PUSH_TOKEN`** (token acak panjang, sama dengan di secrets Streamlit).
3. Salin URL layanan (mis. `https://sarkop-analytics-api.onrender.com`) ke `API_URL` di secrets Streamlit.

Catatan: Disk Render gratis tidak permanen (ephemeral). `api/main.py` dapat memuat `data/clean/*.csv` sebagai cold-start fallback ketika `data/snapshot.json` belum ada di disk, dan secara otomatis melakukan refresh dengan data live setiap kali dashboard mengirim `POST /snapshot`.

## Endpoint API

Dokumentasi interaktif: `{API_URL}/docs`. Filter opsional: `store` (nama cabang), `start`, `end` (`YYYY-MM-DD`).

| Endpoint | Isi |
|---|---|
| `GET /`, `/health` | Info & status |
| `GET /meta` | Waktu pembaruan terakhir, cakupan tanggal, daftar cabang & shift |
| `GET /kpi` | Omzet, pesanan, rata-rata belanja, rata-rata per hari |
| `GET /rush-hour` | Rata-rata pesanan per jam per shift, jam puncak tiap shift, heatmap hari×jam |
| `GET /daily-sales?period=day\|week` | Tren omzet & pesanan |
| `GET /stores` | Perbandingan cabang & hari paling ramai |
| `GET /top-menu?limit=10` | Menu terlaris & paling jarang laku |
| `GET /menu-pairs?limit=10` | Menu yang sering dibeli bersamaan (seluruh periode) |
| `GET /payments` | Metode pembayaran |
| `POST /snapshot` | Khusus dashboard, header `X-Push-Token` |

Respons `503` berarti API belum menerima data dari dashboard.

## KDS & Customer Display (React)

```bash
npm install
npm run dev        # / = KDS, /customer = Customer Display
npm run lint && npm run build && node --test tests/kdsLogic.test.mjs
```
