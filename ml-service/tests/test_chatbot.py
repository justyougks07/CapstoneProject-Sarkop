"""Chatbot (intent, RAG, penolakan), sentimen, Telegram, dan API key. Semua layanan luar dipalsukan."""
import json
import logging

import httpx
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.chatbot import ChatService, ChatSettings, redact, validate_answer
from app.gemini_client import GeminiClient, GeminiError
from app.rag import Document, GeminiEmbedder, KnowledgeBase, fingerprint, load_documents
from app.telegram import OwnerNotifier, TelegramClient, TelegramError
from app.telegram_bot import poll_once
from estimator import build_rag_index, eval_chat
from estimator.config import resolve
from estimator.text_models import domain_overlap, normalize_text
from estimator.train_text_models import augment

TOKEN = "123:TOKEN-RAHASIA"


class FakeGemini:
    def __init__(self, answer="Ada Kentang Goreng, Kak."):
        self.answer, self.prompts, self.status = answer, [], 200

    def __call__(self, request):
        self.prompts.append(json.loads(request.content)["contents"][0]["parts"][0]["text"])
        return httpx.Response(self.status, json={"candidates": [{"content": {"parts": [{"text": self.answer}]}}]})


def gemini(fake=None, **kw):
    if fake is None:
        return GeminiClient(api_key="", model="")
    return GeminiClient(api_key="kunci-rahasia", model="dummy", transport=httpx.MockTransport(fake), max_retries=0, **kw)


@pytest.fixture(scope="module")
def base():
    service = ChatService.create(gemini(), ChatSettings(), with_notifier=False)
    assert service is not None
    return service


def with_gemini(base, fake=None, notifier=None, **kw):
    return ChatService(base.intent_model, base.sentiment_model, base.knowledge, gemini(fake, **kw), ChatSettings(),
                       notifier, set(base._vocabulary))


@pytest.fixture
def api(trained_models, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(trained_models))
    from app.main import app
    with TestClient(app) as c:
        yield c


# ------------------------------------------------------------------ intent & penolakan
def test_intent_dataset_has_enough_classes_and_no_leak():
    df = pd.read_csv(resolve("data/intent/intent_dataset.csv"))
    assert df.intent.nunique() >= 4
    train, test = (set(df[df.split == s].text.map(normalize_text)) for s in ("train", "test"))
    evaluation = set(pd.read_csv(resolve("data/intent/chat_eval.csv")).text.map(normalize_text))
    assert not train & test and not evaluation & (train | test)


def test_out_of_scope_questions_are_refused_without_calling_gemini(base):
    fake = FakeGemini()
    service = with_gemini(base, fake)
    report = eval_chat.run(service)
    assert report["out_of_scope"]["total"] >= 10
    assert report["out_of_scope"]["refused"] / report["out_of_scope"]["total"] >= 0.9
    assert report["in_scope"]["correct_intent"] / report["in_scope"]["total"] >= 0.9
    fake.prompts.clear()
    r = service.reply("siapa perdana menteri malaysia")
    assert r.action == "refuse" and "Sarkop" in r.reply and not fake.prompts


def test_domain_vocabulary_guard():
    assert domain_overlap("berapa gaji pegawai negeri", {"kopi", "menu"}) == 0
    assert domain_overlap("ada kopinya kak", {"kopi"}) == 1
    assert domain_overlap("ada apa saja", {"kopi"}) == 1  # tanpa kata penting: serahkan ke model intent


@pytest.mark.parametrize("message,intent,action", [
    ("mau pesan nasi goreng dua", "pemesanan", "direct_to_cashier"),
    ("pesanan saya sudah jadi belum", "status_pesanan", "answer"),
    ("berapa harga kopi susu", "tanya_produk", "direct_to_cashier"),
    ("halo kak", "sapaan", "answer"),
])
def test_static_routes_do_not_call_gemini(base, message, intent, action):
    fake = FakeGemini()
    r = with_gemini(base, fake).reply(message)
    assert (r.intent, r.action) == (intent, action) and not fake.prompts


# ------------------------------------------------------------------ RAG
def test_rag_sends_only_retrieved_context(base):
    fake = FakeGemini()
    service = with_gemini(base, fake)
    r = service.reply("ada kentang goreng tidak")
    assert r.source == "gemini" and r.action == "answer" and "Kentang Goreng" in r.references
    context = fake.prompts[0].split("KONTEKS:")[-1]
    assert "Kentang Goreng" in context and context.count("\n- ") <= ChatSettings().top_k
    assert service.reply("Ada kentang goreng tidak?") == r and len(fake.prompts) == 1  # dari cache


@pytest.mark.parametrize("raw,action", [("TIDAK_TAHU", "direct_to_cashier"), ("DI_LUAR_KONTEKS", "refuse")])
def test_gemini_can_decline(base, raw, action):
    r = with_gemini(base, FakeGemini(raw)).reply("ada kentang goreng tidak")
    assert r.action == action and raw not in r.reply


