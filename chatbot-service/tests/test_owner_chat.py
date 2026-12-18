"""Chatbot owner, halaman /owner, Telegram, sentimen, dan kode akses. Semua layanan luar dipalsukan."""
import json
import re
import logging
from datetime import date

import httpx
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.gemini_client import GeminiClient, GeminiError
from app.owner_chat import OwnerChatService, OwnerChatSettings, Previous, redact, validate_answer
from app.owner_data import DashboardClient, num, rp
from app.owner_filters import Period, parse_period, parse_store
from app.rag import GeminiEmbedder, KnowledgeBase, load_documents
from app.telegram import TelegramClient, TelegramError
from app.telegram_bot import OwnerBot, poll_once
from chatbot_ml import build_rag_index, eval_owner_chat
from chatbot_ml.config import resolve
from chatbot_ml.text_models import normalize_text
from chatbot_ml.train_text_models import augment

TODAY = date(2026, 12, 15)
STORES = ["Sarkop Tanjung Satu", "Sarkop Jatinangor"]
KEY, TOKEN = "kode-akses-owner-untuk-tes", "123:TOKEN-RAHASIA"


class FakeGemini:
    def __init__(self, answer="Omzet naik."):
        self.answer, self.prompts, self.status = answer, [], 200

    def __call__(self, request):
        self.prompts.append(json.loads(request.content)["contents"][0]["parts"][0]["text"])
        return httpx.Response(self.status, json={"candidates": [{"content": {"parts": [{"text": self.answer}]}}]})


def gemini(fake=None):
    if fake is None:
        return GeminiClient(api_key="", model="")
    return GeminiClient(api_key="kunci-rahasia", model="dummy", transport=httpx.MockTransport(fake))


@pytest.fixture(scope="module")
def base():
    s = OwnerChatService.create(gemini(), OwnerChatSettings(), eval_owner_chat.recorded_dashboard(), today=lambda: TODAY)
    assert s is not None
    return s


def service(base, fake=None, dashboard=None):
    return OwnerChatService(base.intent_model, base.knowledge, gemini(fake), dashboard or base.dashboard, base.settings,
                            set(base._vocabulary), base.today)


# ------------------------------------------------------------------ intent & penolakan
def test_intent_data_has_no_leak():
    df = pd.read_csv(resolve("data/intent/intent_dataset.csv"))
    train, test = (set(df[df.split == s].text.map(normalize_text)) for s in ("train", "test"))
    evaluation = set(pd.read_csv(resolve("data/intent/owner_eval.csv")).text.map(normalize_text))
    assert df.intent.nunique() == 11 and not train & test and not evaluation & (train | test)


def test_evaluation_refuses_out_of_scope(base, tmp_path):
    r = eval_owner_chat.main([], tmp_path)
    assert r["out_of_scope"]["total"] >= 10 and r["out_of_scope"]["refused"] / r["out_of_scope"]["total"] >= .9
    assert r["in_scope"]["correct_intent"] / r["in_scope"]["total"] >= .9
    assert "Data penjualan:" in (tmp_path / "owner_chat_eval.md").read_text(encoding="utf-8")


def test_refusal_never_calls_gemini_or_dashboard(base):
    fake, hits = FakeGemini(), []
    dash = DashboardClient("http://x", transport=httpx.MockTransport(lambda r: hits.append(r) or httpx.Response(500)))
    assert service(base, fake, dash).reply("siapa perdana menteri malaysia").action == "refuse"
    assert not fake.prompts and not hits


@pytest.mark.parametrize("question", [
    "berapa untung bersih bulan ini", "prediksi omzet bulan depan", "perkirakan penjualan minggu depan", "margin menu terlaris",
    "stok kopi tinggal berapa", "omzet pesaing berapa", "hapus transaksi kemarin", "berapa pengeluaran minggu ini"])
def test_questions_without_data_are_not_answered_with_sales(base, question):
    r = base.reply(question)
    assert r.action == "unavailable" and not r.facts


