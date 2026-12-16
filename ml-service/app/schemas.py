from __future__ import annotations

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class OrderItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item_name: str = Field(..., min_length=1, max_length=200, examples=["Nasi Beef Shortplate"])
    quantity: float = Field(..., gt=0, le=100, examples=[2])


class PredictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    store_id: str = Field(..., min_length=1, max_length=64, examples=["f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e"])
    ordered_at: AwareDatetime = Field(..., examples=["2026-12-14T12:30:00Z"],
                                      description="Waktu pesanan masuk (ISO 8601, wajib ada zona waktu)")
    items: list[OrderItem] = Field(..., min_length=1, max_length=100)
    queue_size: int | None = Field(None, ge=0, le=500,
                                   description="Jumlah bill lain di toko yang sama dalam 15 menit sebelum ordered_at")
    include_message: bool = False


class CustomerMessageOut(BaseModel):
    text: str
    source: str
    fallback_reason: str | None = None


class PredictResponse(BaseModel):
    estimate_minutes: int
    range_min: int
    range_max: int
    method: str
    model_version: str
    is_synthetic: bool
    warnings: list[str] = []
    customer_message: CustomerMessageOut | None = None


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    message: str = Field(..., min_length=1, max_length=500, examples=["ada minuman hangat apa saja?"])


class ChatResponse(BaseModel):
    reply: str
    intent: str
    confidence: float
    action: str
    source: str
    fallback_reason: str | None = None
    references: list[str] = []
    forwarded: bool = False


class SentimentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(..., min_length=1, max_length=2000, examples=["Tempatnya nyaman, pelayanannya ramah."])


class SentimentResponse(BaseModel):
    label: str
    confidence: float
    scores: dict[str, float]


class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    fallback_available: bool
    model_version: str
    is_synthetic: bool


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[dict] | None = None


class ErrorResponse(BaseModel):
    error: ErrorBody