@pytest.mark.parametrize("raw", ["Harganya Rp 15 saja", "Kentang Goreng cuma lima belas ribu", "Ada 99 pilihan", ""])
def test_unsafe_answers_fall_back_to_template(base, raw):
    r = with_gemini(base, FakeGemini(raw)).reply("ada kentang goreng tidak")
    assert r.source == "template" and r.fallback_reason == "invalid_output" and "Kentang Goreng" in r.reply


def test_numbers_allowed_only_from_context():
    assert validate_answer("Ada Nasi 1 Porsi.", "- Nasi 1 Porsi") == "Ada Nasi 1 Porsi."
    with pytest.raises(GeminiError):
        validate_answer("Ada 2 porsi.", "- Nasi 1 Porsi")


def test_rate_limited_chat_still_answers(base):
    fake = FakeGemini()
    fake.status = 429
    service = with_gemini(base, fake)
    assert service.reply("ada kentang goreng tidak").fallback_reason == "rate_limited"
    assert service.reply("ada mie kuah apa saja").fallback_reason == "rate_limited" and len(fake.prompts) == 1


def test_personal_data_is_masked_before_gemini(base):
    assert redact("hubungi 0812-3456-7890 atau budi@mail.com") == "hubungi [disamarkan] atau [disamarkan]"
    assert redact("nasi goreng 2 porsi") == "nasi goreng 2 porsi"
    fake = FakeGemini()
    with_gemini(base, fake).reply("ada kentang goreng tidak, balas ke 081234567890")
    assert fake.prompts and all("081234567890" not in p for p in fake.prompts)


def test_unfilled_business_info_is_never_invented(base):
    fake = FakeGemini("Kami buka jam 8 pagi")
    docs = [Document(d.kind, d.title, "" if d.title == "Jam buka" else d.text, d.search_text) for d in load_documents()]
    service = ChatService(base.intent_model, None, KnowledgeBase(docs), gemini(fake), vocabulary=set(base._vocabulary))
    r = service.reply("buka jam berapa")
    assert r.action == "direct_to_cashier" and not fake.prompts


def test_menu_knowledge_has_no_prices_or_transactions():
    menu = json.loads(resolve("knowledge/menu.json").read_text(encoding="utf-8"))
    assert len(menu) > 50 and all(set(m) == {"name", "category", "popular"} for m in menu)


# ------------------------------------------------------------------ embedding Gemini
class FakeEmbedder:
    name = "dummy-embedding"

    def __init__(self, dim=8):
        self.dim, self.fail = dim, False

    def embed(self, texts, timeout=None):
        if self.fail:
            raise httpx.ReadTimeout("x")
        rng = [np.random.default_rng(sum(map(ord, t))).normal(size=self.dim) for t in texts]
        v = np.array(rng, dtype="float32")
        return v / np.linalg.norm(v, axis=1, keepdims=True)


def test_gemini_index_build_use_and_fallback(tmp_path):
    out, emb = tmp_path / "index.npz", FakeEmbedder()
    build_rag_index.main(["--delay", "0"], embedder=emb, out=out)
    kb = KnowledgeBase(gemini=emb, gemini_index=out)
    assert kb.active_embedding == "dummy-embedding"
    query = next(d for d in kb.docs if d.title == "Kentang Goreng").search_text
    hits, used = kb.search(query, "menu")
    assert hits[0].document.title == "Kentang Goreng" and used == "dummy-embedding"
    emb.fail = True
    hits, used = kb.search("kentang goreng", "menu")
    assert hits and used.startswith("lokal")
    changed = kb.docs + [Document("info", "Baru", "x", "dokumen baru")]
    assert fingerprint(changed) != fingerprint(kb.docs)
    assert KnowledgeBase(changed, gemini=emb, gemini_index=out).active_embedding.startswith("lokal")  # indeks usang


def test_gemini_embedder_request_format():
    def handler(request):
        assert request.url.path.endswith("/models/m:batchEmbedContents")
        assert request.headers["x-goog-api-key"] == "kunci-rahasia" and "kunci" not in str(request.url)
        n = len(json.loads(request.content)["requests"])
        return httpx.Response(200, json={"embeddings": [{"values": [3.0, 4.0]}] * n})
    v = GeminiEmbedder("kunci-rahasia", "m", httpx.MockTransport(handler)).embed(["a", "b"])
    assert v.shape == (2, 2) and np.allclose(v[0], [0.6, 0.8])


# ------------------------------------------------------------------ keluhan & Telegram
class FakeTelegram:
    def __init__(self, updates=()):
        self.sent, self.updates, self.fail = [], list(updates), False

    def __call__(self, request):
        if self.fail:
            raise httpx.ConnectError("gagal", request=request)
        body = json.loads(request.content)
        if request.url.path.endswith("getUpdates"):
            return httpx.Response(200, json={"ok": True, "result": self.updates})
        self.sent.append(body)
        return httpx.Response(200, json={"ok": True, "result": {}})