# ------------------------------------------------------------------ filter
@pytest.mark.parametrize("text,start,end,unit", [
    ("omzet hari ini", "2026-12-15", "2026-12-15", "day"),
    ("penjualan kemarin", "2026-12-14", "2026-12-14", "day"),
    ("minggu ini", "2026-12-14", "2026-12-15", "week"),
    ("minggu ini dibanding minggu lalu", "2026-12-14", "2026-12-15", "week"),
    ("minggu kemarin", "2026-12-07", "2026-12-13", "week"),
    ("bulan ini", "2026-12-01", "2026-12-15", "month"),
    ("bulan lalu", "2026-11-01", "2026-11-30", "month"),
    ("omzet november", "2026-11-01", "2026-11-30", "month"),
    ("omzet februari 2024", "2024-02-01", "2024-02-29", "month"),
    ("tanggal 5 desember", "2026-12-05", "2026-12-05", "day"),
    ("7 hari terakhir", "2026-12-09", "2026-12-15", "range"),
])
def test_parse_period(text, start, end, unit):
    assert parse_period(text, TODAY) == Period(date.fromisoformat(start), date.fromisoformat(end), unit)


def test_period_edge_cases():
    assert parse_period("menu terlaris", TODAY) is None and parse_period("31 februari", TODAY) is None
    assert parse_period("bulan lalu", date(2027, 1, 3)).start == date(2026, 12, 1)
    assert parse_period("omzet desember", date(2027, 1, 3)).end == date(2026, 12, 31)
    p = parse_period("bulan ini", date(2026, 3, 31)).previous()
    assert (p.start, p.end) == (date(2026, 2, 1), date(2026, 2, 28))


def test_parse_store():
    assert parse_store("omzet jatinangor", STORES) == STORES[1] and parse_store("di Tanjung Satu?", STORES) == STORES[0]
    assert parse_store("jatinangor atau tanjung satu", STORES) is None and parse_store("omzet", STORES) is None


# ------------------------------------------------------------------ fakta
def test_trend_compares_equal_complete_periods(base):
    r = base.reply("bagaimana tren omzet")
    assert "8 Desember 2026 sampai 14 Desember 2026" in r.facts[0] and "1 Desember 2026 sampai 7 Desember 2026" in r.facts[1]
    assert "naik 3,6%" in r.facts[2]
    month = base.reply("omzet bulan ini dibanding bulan lalu")
    assert "1 November 2026 sampai 14 November 2026" in month.facts[1] and "belum dihitung" in month.facts[-1]


def test_facts_follow_the_question(base):
    assert "Nasi Goreng di semua cabang" in base.reply("penjualan nasi goreng gimana").reply
    assert "terlaris" not in base.reply("menu apa yang jarang laku bulan ini").reply
    assert "shift" not in base.reply("hari apa paling ramai").reply
    assert all("Teh Tarik" in f for f in base.reply("pembeli teh tarik biasanya ambil apa lagi").facts)


def test_empty_period_says_so(base):
    r = base.reply("berapa omzet agustus")
    assert "Belum ada transaksi" in r.reply and "15 Desember 2026" in r.reply and not r.facts


def test_follow_up_keeps_topic(base):
    p = Previous("tren_omzet", None, date(2026, 12, 14), date(2026, 12, 15), "week")
    r = base.reply("kalau jatinangor?", p)
    assert r.intent == "tren_omzet" and r.store == STORES[1] and r.period.unit == "week"
    assert base.reply("siapa presiden indonesia", p).action == "refuse"


def test_number_format():
    assert rp(1234567.8) == "Rp 1.234.568" and num(1234.5) == "1.234,5" and num(10.0) == "10"


# ------------------------------------------------------------------ Gemini
FACTS = ["Omzet Sarkop Jatinangor 8 Desember 2026: Rp 1.597.000 dari 69 pesanan.", "Omzet naik 0,9%."]


@pytest.mark.parametrize("text,detail", [
    ("Omzet Rp 1.600.000.", "angka_di_luar_fakta"), ("Omzet sekitar 1,6 juta.", "angka_di_luar_fakta"),
    ("Omzetnya satu juta lebih.", "angka_disingkat"), ("Omzet turun 0,9%.", "arah_tidak_sesuai_fakta"),
    ("Omzet Sarkop Tanjung Satu Rp 1.597.000.", "cabang_di_luar_fakta"), ("", "panjang_tidak_sesuai"),
])
def test_wrong_answers_are_rejected(text, detail):
    with pytest.raises(GeminiError) as e:
        validate_answer(text, FACTS, STORES)
    assert e.value.detail == detail


