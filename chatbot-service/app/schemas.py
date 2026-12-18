from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class OwnerFilters(BaseModel):
    """Filter yang dipakai jawaban. Kirim balik sebagai `previous` supaya owner bisa bertanya lanjutan."""
    model_config = ConfigDict(extra="forbid")
    intent: str | None = Field(None, max_length=40)
    store: str | None = Field(None, max_length=100)
    start: date | None = None
    end: date | None = None
    unit: Literal["day", "week", "month", "range"] = "range"


PeriodChoice = Literal["hari_ini", "kemarin", "minggu_ini", "7_hari", "bulan_ini", "bulan_lalu", "30_hari"]


class OwnerChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    message: str = Field(..., min_length=1, max_length=500, examples=["omzet minggu ini naik atau turun?"])
    previous: OwnerFilters | None = Field(None, examples=[None])
    store: str | None = Field(None, max_length=60, description="Pilihan tombol cabang: nama cabang atau \"semua\". "
                              "Cabang yang disebut di pesan tetap didahulukan.", examples=[None])
    period: PeriodChoice | None = Field(None, description="Pilihan tombol periode. Periode yang disebut di pesan tetap "
                                        "didahulukan.", examples=[None])


class VisualCard(BaseModel):
    label: str
    value: str


class VisualChart(BaseModel):
    title: str
    unit: str
    labels: list[str]
    values: list[float]
    highlight: int | None = Field(None, description="Indeks batang yang ditonjolkan (nilai tertinggi)")


class VisualRankRow(BaseModel):
    label: str
    value: float
    display: str


class VisualRanking(BaseModel):
    title: str
    rows: list[VisualRankRow]


class OwnerVisual(BaseModel):
    """Angka yang sama dengan facts, dalam bentuk siap digambar."""
    cards: list[VisualCard] = []
    chart: VisualChart | None = None
    ranking: VisualRanking | None = None


class OwnerInfo(BaseModel):
    stores: list[str]
    data_from: str | None
    data_until: str | None
    periods: dict[str, str] = Field(description="Kode periode untuk field period, dan labelnya")


class OwnerChatResponse(BaseModel):
    reply: str
    intent: str
    confidence: float
    action: Literal["answer", "clarify", "refuse", "unavailable"]
    source: Literal["gemini", "template"]
    fallback_reason: str | None = None
    facts: list[str] = []
    references: list[str] = []
    filters: OwnerFilters
    visual: OwnerVisual | None = None
    data_until: str | None = Field(None, description="Tanggal terakhir yang ada datanya (YYYY-MM-DD)")


class SentimentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(..., min_length=1, max_length=2000, examples=["Tempatnya nyaman, pelayanannya ramah."])


class SentimentResponse(BaseModel):
    label: str
    confidence: float
    scores: dict[str, float]


class HealthResponse(BaseModel):
    status: str = Field(description="ok bila chatbot owner aktif, degraded bila belum")
    owner_chat_ready: bool
    sentiment_loaded: bool
    gemini_configured: bool


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[dict] | None = None


class ErrorResponse(BaseModel):
    error: ErrorBody
