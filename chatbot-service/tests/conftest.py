import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ML_SERVICE_ROOT", str(ROOT))
# Tes tidak boleh memakai key asli dari .env. load_dotenv tidak menimpa variabel yang sudah ada.
for _name in ("GEMINI_API_KEY", "GEMINI_MODEL", "SERVICE_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_OWNER_CHAT_ID",
              "OWNER_API_KEY", "DASHBOARD_API_URL"):
    os.environ[_name] = ""


@pytest.fixture(scope="session")
def cfg():
    from chatbot_ml.config import load_config
    return load_config()