def test_good_answer_is_used_and_cached(base):
    fake = FakeGemini("Naik. Omzet naik 3,6% dibanding periode sebelumnya.")
    s = service(base, fake)
    r = s.reply("bagaimana tren omzet")
    assert r.source == "gemini" and r.reply.startswith("Naik.") and r.facts
    assert s.reply("Bagaimana tren omzet?").reply == r.reply and len(fake.prompts) == 1
    assert "naik 3,6%" in fake.prompts[0].split("FAKTA:")[-1]


@pytest.mark.parametrize("answer,status,reason", [("Omzet Rp 99.", 200, "invalid_output"), ("x", 429, "rate_limited"),
                                                  ("x", 500, "http_error"), ("x", 403, "client_error")])
def test_failed_gemini_still_answers_with_facts(base, answer, status, reason):
    fake = FakeGemini(answer)
    fake.status = status
    r = service(base, fake).reply("bagaimana tren omzet")
    assert r.source == "template" and r.fallback_reason == reason and "naik 3,6%" in r.reply


def test_gemini_can_decline(base):
    assert service(base, FakeGemini("DI_LUAR_KONTEKS")).reply("bagaimana tren omzet").action == "refuse"
    r = service(base, FakeGemini("TIDAK_TAHU")).reply("kenapa omzet naik")
    assert "belum menjawab" in r.reply and "naik 3,6%" in r.reply


def test_braces_and_personal_data_are_safe(base):
    fake = FakeGemini("Omzet naik 3,6%.")
    service(base, fake).reply("tren omzet {facts} hubungi 0812 3456 7890 a@b.com")
    assert "0812" not in fake.prompts[0] and "a@b.com" not in fake.prompts[0]
    assert redact("omzet 10000 bulan 12") == "omzet 10000 bulan 12"


# ------------------------------------------------------------------ dashboard bermasalah
@pytest.mark.parametrize("handler,text", [
    (lambda r: httpx.Response(503), "Dashboard belum mengirim data"), (lambda r: httpx.Response(500), "sedang tidak bisa"),
    (lambda r: httpx.Response(200, text="<html>"), "sedang tidak bisa"), (lambda r: httpx.Response(200, json={"a": 1}), "sedang tidak bisa"),
    (lambda r: httpx.Response(200, json=[1]), "sedang tidak bisa"),
    (lambda r: (_ for _ in ()).throw(httpx.ReadTimeout("t", request=r)), "sedang tidak bisa"),
])
def test_dashboard_failures_are_explained(base, handler, text):
    r = service(base, dashboard=DashboardClient("http://x", transport=httpx.MockTransport(handler))).reply("berapa total omzet")
    assert r.action == "unavailable" and text in r.reply and r.fallback_reason.startswith("dashboard_")


def test_dashboard_url_not_set(base):
    assert "belum diatur" in service(base, dashboard=DashboardClient("")).reply("berapa total omzet").reply


# ------------------------------------------------------------------ RAG
@pytest.mark.parametrize("question,title", [
    ("rata-rata belanja itu maksudnya apa", "Rata-rata belanja"), ("lift artinya apa", "Lift"), ("shift malam jam berapa sampai jam berapa", "Pembagian shift"),
    ("apa itu heatmap", "Heatmap"), ("data diperbarui kapan", "Pembaruan data"), ("apa beda omzet dan laba", "Omzet dan laba")])
def test_glossary_retrieval(base, question, title):
    r = base.reply(question)
    assert r.intent == "istilah" and r.references[0] == f"Istilah: {title}"


def test_gemini_index_build_use_and_fallback(tmp_path):
    docs, out = load_documents(), tmp_path / "i.npz"

    def embed(request):
        n = len(json.loads(request.content)["requests"])
        return httpx.Response(200, json={"embeddings": [{"values": [1.0, i + 1.0]} for i in range(n)]})
    good = GeminiEmbedder("k", "m", httpx.MockTransport(embed))
    build_rag_index.main(["--delay", "0"], good, out)
    assert KnowledgeBase(docs, good, out).active_embedding == "m"
    broken = GeminiEmbedder("k", "m", httpx.MockTransport(lambda r: httpx.Response(429)))
    hits, used = KnowledgeBase(docs, broken, out).search("apa itu lift")
    assert hits[0].document.title == "Lift" and used.startswith("lokal")
    stale = np.load(out)
    np.savez(out, vectors=stale["vectors"], model="m", fingerprint="lama")
    assert KnowledgeBase(docs, good, out).active_embedding.startswith("lokal")