def telegram(fake):
    return TelegramClient(TOKEN, httpx.MockTransport(fake))


def test_complaint_claims_forwarding_only_when_it_succeeded(base):
    fake = FakeTelegram()
    service = with_gemini(base, notifier=OwnerNotifier(telegram(fake), "99", max_per_minute=1))
    ok = service.reply("makanan saya basi dan pelayanannya buruk")
    assert ok.intent == "keluhan" and ok.forwarded and "teruskan" in ok.reply
    assert fake.sent[0]["chat_id"] == "99" and "basi" in fake.sent[0]["text"] and "negatif" in fake.sent[0]["text"]
    limited = service.reply("makanan saya basi dan pelayanannya buruk")
    assert not limited.forwarded and "kasir" in limited.reply and len(fake.sent) == 1
    fake.fail = True
    failed = with_gemini(base, notifier=OwnerNotifier(telegram(fake), "99")).reply("pelayanannya buruk sekali")
    assert not failed.forwarded and "kasir" in failed.reply


def test_bot_replies_to_private_text_only(base):
    def msg(i, text, kind="private"):
        return {"update_id": i, "message": {"chat": {"id": 7, "type": kind}, "text": text}}
    fake = FakeTelegram([msg(1, "/start"), msg(2, "/id"), msg(3, "siapa presiden indonesia"), msg(4, "halo", "group"),
                         msg(5, "x" * 501), {"update_id": 6}])
    assert poll_once(base, telegram(fake), None) == 7
    texts = [s["text"] for s in fake.sent]
    assert len(texts) == 4 and texts[1] == "Chat id: 7" and "hanya bisa membantu seputar Sarkop" in texts[2]


def test_telegram_token_never_leaks(caplog):
    fake = FakeTelegram()
    fake.fail = True
    with caplog.at_level(logging.DEBUG), pytest.raises(TelegramError) as e:
        telegram(fake).send(1, "halo")
    assert "RAHASIA" not in str(e.value) and "RAHASIA" not in caplog.text and e.value.__cause__ is None


# ------------------------------------------------------------------ API
def test_chat_endpoint(api):
    r = api.post("/chat", json={"message": "ada minuman jahe"})
    assert r.status_code == 200
    d = r.json()
    assert set(d) == {"reply", "intent", "confidence", "action", "source", "fallback_reason", "references", "forwarded"}
    assert d["intent"] == "tanya_produk" and "Jahe" in d["reply"] and d["fallback_reason"] == "not_configured"
    for bad in ({}, {"message": ""}, {"message": "   "}, {"message": "x" * 501}, {"message": "a", "lain": 1}):
        r = api.post("/chat", json=bad)
        assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_INPUT"


def test_sentiment_endpoint(api):
    good = api.post("/sentiment", json={"text": "tempatnya nyaman, makanannya enak dan pelayanannya ramah"}).json()
    bad = api.post("/sentiment", json={"text": "kecewa, makanannya tidak enak dan pelayanannya buruk"}).json()
    assert good["label"] == "positif" and bad["label"] == "negatif"
    assert set(good["scores"]) == {"positif", "netral", "negatif"} and abs(sum(good["scores"].values()) - 1) < 0.01


def test_api_key_protects_endpoints_when_set(trained_models, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(trained_models))
    monkeypatch.setenv("SERVICE_API_KEY", "kunci-service")
    from app.main import app
    with TestClient(app) as c:
        for path, body in (("/chat", {"message": "halo"}), ("/sentiment", {"text": "enak"}), ("/predict", {})):
            for headers in ({}, {"X-API-Key": "salah"}):
                r = c.post(path, json=body, headers=headers)
                assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHORIZED"
        assert c.post("/chat", json={"message": "halo"}, headers={"X-API-Key": "kunci-service"}).status_code == 200
        assert c.get("/health").status_code == 200  # health check hosting tidak punya key


def test_missing_text_models_only_disable_chat(api):
    api.app.state.chat = api.app.state.sentiment = None
    assert api.post("/chat", json={"message": "halo"}).status_code == 503
    assert api.post("/sentiment", json={"text": "enak"}).status_code == 503
    assert api.get("/health").json()["status"] == "ok"


# ------------------------------------------------------------------ data & laporan
def test_augmentation_is_reproducible_and_keeps_original():
    df = pd.DataFrame({"text": ["halo"], "intent": ["sapaan"]})
    menu = [{"name": n} for n in "ABCDEFGH"]
    a, b = augment(df, menu), augment(df, menu)
    assert a.equals(b) and a.iloc[0].text == "halo" and len(a) > 20


def test_chat_eval_report(tmp_path):
    r = eval_chat.main([], reports_dir=tmp_path)
    md = (tmp_path / "chat_eval.md").read_text(encoding="utf-8")
    assert r["gemini_model"] is None and "tanpa Gemini" in md and "bukan chat pelanggan asli" in md
