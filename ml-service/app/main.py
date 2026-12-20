"""FastAPI serving untuk estimasi waktu pesanan.

    cd ml-service && uvicorn app.main:app --reload --port 8000
"""
from __future__ import annotations

import logging
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Request, Security
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader
from starlette.exceptions import HTTPException as StarletteHTTPException

from estimator.config import load_config
from estimator.predictor import Predictor, ServiceUnavailable
from estimator.queue_predictor import BatchRules, QueueOrderIn, QueuePredictor
from estimator.text_models import TextClassifier

from .chatbot import TEXT_MODELS_DIR, ChatService, ChatSettings
from .gemini_client import GeminiClient, MessageSettings
from .message_context import build_context
from .schemas import (ChatRequest, ChatResponse, CustomerMessageOut, ErrorResponse, HealthResponse, MenuItemOut,
                      MenuItemsResponse, PredictQueueRequest, PredictQueueResponse, PredictRequest, PredictResponse,
                      QueueEstimateOut, SentimentRequest, SentimentResponse)

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")  # .env milik ml-service saja (bukan .env proyek)
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
log = logging.getLogger("ml-service")


def models_dir() -> Path:
    p = Path(os.environ.get("MODEL_DIR", "models"))
    return p if p.is_absolute() else ROOT / p


def read_settings() -> tuple[MessageSettings, ChatSettings]:
    try:
        cfg = load_config()
        return MessageSettings.from_config(cfg), ChatSettings.from_config(cfg)
    except Exception as e:  # noqa: BLE001 - config bermasalah tidak boleh mematikan estimasi
        log.warning("Config gagal dibaca (%s); memakai nilai bawaan.", type(e).__name__)
        return MessageSettings(), ChatSettings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.predictor = Predictor(models_dir())
    app.state.queue_predictor = QueuePredictor(models_dir())
    message_settings, chat_settings = read_settings()
    app.state.gemini = GeminiClient(settings=message_settings)
    app.state.chat = ChatService.create(app.state.gemini, chat_settings)
    app.state.sentiment = TextClassifier.load(TEXT_MODELS_DIR / "sentiment.joblib")
    app.state.api_key = os.environ.get("SERVICE_API_KEY", "").strip()
    if not app.state.api_key:
        log.warning("SERVICE_API_KEY kosong: endpoint terbuka tanpa autentikasi. Jangan dipakai begini saat online.")
    log.info("Predictor status=%s version=%s", app.state.predictor.status, app.state.predictor.model_version)
    log.info("QueuePredictor status=%s version=%s", app.state.queue_predictor.status,
             app.state.queue_predictor.model_version)
    yield
    app.state.gemini.close()


app = FastAPI(
    title="Sarkop ml-service — Estimasi Waktu Pesanan dan Chatbot",
    version="0.5.0",
    description="Estimasi durasi penyelesaian bill (menit). PERINGATAN: model saat ini dilatih dengan label "
                "SINTETIS sehingga angka belum mewakili waktu nyata dapur.",
    lifespan=lifespan,
)

origins = [o.strip() for o in os.environ.get("CORS_ALLOW_ORIGINS", "").split(",") if o.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"],
                       allow_headers=["*"])


def error(status: int, code: str, message: str, details=None) -> JSONResponse:
    body = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return JSONResponse(status_code=status, content=body)


@app.exception_handler(RequestValidationError)
async def _validation(_: Request, exc: RequestValidationError):
    details = [{"field": ".".join(str(x) for x in e.get("loc", [])[1:]) or "body", "issue": e.get("msg", "")}
               for e in exc.errors()]
    return error(422, "INVALID_INPUT", "Input tidak valid.", details)


@app.exception_handler(StarletteHTTPException)
async def _http(_: Request, exc: StarletteHTTPException):
    codes = {404: ("NOT_FOUND", "Endpoint tidak ditemukan."), 405: ("METHOD_NOT_ALLOWED", "Method tidak diizinkan.")}
    code, msg = codes.get(exc.status_code, ("HTTP_ERROR", "Permintaan tidak dapat diproses."))
    return error(exc.status_code, code, msg)


@app.exception_handler(Exception)
async def _unhandled(_: Request, exc: Exception):
    log.exception("Kesalahan tak terduga")
    return error(500, "INTERNAL_ERROR", "Terjadi kesalahan pada server.")


class Unauthorized(Exception):
    pass


@app.exception_handler(Unauthorized)
async def _unauthorized(_: Request, exc: Unauthorized):
    return error(401, "UNAUTHORIZED", "API key tidak ada atau salah.")


api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False,
                              description="Wajib bila SERVICE_API_KEY diisi di server.")


def require_api_key(request: Request, key: str | None = Security(api_key_header)) -> None:
    expected = request.app.state.api_key
    if expected and not secrets.compare_digest((key or "").encode(), expected.encode()):
        raise Unauthorized


ERR = {401: {"model": ErrorResponse}, 422: {"model": ErrorResponse}, 503: {"model": ErrorResponse}, 500: {"model": ErrorResponse}}