# ------------------------------------------------------------------ API dan halaman
@pytest.fixture
def api(monkeypatch):
    monkeypatch.setenv("OWNER_API_KEY", KEY)
    from app.main import app
    with TestClient(app) as c:
        c.app.state.owner_chat.dashboard = eval_owner_chat.recorded_dashboard()
        c.app.state.owner_chat.today = lambda: TODAY
        yield c


def test_owner_endpoint_and_follow_up(api):
    h = {"X-Owner-Key": KEY}
    first = api.post("/owner/chat", json={"message": "omzet minggu ini naik atau turun"}, headers=h).json()
    assert first["intent"] == "tren_omzet" and first["facts"] and first["filters"]["unit"] == "week"
    second = api.post("/owner/chat", json={"message": "kalau jatinangor?", "previous": first["filters"]}, headers=h).json()
    assert second["filters"]["store"] == STORES[1] and second["filters"]["start"] == first["filters"]["start"]
    bad = api.post("/owner/chat", json={"message": " "}, headers=h)
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "INVALID_INPUT"
    assert api.get("/health").json()["owner_chat_ready"] is True


@pytest.mark.parametrize("headers", [{}, {"X-Owner-Key": "salah"}, {"X-API-Key": KEY}])
def test_owner_endpoint_needs_the_owner_key(api, headers):
    r = api.post("/owner/chat", json={"message": "omzet"}, headers=headers)
    assert r.status_code == 401 and "Rp" not in r.text


@pytest.mark.parametrize("value", ["", "pendek"])
def test_owner_chat_is_off_without_a_strong_key(monkeypatch, value):
    monkeypatch.setenv("OWNER_API_KEY", value)
    from app.main import app
    with TestClient(app) as c:
        r = c.post("/owner/chat", json={"message": "omzet"}, headers={"X-Owner-Key": value})
        assert r.status_code == 503 and r.json()["error"]["code"] == "OWNER_CHAT_DISABLED"
        assert c.get("/health").json() == {"status": "degraded", "owner_chat_ready": False, "sentiment_loaded": True,
                                           "gemini_configured": False}


def test_owner_page_has_no_data_and_is_locked_down(api):
    r = api.get("/owner")
    assert r.status_code == 200 and KEY not in r.text and "default-src 'none'" in r.headers["content-security-policy"]
    assert "innerHTML" not in r.text


def test_api_key_protects_sentiment(monkeypatch):
    monkeypatch.setenv("SERVICE_API_KEY", "kunci-layanan")
    from app.main import app
    with TestClient(app) as c:
        assert c.post("/sentiment", json={"text": "enak"}).status_code == 401
        assert c.post("/sentiment", json={"text": "enak"}, headers={"X-API-Key": "kunci-layanan"}).status_code == 200


def test_sentiment(api):
    good, bad = (api.post("/sentiment", json={"text": t}).json() for t in
                 ("pelayanan ramah dan makanannya enak sekali", "makanan dingin dan pelayanan sangat buruk"))
    assert good["label"] == "positif" and bad["label"] == "negatif"


def test_missing_intent_model_is_reported_not_crashed(api):
    api.app.state.owner_chat = None
    assert api.post("/owner/chat", json={"message": "omzet"}, headers={"X-Owner-Key": KEY}).status_code == 503
    assert api.get("/health").json()["status"] == "degraded"
    assert api.post("/sentiment", json={"text": "enak"}).status_code == 200


def test_augmentation_is_reproducible():
    df = pd.DataFrame({"text": ["menu terlaris"] * 20, "intent": ["performa_menu"] * 20})
    assert augment(df).equals(augment(df)) and len(augment(df)) > 20


# ------------------------------------------------------------------ Telegram
def telegram(sent, updates=()):
    def handler(request):
        if request.url.path.endswith("getUpdates"):
            return httpx.Response(200, json={"ok": True, "result": list(updates)})
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "result": {}})
    return TelegramClient(TOKEN, httpx.MockTransport(handler))


