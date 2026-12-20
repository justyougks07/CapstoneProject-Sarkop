import os
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ML_SERVICE_ROOT", str(ROOT))
# Tes tidak boleh memakai key asli dari .env. load_dotenv tidak menimpa variabel yang sudah ada.
for _name in ("GEMINI_API_KEY", "GEMINI_MODEL", "SERVICE_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_OWNER_CHAT_ID"):
    os.environ[_name] = ""


@pytest.fixture(scope="session")
def cfg():
    from estimator.config import load_config
    return load_config()


@pytest.fixture(scope="session")
def trained_models(cfg):
    """Pastikan artefak model ada (latih bila belum)."""
    mdir = ROOT / "models"
    if not (mdir / "metadata.json").exists() or not (mdir / "model.joblib").exists():
        from estimator.train import run
        run(cfg)
    return mdir


@pytest.fixture(scope="session")
def trained_queue_models(trained_models, cfg):
    """Pastikan artefak model antrean ada (latih bila belum)."""
    if not (trained_models / "queue" / "metadata.json").exists():
        from estimator.train_queue import run
        run(cfg)
    return trained_models


def make_items(rows):
    cols = ["store_id", "transaction_code", "line_number", "item_name", "category", "net_quantity",
            "occurred_at", "business_hour"]
    return pd.DataFrame(rows, columns=cols)
