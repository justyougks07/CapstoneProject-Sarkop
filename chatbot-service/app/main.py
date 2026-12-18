"""FastAPI serving chatbot owner Sarkop dan model sentimen ulasan.

    cd chatbot-service && uvicorn app.main:app --reload --port 8002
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
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.security import APIKeyHeader
from starlette.exceptions import HTTPException as StarletteHTTPException

from chatbot_ml.config import load_config
from chatbot_ml.text_models import TextClassifier

from .gemini_client import GeminiClient, MessageSettings
from .owner_chat import TEXT_MODELS_DIR, OwnerChatService, OwnerChatSettings, Previous
from .owner_data import DashboardError
from .schemas import (ErrorResponse, HealthResponse, OwnerChatRequest, OwnerChatResponse, OwnerFilters, OwnerInfo,
                      SentimentRequest, SentimentResponse)

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")  # .env milik chatbot-service saja (bukan .env proyek)
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
log = logging.getLogger("chatbot-service")
OWNER_PAGE = Path(__file__).with_name("owner_page.html")
MIN_OWNER_KEY = 16


def read_settings() -> tuple[dict, MessageSettings, OwnerChatSettings]:
    try:
        cfg = load_config()
        return cfg, MessageSettings.from_config(cfg), OwnerChatSettings.from_config(cfg)
    except Exception as e:  # noqa: BLE001 - config bermasalah tidak boleh mematikan service
        log.warning("Config gagal dibaca (%s); memakai nilai bawaan.", type(e).__name__)
        return {}, MessageSettings(), OwnerChatSettings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    _, message_settings, chat_settings = read_settings()
    app.state.gemini = GeminiClient(settings=message_settings)
    app.state.owner_chat = OwnerChatService.create(app.state.gemini, chat_settings)
    app.state.sentiment = TextClassifier.load(TEXT_MODELS_DIR / "sentiment.joblib")
    app.state.api_key = os.environ.get("SERVICE_API_KEY", "").strip()
    if not app.state.api_key:
        log.warning("SERVICE_API_KEY kosong: /sentiment terbuka tanpa autentikasi. Jangan dipakai begini saat online.")
    app.state.owner_key = os.environ.get("OWNER_API_KEY", "").strip()
    if len(app.state.owner_key) < MIN_OWNER_KEY:
        log.warning("OWNER_API_KEY kosong atau kurang dari %d karakter: chatbot owner dimatikan.", MIN_OWNER_KEY)
        app.state.owner_key = ""
    log.info("Chatbot owner %s, model sentimen %s", "siap" if app.state.owner_chat and app.state.owner_key else "mati",
             "ada" if app.state.sentiment else "tidak ada")
    yield
    app.state.gemini.close()


app = FastAPI(
    title="Sarkop chatbot-service: chatbot owner dan sentimen ulasan",
    version="0.3.1",
    description="Chatbot untuk owner Sarkop. Angka penjualan dihitung dengan rumus dashboard tim Data Science; "
                "Gemini hanya merangkai kalimat.",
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


owner_key_header = APIKeyHeader(name="X-Owner-Key", auto_error=False, description="Kode akses owner (OWNER_API_KEY).")


class OwnerChatDisabled(Exception):
    pass


@app.exception_handler(OwnerChatDisabled)
async def _owner_disabled(_: Request, exc: OwnerChatDisabled):
    return error(503, "OWNER_CHAT_DISABLED", "Chatbot owner belum diaktifkan di server.")


def require_owner_key(request: Request, key: str | None = Security(owner_key_header)) -> None:
    """Selalu wajib, karena jawabannya memuat omzet. Tanpa OWNER_API_KEY di server, chatbot mati."""
    expected = request.app.state.owner_key
    if not expected:
        raise OwnerChatDisabled
    if not secrets.compare_digest((key or "").encode(), expected.encode()):
        raise Unauthorized


def require_api_key(request: Request, key: str | None = Security(api_key_header)) -> None:
    expected = request.app.state.api_key
    if expected and not secrets.compare_digest((key or "").encode(), expected.encode()):
        raise Unauthorized


ERR = {401: {"model": ErrorResponse}, 422: {"model": ErrorResponse}, 503: {"model": ErrorResponse}, 500: {"model": ErrorResponse}}


@app.post("/owner/chat", response_model=OwnerChatResponse, responses=ERR, dependencies=[Depends(require_owner_key)],
          summary="Chatbot owner: pertanyaan bisnis dijawab dari data dashboard")
def owner_chat(req: OwnerChatRequest, request: Request):
    service: OwnerChatService | None = request.app.state.owner_chat
    if service is None:
        return error(503, "MODEL_UNAVAILABLE", "Chatbot owner belum tersedia.")
    r = service.reply(req.message, Previous(**req.previous.model_dump()) if req.previous else None,
                      store=req.store, period=req.period)
    p = r.period
    return OwnerChatResponse(
        reply=r.reply, intent=r.intent, confidence=r.confidence, action=r.action, source=r.source,
        fallback_reason=r.fallback_reason, facts=list(r.facts), references=list(r.references),
        filters=OwnerFilters(intent=r.intent, store=r.store, start=p and p.start, end=p and p.end,
                             unit=p.unit if p else "range"),
        visual=r.visual, data_until=r.data_until)


@app.get("/owner/info", response_model=OwnerInfo, responses=ERR, dependencies=[Depends(require_owner_key)],
         summary="Daftar cabang, rentang tanggal data, dan pilihan periode untuk tombol di halaman owner")
def owner_info(request: Request):
    service: OwnerChatService | None = request.app.state.owner_chat
    if service is None:
        return error(503, "MODEL_UNAVAILABLE", "Chatbot owner belum tersedia.")
    try:
        meta = service.dashboard.get("/meta")
    except DashboardError:
        return error(503, "DATA_UNAVAILABLE", "Data penjualan belum bisa dibaca.")
    return OwnerInfo(stores=meta["stores"], data_from=meta["data_from"], data_until=meta["data_to"],
                     periods={k: v.capitalize() for k, v in OwnerChatService.PERIOD_CHOICES.items()})


@app.get("/owner", response_class=HTMLResponse, include_in_schema=False)
def owner_page():
    """Halaman chat. Tidak memuat data apa pun sampai kode akses owner dimasukkan."""
    return HTMLResponse(OWNER_PAGE.read_text(encoding="utf-8"), headers={
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                                   "connect-src 'self'; base-uri 'none'; form-action 'none'"})


@app.post("/sentiment", response_model=SentimentResponse, responses=ERR, dependencies=[Depends(require_api_key)])
def sentiment(req: SentimentRequest, request: Request):
    model: TextClassifier | None = request.app.state.sentiment
    if model is None:
        return error(503, "MODEL_UNAVAILABLE", "Model sentimen belum tersedia.")
    r = model.classify(req.text)
    return SentimentResponse(label=r.label, confidence=r.confidence, scores=r.scores)


@app.get("/health", response_model=HealthResponse)
def health(request: Request):
    ready = bool(request.app.state.owner_chat and request.app.state.owner_key)
    return HealthResponse(status="ok" if ready else "degraded", owner_chat_ready=ready,
                          sentiment_loaded=request.app.state.sentiment is not None,
                          gemini_configured=request.app.state.gemini.configured)