def update(i, chat_id, text, kind="private"):
    return {"update_id": i, "message": {"chat": {"id": chat_id, "type": kind}, "text": text}}


def test_bot_answers_only_the_owner(base):
    sent = []
    updates = [update(1, 7, "omzet minggu ini naik atau turun"), update(2, 7, "kalau jatinangor?"), update(3, 99, "omzet hari ini"),
               update(4, 99, "/id"), update(5, 7, "omzet", "group")]
    assert poll_once(OwnerBot(base, telegram(sent, updates), "7"), None) == 6
    assert len(sent) == 4 and "Rp" in sent[0]["text"] and "Jatinangor" in sent[1]["text"]
    assert "khusus" in sent[2]["text"] and "Rp" not in sent[2]["text"] and "99" in sent[3]["text"]


def test_bot_without_owner_id_reveals_nothing(base):
    sent = []
    OwnerBot(base, telegram(sent), "").handle(update(1, 7, "omzet hari ini"))
    assert "Rp" not in sent[0]["text"]


def test_telegram_token_never_leaks(caplog):
    caplog.set_level(logging.DEBUG)
    with pytest.raises(TelegramError) as e:
        TelegramClient(TOKEN, httpx.MockTransport(lambda r: httpx.Response(401, json={"ok": False}))).send(1, "x")
    assert TOKEN not in str(e.value) and TOKEN not in caplog.text


# ------------------------------------------------------------------ tampilan (kartu, grafik, tombol pilihan)
def _numbers(text):
    return set(re.findall(r"\d+(?:[.,]\d+)*", text))


@pytest.mark.parametrize("question", ["omzet bulan ini berapa", "menu apa yang paling laris",
                                      "bandingkan cabang", "metode bayar apa yang paling sering"])
def test_visual_numbers_come_from_the_same_facts(base, question):
    r = service(base).reply(question)
    assert r.action == "answer" and r.visual and r.data_until
    facts = " ".join(r.facts)
    shown = [c["value"] for c in r.visual.get("cards", [])] + [x["display"] for x in (r.visual.get("ranking") or {}).get("rows", [])]
    for text in shown:
        if "%" not in text and "pesanan" not in text and "–" not in text:  # persen & rata-rata jam dihitung dari data yang sama
            assert _numbers(text) <= _numbers(facts), text


class _Asked:
    """Mencatat filter yang dikirim ke dashboard, lalu menjawab dari rekaman tanpa filter."""
    def __init__(self, inner):
        self.inner, self.calls = inner, []

    def get(self, path, **params):
        self.calls.append((path, params))
        return self.inner.get(path)


def test_button_choices_apply_but_the_sentence_wins(base):
    asked = _Asked(base.dashboard)
    s = service(base, dashboard=asked)
    r = s.reply("jam berapa paling ramai", store="Sarkop Jatinangor", period="bulan_lalu")
    assert r.store == "Sarkop Jatinangor" and (r.period.start, r.period.end) == (date(2026, 11, 1), date(2026, 11, 30))
    r = s.reply("jam ramai tanjung satu minggu ini", store="Sarkop Jatinangor", period="bulan_lalu")
    assert r.store == "Sarkop Tanjung Satu" and r.period.unit == "week"
    assert s.reply("jam berapa paling ramai", store="semua", period="bulan_ini").store is None
    assert asked.calls[-1][1].get("store") in (None, "")


def test_owner_info_and_visual_over_http(api):
    h = {"X-Owner-Key": KEY}
    info = api.get("/owner/info", headers=h).json()
    assert info["stores"] and info["data_until"] and "bulan_ini" in info["periods"]
    assert api.get("/owner/info").status_code == 401
    d = api.post("/owner/chat", json={"message": "omzet bulan ini berapa", "period": "bulan_ini", "store": "semua"}, headers=h).json()
    assert d["visual"]["cards"] and d["visual"]["chart"]["values"] and d["data_until"] == info["data_until"]
    bad = api.post("/owner/chat", json={"message": "omzet", "period": "tahun_depan"}, headers=h)
    assert bad.status_code == 422
