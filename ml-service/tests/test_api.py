import shutil

import httpx
import pytest
from fastapi.testclient import TestClient

from app.gemini_client import GeminiClient
from app.message_context import MessageContext
from estimator.predictor import Predictor

STORE = "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e"
BODY = {"store_id": STORE, "ordered_at": "2026-12-14T12:30:00Z",
        "items": [{"item_name": "Nasi Beef Shortplate", "quantity": 2},
                  {"item_name": "Earl Grey (Dilmah)", "quantity": 1}],
        "queue_size": 4}


@pytest.fixture
def client(trained_models, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(trained_models))
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("GEMINI_MODEL", "")
    from app.main import app
    with TestClient(app) as c:
        yield c


def assert_error_shape(r, status, code):
    assert r.status_code == status
    body = r.json()
    assert set(body) == {"error"} and body["error"]["code"] == code and body["error"]["message"]
    assert "Traceback" not in r.text


def test_health_docs_and_model_info(client):
    h = client.get("/health").json()
    assert h["status"] == "ok" and h["model_loaded"] and h["is_synthetic"] is True
    assert client.get("/docs").status_code == 200
    assert client.get("/openapi.json").status_code == 200
    info = client.get("/model-info").json()
    assert info["is_synthetic"] is True and info["synthetic_warning"]
    assert info["test_metrics"]["mae"] >= 0


def test_predict_ok(client):
    r = client.post("/predict", json=BODY)
    assert r.status_code == 200
    d = r.json()
    assert d["method"] == "model" and d["is_synthetic"] is True
    assert d["range_min"] <= d["estimate_minutes"] <= d["range_max"]
    assert 2 <= d["range_min"] and d["range_max"] <= 60
    assert d["customer_message"] is None


@pytest.mark.parametrize("patch", [
    {"store_id": None},
    {"ordered_at": "2026-12-14T12:30:00"},          # tanpa zona waktu
    {"ordered_at": "bukan tanggal"},
    {"items": []},
    {"items": [{"item_name": "Nasi", "quantity": 0}]},
    {"items": [{"item_name": "", "quantity": 1}]},
    {"queue_size": -1},
    {"unknown_field": 1},
])
def test_invalid_input_consistent_error(client, patch):
    body = {**BODY, **patch}
    body = {k: v for k, v in body.items() if v is not None}
    assert_error_shape(client.post("/predict", json=body), 422, "INVALID_INPUT")


def test_malformed_json_and_unknown_route(client):
    r = client.post("/predict", content=b"{bukan json", headers={"content-type": "application/json"})
    assert_error_shape(r, 422, "INVALID_INPUT")
    assert_error_shape(client.get("/tidak-ada"), 404, "NOT_FOUND")
    assert_error_shape(client.get("/predict"), 405, "METHOD_NOT_ALLOWED")


def test_unknown_item_goes_to_lainnya_with_warning(client):
    body = {**BODY, "items": [{"item_name": "Menu Rahasia Baru", "quantity": 1}]}
    r = client.post("/predict", json=body)
    assert r.status_code == 200
    assert any("Lainnya" in w and "Menu Rahasia Baru" in w for w in r.json()["warnings"])


def test_unknown_store_and_missing_queue_warn(client):
    body = {**BODY, "store_id": "toko-baru"}
    body.pop("queue_size")
    r = client.post("/predict", json=body)
    assert r.status_code == 200
    ws = " ".join(r.json()["warnings"])
    assert "store_id tidak dikenal" in ws and "queue_size" in ws


def test_model_missing_uses_fallback(trained_models, tmp_path):
    for f in ["metadata.json", "baseline.json", "menu_mapping.json"]:
        shutil.copy(trained_models / f, tmp_path / f)          # model.joblib sengaja tidak disalin
    p = Predictor(tmp_path)
    assert p.status == "degraded"
    from datetime import datetime, timezone
    r = p.predict(STORE, datetime(2026, 12, 14, 12, 30, tzinfo=timezone.utc), [("Nasi Beef Shortplate", 2)], 3)
    assert r.method == "fallback" and r.range_min <= r.estimate_minutes <= r.range_max