@app.post("/predict", response_model=PredictResponse, responses=ERR, dependencies=[Depends(require_api_key)])
def predict(req: PredictRequest, request: Request):
    pred: Predictor = request.app.state.predictor
    try:
        r = pred.predict(req.store_id, req.ordered_at, [(i.item_name, i.quantity) for i in req.items],
                         req.queue_size)
    except ServiceUnavailable:
        return error(503, "MODEL_UNAVAILABLE", "Model dan fallback belum tersedia. Jalankan pelatihan dulu.")
    msg = None
    if req.include_message:
        context = build_context(pred, req.store_id, req.ordered_at, [i.item_name for i in req.items], req.queue_size)
        m = request.app.state.gemini.generate(context, r.range_min, r.range_max)
        msg = CustomerMessageOut(text=m.text, source=m.source, fallback_reason=m.fallback_reason)
    return PredictResponse(
        estimate_minutes=r.estimate_minutes, range_min=r.range_min, range_max=r.range_max, method=r.method,
        model_version=r.model_version, is_synthetic=r.is_synthetic, warnings=r.warnings, customer_message=msg,
    )


@app.post("/predict-queue", response_model=PredictQueueResponse, responses=ERR,
          dependencies=[Depends(require_api_key)])
def predict_queue(req: PredictQueueRequest, request: Request):
    """DRAFT. Estimasi tiap pesanan aktif dari isi antrean dapur (FIFO) dan waktu masak tiap menu."""
    qp: QueuePredictor = request.app.state.queue_predictor
    orders = [QueueOrderIn(o.order_id, o.ordered_at, [(i.item_name, i.quantity) for i in o.items], o.status,
                           o.started_at) for o in req.orders]
    try:
        b = req.batching
        rules = None if b is None else BatchRules.from_entries(
            [(i.item_name, i.checked, i.max_portions) for i in (b.items or [])],
            b.join_window_minutes, b.max_overtake_orders, b.allow_overtake)
        r = qp.estimate(req.store_id, req.now, orders, req.target_order_id, rules)
    except ServiceUnavailable:
        return error(503, "MODEL_UNAVAILABLE", "Model antrean belum tersedia. Jalankan pelatihan dulu.")
    return PredictQueueResponse(
        method=r.method, model_version=r.model_version, is_synthetic=r.is_synthetic, kitchen_slots=r.kitchen_slots,
        warnings=r.warnings, held_order_ids=r.held_order_ids,
        estimates=[QueueEstimateOut(**e.__dict__) for e in r.estimates])


@app.get("/menu-items", response_model=MenuItemsResponse, responses=ERR, dependencies=[Depends(require_api_key)])
def menu_items(request: Request):
    """DRAFT. Daftar menu dari profil waktu masak (pemetaan menu tim DS), untuk opsi centang penggabungan."""
    qp: QueuePredictor = request.app.state.queue_predictor
    if qp.profile is None:
        return error(503, "MODEL_UNAVAILABLE", "Profil menu belum tersedia. Jalankan pelatihan dulu.")
    data = qp.profile.data
    items = sorted((MenuItemOut(item_name=v["name"], category=v["macro"], base_minutes=v["base_minutes"],
                                per_extra_qty_minutes=v["per_extra_qty_minutes"], source=v["source"])
                    for v in data["items"].values()), key=lambda m: (m.category, m.item_name.lower()))
    return MenuItemsResponse(is_synthetic=bool(data.get("is_synthetic", True)), note=str(data.get("note", "")),
                             items=items)


@app.post("/chat", response_model=ChatResponse, responses=ERR, dependencies=[Depends(require_api_key)])
def chat(req: ChatRequest, request: Request):
    service: ChatService | None = request.app.state.chat
    if service is None:
        return error(503, "MODEL_UNAVAILABLE", "Chatbot belum tersedia.")
    r = service.reply(req.message)
    return ChatResponse(reply=r.reply, intent=r.intent, confidence=r.confidence, action=r.action, source=r.source,
                        fallback_reason=r.fallback_reason, references=list(r.references), forwarded=r.forwarded)


@app.post("/sentiment", response_model=SentimentResponse, responses=ERR, dependencies=[Depends(require_api_key)])
def sentiment(req: SentimentRequest, request: Request):
    model: TextClassifier | None = request.app.state.sentiment
    if model is None:
        return error(503, "MODEL_UNAVAILABLE", "Model sentimen belum tersedia.")
    r = model.classify(req.text)
    return SentimentResponse(label=r.label, confidence=r.confidence, scores=r.scores)


@app.get("/health", response_model=HealthResponse)
def health(request: Request):
    p: Predictor = request.app.state.predictor
    return HealthResponse(status=p.status, model_loaded=p.model is not None,
                          fallback_available=p.baseline is not None, model_version=p.model_version,
                          is_synthetic=p.is_synthetic)


@app.get("/model-info", responses={503: {"model": ErrorResponse}})
def model_info(request: Request):
    p: Predictor = request.app.state.predictor
    md = p.metadata
    if not md:
        return error(503, "MODEL_UNAVAILABLE", "Metadata model tidak ditemukan.")
    keys = ["model_version", "trained_at", "is_synthetic", "synthetic_warning", "label_source", "selected_model",
            "feature_columns", "validation_results", "test_metrics", "baseline_test_metrics", "interval",
            "busy_hours_local", "store_offsets_hours", "split", "item_match_rate_pct"]
    out = {k: md.get(k) for k in keys}
    out["status"] = p.status
    return out
