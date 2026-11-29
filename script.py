#!/usr/bin/env python3
"""Ambil transaksi hari ini beserta detail setiap item dari Supabase.

Variabel environment yang dibutuhkan:
  SUPABASE_URL          contoh: https://xxxx.supabase.co
  SUPABASE_SECRET_KEY   secret key server-side (jangan dipakai di frontend)

Contoh penggunaan:
  python script_transaksi_hari_ini.py
  python script_transaksi_hari_ini.py -o transaksi_hari_ini.json
  python script_transaksi_hari_ini.py -o transaksi_hari_ini.csv
  python script_transaksi_hari_ini.py --store-id <uuid> -o transaksi.json
  python script_transaksi_hari_ini.py --date 2026-11-25 -o transaksi.json

Tanpa --date, --from, atau --to, script otomatis mengambil business_date hari ini
berdasarkan tanggal lokal komputer yang menjalankan script.
"""

import argparse
import csv
import json
import os
import sys
from datetime import date
from decimal import Decimal, InvalidOperation

import requests

PAGE_SIZE = 1000

# Kolom dari tabel pos_transaction_items (satu baris untuk setiap item transaksi).
ITEM_COLUMNS = [
    "store_id",
    "transaction_code",
    "line_number",
    "item_code",
    "item_name",
    "category",
    "quantity",
    "returned_quantity",
    "gross_sales",
]

# Kolom dari tabel pos_transactions yang ikut ditampilkan pada setiap baris item.
TX_COLUMNS = [
    "receipt_number",
    "business_date",
    "business_hour",
    "occurred_at",
    "subtotal",
    "grand_total",
    "payment_type",
]

OUTPUT_COLUMNS = ITEM_COLUMNS + TX_COLUMNS + ["net_quantity"]


def calculate_net_quantity(quantity, returned_quantity):
    """Hitung jumlah item bersih setelah dikurangi jumlah yang dikembalikan."""
    try:
        quantity = Decimal(str(quantity or 0))
        returned_quantity = Decimal(str(returned_quantity or 0))
        result = max(quantity - returned_quantity, Decimal("0"))
        return float(result)
    except (InvalidOperation, TypeError, ValueError):
        return None


def fetch_items(
    base_url,
    api_key,
    store_id=None,
    selected_date=None,
    date_from=None,
    date_to=None,
    item_code=None,
):
    """Ambil detail item dan informasi transaksi induknya dari Supabase."""
    url = f"{base_url.rstrip('/')}/rest/v1/pos_transaction_items"
    headers = {
        "apikey": api_key,
        "Accept": "application/json",
    }

    # Relasi pos_transactions!inner digunakan agar item hanya diambil jika
    # transaksi induknya cocok dengan filter tanggal.
    select = ",".join(ITEM_COLUMNS) + f",pos_transactions!inner({','.join(TX_COLUMNS)})"
    filters = [
        ("select", select),
        ("order", "store_id.asc,transaction_code.asc,line_number.asc"),
    ]

    if store_id:
        filters.append(("store_id", f"eq.{store_id}"))
    if item_code:
        filters.append(("item_code", f"eq.{item_code}"))

    if selected_date:
        filters.append(("pos_transactions.business_date", f"eq.{selected_date}"))
    else:
        if date_from:
            filters.append(("pos_transactions.business_date", f"gte.{date_from}"))
        if date_to:
            filters.append(("pos_transactions.business_date", f"lte.{date_to}"))

    rows = []
    offset = 0

    while True:
        params = filters + [("limit", PAGE_SIZE), ("offset", offset)]

        try:
            response = requests.get(url, headers=headers, params=params, timeout=30)
        except requests.RequestException as error:
            sys.exit(f"Gagal terhubung ke Supabase: {error}")

        if not response.ok:
            sys.exit(
                f"Request gagal ({response.status_code}): {response.text}\n"
                "Periksa SUPABASE_URL, secret key, nama tabel, dan izin akses."
            )

        try:
            batch = response.json()
        except ValueError:
            sys.exit("Respons Supabase bukan JSON yang valid.")

        if not isinstance(batch, list):
            sys.exit(f"Format respons Supabase tidak sesuai: {batch}")

        for row in batch:
            transaction = row.pop("pos_transactions", None) or {}
            row.update({column: transaction.get(column) for column in TX_COLUMNS})
            row["net_quantity"] = calculate_net_quantity(
                row.get("quantity"), row.get("returned_quantity")
            )

        rows.extend(batch)

        if len(batch) < PAGE_SIZE:
            return rows

        offset += PAGE_SIZE


def save(rows, path):
    """Simpan hasil ke CSV atau JSON berdasarkan ekstensi nama file."""
    if path.lower().endswith(".csv"):
        with open(path, "w", newline="", encoding="utf-8-sig") as file:
            writer = csv.DictWriter(file, fieldnames=OUTPUT_COLUMNS)
            writer.writeheader()
            writer.writerows(rows)
    else:
        with open(path, "w", encoding="utf-8") as file:
            json.dump(rows, file, ensure_ascii=False, indent=2)


def main():
    parser = argparse.ArgumentParser(
        description="Ambil transaksi berdasarkan business_date beserta detail setiap item."
    )
    parser.add_argument("--store-id", help="UUID toko (opsional; tanpa ini semua toko diambil)")
    parser.add_argument("--date", help="Tanggal transaksi YYYY-MM-DD (default: hari ini)")
    parser.add_argument("--from", dest="date_from", help="Tanggal awal YYYY-MM-DD")
    parser.add_argument("--to", dest="date_to", help="Tanggal akhir YYYY-MM-DD")
    parser.add_argument("--item-code", help="Filter berdasarkan satu item_code")
    parser.add_argument(
        "-o", "--output", help="Nama file keluaran .json atau .csv (default: tampilkan JSON)"
    )
    args = parser.parse_args()

    if args.date and (args.date_from or args.date_to):
        parser.error("Gunakan --date saja, atau gunakan --from/--to. Jangan digabung.")

    # Validasi format tanggal sebelum mengirim request.
    for argument_name, value in (
        ("--date", args.date),
        ("--from", args.date_from),
        ("--to", args.date_to),
    ):
        if value:
            try:
                date.fromisoformat(value)
            except ValueError:
                parser.error(f"Format {argument_name} harus YYYY-MM-DD.")

    # Jika pengguna tidak mengisi tanggal/rentang, gunakan tanggal lokal komputer.
    selected_date = args.date
    if not selected_date and not args.date_from and not args.date_to:
        selected_date = date.today().isoformat()

    base_url = os.environ.get("SUPABASE_URL")
    api_key = os.environ.get("SUPABASE_SECRET_KEY")

    if not base_url or not api_key:
        sys.exit("Set SUPABASE_URL dan SUPABASE_SECRET_KEY terlebih dahulu.")

    rows = fetch_items(
        base_url=base_url,
        api_key=api_key,
        store_id=args.store_id,
        selected_date=selected_date,
        date_from=args.date_from,
        date_to=args.date_to,
        item_code=args.item_code,
    )

    if args.output:
        save(rows, args.output)
        print(f"{len(rows)} detail item transaksi disimpan ke {args.output}")
    else:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        print(f"\nTotal detail item: {len(rows)}", file=sys.stderr)


if __name__ == "__main__":
    main()
