"""Konfigurasi dari environment (.env / variabel sistem)."""

import os
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover
    load_dotenv = None

from .constants import *  # noqa: F401,F403

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
CLEAN_DIR = DATA_DIR / "clean"
RAW_FILE = RAW_DIR / "transaction_items.csv"
CATEGORY_MAPPING_FILE = CLEAN_DIR / "category_mapping.json"

if load_dotenv:
    load_dotenv(ROOT / ".env")


def env(*names: str, default: str = "") -> str:
    for n in names:
        v = os.environ.get(n)
        if v:
            return v.strip()
    return default


SUPABASE_URL = env("SUPABASE_URL", "VITE_SUPABASE_URL").rstrip("/")
SUPABASE_PUBLISHABLE_KEY = env("SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY")
API_URL = env("API_URL").rstrip("/")
API_PUSH_TOKEN = env("API_PUSH_TOKEN")
GEMINI_API_KEY = env("GEMINI_API_KEY")
GEMINI_MODEL = env("GEMINI_MODEL", default="gemini-2.5-flash")

REFRESH_SECONDS = 300          # interval auto-refresh dashboard (5 menit)
INCREMENTAL_OVERLAP_MIN = 10   # tumpang-tindih saat ambil data baru (menit)
PAGE_SIZE = 1000
