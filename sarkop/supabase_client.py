"""Akses Supabase (Auth + REST) memakai publishable key + token login pengguna."""

from concurrent.futures import ThreadPoolExecutor
import threading
import time

import requests

from . import config

ITEM_COLUMNS = ["store_id", "transaction_code", "line_number", "item_code", "item_name",
                "category", "quantity", "returned_quantity", "gross_sales"]
TX_COLUMNS = ["receipt_number", "business_date", "business_hour", "occurred_at",
              "subtotal", "grand_total", "payment_type", "synced_at"]
RAW_COLUMNS = ITEM_COLUMNS + TX_COLUMNS


class AuthError(Exception):
    """Login gagal / sesi kedaluwarsa."""


class FetchError(Exception):
    """Gagal mengambil data."""


def _base(url: str | None, key: str | None) -> tuple[str, str]:
    url = (url or config.SUPABASE_URL).rstrip("/")
    key = key or config.SUPABASE_PUBLISHABLE_KEY
    if not url or not key:
        raise FetchError("SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY belum diatur.")
    return url, key


def _session_from(payload: dict) -> dict:
    return {
        "access_token": payload["access_token"],
        "refresh_token": payload["refresh_token"],
        "expires_at": int(payload.get("expires_at") or time.time() + int(payload.get("expires_in", 3600))),
        "email": (payload.get("user") or {}).get("email", ""),
    }


def _auth(grant: str, body: dict, url=None, key=None) -> dict:
    url, key = _base(url, key)
    try:
        r = requests.post(f"{url}/auth/v1/token", params={"grant_type": grant},
                          headers={"apikey": key, "Content-Type": "application/json"}, json=body, timeout=20)
    except requests.RequestException as e:
        raise AuthError("Tidak bisa terhubung ke server. Periksa koneksi internet.") from e
    if r.status_code in (400, 401, 403):
        raise AuthError("Email atau kata sandi salah." if grant == "password" else "Sesi berakhir, silakan login ulang.")
    if not r.ok:
        raise AuthError(f"Login gagal ({r.status_code}).")
    return _session_from(r.json())


def sign_in(email: str, password: str, url=None, key=None) -> dict:
    return _auth("password", {"email": email, "password": password}, url, key)


def refresh(refresh_token: str, url=None, key=None) -> dict:
    return _auth("refresh_token", {"refresh_token": refresh_token}, url, key)


def ensure_fresh(session: dict, margin: int = 120) -> dict:
    """Perbarui token bila hampir kedaluwarsa. Mengembalikan sesi (baru/lama)."""
    if session["expires_at"] - time.time() > margin:
        return session
    new = refresh(session["refresh_token"])
    new["email"] = new["email"] or session.get("email", "")
    return new


def _paginate(url: str, headers: dict, table: str, params: list[tuple[str, str]],
              page_size: int, progress=None) -> list[dict]:
    """Ambil seluruh halaman hasil query PostgREST secara paralel dengan retry."""
    local = threading.local()
    sessions: list[requests.Session] = []
    sessions_lock = threading.Lock()

    def get_session() -> requests.Session:
        s = getattr(local, "session", None)
        if s is None:
            s = requests.Session()
            local.session = s
            with sessions_lock:
                sessions.append(s)
        return s

    def page(offset: int, count: bool = False):
        h = {**headers, "Prefer": "count=exact"} if count else headers
        http = get_session()
        for attempt in range(4):
            try:
                r = http.get(f"{url}/rest/v1/{table}", headers=h,
                             params=params + [("limit", page_size), ("offset", offset)], timeout=90)
                if r.status_code < 500 or attempt == 3:
                    break
            except requests.RequestException as e:
                if attempt == 3:
                    raise FetchError(f"Gagal terhubung ke Supabase: {e}") from e
            time.sleep(1 + attempt * 2)
        if r.status_code == 401:
            raise AuthError("Sesi berakhir, silakan login ulang.")
        if not r.ok:
            raise FetchError(f"Gagal mengambil data ({r.status_code}): {r.text[:200]}")
        batch = r.json()
        total = None
        if count:
            cr = r.headers.get("Content-Range", "")
            tail = cr.split("/")[-1]
            total = int(tail) if tail.isdigit() else None
        return batch, total

    try:
        rows, total = page(0, count=True)
        if progress:
            progress(len(rows))
        if total is None:  # fallback berurutan
            offset = page_size
            while len(rows) == offset:
                batch, _ = page(offset)
                rows.extend(batch)
                offset += page_size
                if progress:
                    progress(len(rows))
            return rows
        offsets = list(range(page_size, total, page_size))
        if offsets:
            with ThreadPoolExecutor(max_workers=4) as pool:
                for batch, _ in pool.map(page, offsets):
                    rows.extend(batch)
                    if progress:
                        progress(len(rows))
        return rows
    finally:
        for s in sessions:
            s.close()


def fetch_rows(access_token: str, since: str | None = None, url=None, key=None, page_size=None,
               progress=None, date_from: str | None = None, date_before: str | None = None) -> list[dict]:
    """Ambil item transaksi + kolom transaksi induk.

    - `since`: ISO timestamp `synced_at` (incremental).
    - `date_from`: batas bawah inklusif `business_date` (YYYY-MM-DD), mis. data hari ini.
    - `date_before`: batas atas eksklusif `business_date` (YYYY-MM-DD), mis. data historis (< hari ini).
    """
    url, key = _base(url, key)
    page_size = page_size or config.PAGE_SIZE
    headers = {"apikey": key, "Authorization": f"Bearer {access_token}", "Accept": "application/json"}

    if since or date_from:
        tx_select = ",".join(["store_id", "transaction_code", *TX_COLUMNS])
        item_select = ",".join(ITEM_COLUMNS)
        params = [
            ("select", f"{tx_select},pos_transaction_items({item_select})"),
            ("order", "store_id.asc,transaction_code.asc"),
        ]
        if since:
            params.append(("synced_at", f"gte.{since}"))
        if date_from:
            params.append(("business_date", f"gte.{date_from}"))
        if date_before:
            params.append(("business_date", f"lt.{date_before}"))
        tx_rows = _paginate(url, headers, "pos_transactions", params, page_size, progress=progress)
        rows = []
        for tx in tx_rows:
            for row in tx.pop("pos_transaction_items", None) or []:
                for c in TX_COLUMNS:
                    row[c] = tx.get(c)
                rows.append(row)
        rows.sort(key=lambda r: (r["store_id"], r["transaction_code"], int(r.get("line_number") or 0)))
        if progress:
            progress(len(rows))
        return rows

    tx_select = ",".join(["store_id", "transaction_code", *TX_COLUMNS])
    tx_params = [("select", tx_select), ("order", "store_id.asc,transaction_code.asc")]
    if date_before:
        tx_params.append(("business_date", f"lt.{date_before}"))
    tx_rows = _paginate(url, headers, "pos_transactions", tx_params, page_size)
    tx_map = {(r["store_id"], r["transaction_code"]): r for r in tx_rows}

    item_rows = _paginate(
        url,
        headers,
        "pos_transaction_items",
        [("select", ",".join(ITEM_COLUMNS)), ("order", "store_id.asc,transaction_code.asc,line_number.asc")],
        page_size,
        progress=progress,
    )
    merged = []
    for row in item_rows:
        tx = tx_map.get((row["store_id"], row["transaction_code"]))
        if tx is None:
            continue
        for c in TX_COLUMNS:
            row[c] = tx.get(c)
        merged.append(row)
    return merged