def test_corrupt_model_uses_fallback_via_api(trained_models, tmp_path, monkeypatch):
    for f in ["metadata.json", "baseline.json", "menu_mapping.json"]:
        shutil.copy(trained_models / f, tmp_path / f)
    (tmp_path / "model.joblib").write_bytes(b"rusak")
    monkeypatch.setenv("MODEL_DIR", str(tmp_path))
    from app.main import app
    with TestClient(app) as c:
        assert c.get("/health").json()["status"] == "degraded"
        d = c.post("/predict", json=BODY).json()
        assert d["method"] == "fallback"


def test_no_artifacts_returns_503(tmp_path, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(tmp_path))
    from app.main import app
    with TestClient(app) as c:
        assert c.get("/health").json()["status"] == "unavailable"
        assert_error_shape(c.post("/predict", json=BODY), 503, "MODEL_UNAVAILABLE")
        assert_error_shape(c.get("/model-info"), 503, "MODEL_UNAVAILABLE")


# ------------------------------------------------------------------ Gemini
CTX = MessageContext("ramai", "malam", "minuman saja", ("teh tarik",))


def gemini_with(handler, retries=2):
    return GeminiClient(api_key="dummy", model="dummy-model", timeout=1, max_retries=retries, backoff=0,
                        transport=httpx.MockTransport(handler))


def ok_payload(text):
    return {"candidates": [{"content": {"parts": [{"text": text}]}}]}


@pytest.mark.parametrize("handler,reason", [
    (lambda req: httpx.Response(429, json={}), "rate_limited"),
    (lambda req: httpx.Response(500, json={}), "http_error"),
    (lambda req: httpx.Response(403, json={}), "client_error"),
    (lambda req: (_ for _ in ()).throw(httpx.ReadTimeout("t", request=req)), "timeout"),
    (lambda req: httpx.Response(200, json=ok_payload("Pesanan siap sekitar 5 menit sejak dipesan.")), "invalid_output"),
    (lambda req: httpx.Response(200, json=ok_payload("Pesanan pasti siap sekitar [RENTANG] menit sejak dipesan.")), "invalid_output"),
    (lambda req: httpx.Response(200, json={"weird": True}), "invalid_output"),
])
def test_gemini_failures_fall_back_to_template(handler, reason):
    calls = {"n": 0}

    def counting(req):
        calls["n"] += 1
        return handler(req)

    m = gemini_with(counting).generate(CTX, 10, 14)
    assert m.source == "template" and m.fallback_reason == reason
    assert "10-14" in m.text
    assert calls["n"] == (1 if reason in {"client_error", "rate_limited"} else 3)  # 4xx (termasuk 429) tidak di-retry


def test_gemini_retry_then_success_and_numbers_from_model():
    seq = iter([httpx.Response(500, json={}),
                httpx.Response(200, json=ok_payload("Terima kasih! Pesanan Anda siap sekitar [RENTANG] menit sejak dipesan."))])
    m = gemini_with(lambda req: next(seq)).generate(CTX, 10, 14)
    assert m.source == "gemini" and m.text.endswith("sekitar 10-14 menit sejak dipesan.")


def test_gemini_not_configured_uses_template():
    m = GeminiClient(api_key="", model="").generate(CTX, 10, 14)
    assert m.source == "template" and m.fallback_reason == "not_configured"


def test_predict_with_message_still_returns_estimate_when_gemini_fails(client):
    client.app.state.gemini = gemini_with(lambda req: httpx.Response(429, json={}), retries=1)
    r = client.post("/predict", json={**BODY, "include_message": True})
    d = r.json()
    assert r.status_code == 200 and d["estimate_minutes"] > 0
    assert d["customer_message"]["source"] == "template"
    assert f"{d['range_min']}-{d['range_max']}" in d["customer_message"]["text"]


def test_cors_from_env(monkeypatch, trained_models):
    import importlib

    import app.main as main
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "http://kasir.local")
    monkeypatch.setenv("MODEL_DIR", str(trained_models))
    m = importlib.reload(main)
    with TestClient(m.app) as c:
        r = c.options("/predict", headers={"Origin": "http://kasir.local", "Access-Control-Request-Method": "POST"})
        assert r.headers.get("access-control-allow-origin") == "http://kasir.local"
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "")
    importlib.reload(main)
