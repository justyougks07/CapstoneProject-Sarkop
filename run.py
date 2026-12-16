#!/usr/bin/env python3
"""Perintah proyek analitik Sarkop.

  python run.py fetch       ambil data dari Supabase -> data/raw/transaction_items.csv
  python run.py prepare     data/raw -> data/clean (CSV bersih & agregat)
  python run.py dashboard   jalankan dashboard Streamlit
  python run.py api         jalankan API (FastAPI/uvicorn)

Login `fetch`: env SUPABASE_EMAIL / SUPABASE_PASSWORD, atau diminta interaktif.
"""

import argparse
import getpass
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def cmd_fetch(args):
    from sarkop import pipeline, supabase_client as sb

    email = os.environ.get("SUPABASE_EMAIL") or input("Email: ").strip()
    password = os.environ.get("SUPABASE_PASSWORD") or getpass.getpass("Kata sandi: ")
    session = sb.sign_in(email, password)
    old, since = None, None
    if args.incremental:
        try:
            old = pipeline.load_raw()
            since = pipeline.max_cursor(old)
        except FileNotFoundError:
            pass
    print(f"Mengambil data{' sejak ' + since if since else ' (seluruh riwayat)'} ...")
    rows = sb.fetch_rows(session["access_token"], since=since,
                         progress=lambda n: print(f"\r  {n:,} baris", end="", flush=True))
    print()
    raw = pipeline.merge_raw(old, pipeline.rows_to_frame(rows))
    pipeline.save_raw(raw)
    print(f"Tersimpan {len(raw):,} baris item -> {pipeline.config.RAW_FILE.relative_to(ROOT)}")


def cmd_prepare(_args):
    from sarkop import pipeline

    tables = pipeline.run(pipeline.load_raw())
    pipeline.export_clean(tables)
    for k, df in tables.items():
        print(f"{pipeline.CLEAN_FILES[k]:24s} {len(df):>8,} baris")


def cmd_dashboard(args):
    sys.exit(subprocess.call([sys.executable, "-m", "streamlit", "run", str(ROOT / "streamlit_app.py"),
                              *args.extra]))


def cmd_api(args):
    sys.exit(subprocess.call([sys.executable, "-m", "uvicorn", "api.main:app", "--host", args.host,
                              "--port", str(args.port), *(["--reload"] if args.reload else [])], cwd=ROOT))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch", help="ambil data dari Supabase")
    f.add_argument("--incremental", action="store_true", help="hanya ambil data baru sejak fetch terakhir")
    f.set_defaults(func=cmd_fetch)
    sub.add_parser("prepare", help="bersihkan & agregasi data").set_defaults(func=cmd_prepare)
    d = sub.add_parser("dashboard", help="jalankan Streamlit")
    d.add_argument("extra", nargs=argparse.REMAINDER)
    d.set_defaults(func=cmd_dashboard)
    a = sub.add_parser("api", help="jalankan API")
    a.add_argument("--host", default="127.0.0.1")
    a.add_argument("--port", type=int, default=8000)
    a.add_argument("--reload", action="store_true")
    a.set_defaults(func=cmd_api)
    args = p.parse_args()
    try:
        args.func(args)
    except Exception as e:  # pesan ramah untuk CLI
        if type(e).__name__ in ("AuthError", "FetchError", "FileNotFoundError"):
            sys.exit(f"Error: {e}")
        raise


if __name__ == "__main__":
    main()
