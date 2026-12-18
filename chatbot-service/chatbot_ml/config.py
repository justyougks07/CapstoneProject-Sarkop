"""Membaca config/settings.yaml dan menyelesaikan path relatif terhadap folder chatbot-service."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml

ML_ROOT = Path(os.environ.get("ML_SERVICE_ROOT", Path(__file__).resolve().parents[1]))
DEFAULT_CONFIG_PATH = ML_ROOT / "config" / "settings.yaml"


def load_config(path: str | Path | None = None) -> dict[str, Any]:
    cfg_path = Path(path or os.environ.get("ML_CONFIG_PATH", DEFAULT_CONFIG_PATH))
    with open(cfg_path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def resolve(path: str | Path) -> Path:
    """Path relatif dianggap relatif terhadap folder chatbot-service/."""
    p = Path(path)
    return p if p.is_absolute() else ML_ROOT / p
