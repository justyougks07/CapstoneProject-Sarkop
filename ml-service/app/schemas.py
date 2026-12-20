from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal

from pydantic import AliasChoices, AwareDatetime, BaseModel, ConfigDict, Field, model_validator

CLOCK_SKEW = timedelta(minutes=1)  # toleransi jam POS sedikit di depan `now`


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


class QueueOrder(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    order_id: str = Field(..., min_length=1, max_length=64, validation_alias=AliasChoices("order_id", "transaction_code"),
                          examples=["TRX-0106"], description="ID pesanan; boleh dikirim sebagai transaction_code")
    ordered_at: AwareDatetime = Field(..., examples=["2026-12-14T11:30:00Z"])
    items: list[OrderItem] = Field(..., min_length=1, max_length=100)
    status: Literal["waiting", "cooking", "hold"] | None = Field(
        None, description="hold: pesanan ditahan, tidak ikut antrean dapur. Kosong: diperkirakan dari simulasi antrean")
    started_at: AwareDatetime | None = Field(None, description="Hanya untuk status cooking")

    @model_validator(mode="after")
    def _started(self):
        if self.started_at is not None and self.status != "cooking":
            raise ValueError("started_at hanya boleh diisi bila status = cooking")
        if self.started_at is not None and self.started_at < self.ordered_at:
            raise ValueError("started_at tidak boleh sebelum ordered_at")
        return self


class BatchItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item_name: str | None = Field(None, max_length=200, examples=["Nasi Goreng Beef Shortplate"],
                                  description="Nama menu dari GET /menu-items. null = baris ini dilewati")
    checked: bool | None = Field(True, examples=[True],
                                 description="Centang boleh digabung. Tidak dikirim = dicentang; false/null = dilewati")
    max_portions: int | None = Field(None, ge=1, le=100, examples=[3],
                                     description="Porsi maksimal sekali masak; null = tanpa batas")


class BatchingRules(BaseModel):
    """Semua kolom opsional. Nilai null dilewati (tidak membatasi), tidak diganti nilai tebakan."""
    model_config = ConfigDict(extra="forbid")
    items: list[BatchItem] | None = Field(
        None, max_length=500,
        description="Opsi centang menu (dari GET /menu-items). Hanya menu dicentang yang boleh digabung. "
                    "null/kosong/tidak ada yang dicentang = penggabungan tidak dipakai. Menu ganda tidak error.")
    allow_overtake: bool | None = Field(
        None, examples=[True],
        description="Izin penyalipan. false = hanya boleh bergabung tanpa menyalip pesanan lain; null = dilewati")
    max_overtake_orders: int | None = Field(None, ge=0, le=200, examples=[1],
                                            description="Batas antrean: berapa pesanan menunggu yang boleh disalip "
                                                        "saat bergabung; null = tanpa batas")
    join_window_minutes: float | None = Field(
        None, ge=0, le=30, examples=[2],
        description="Pesanan masih boleh ikut wajan yang sudah mulai dimasak sampai X menit setelah mulai. "
                    "null = dilewati: hanya bergabung dengan pesanan yang belum mulai dimasak")


class PredictQueueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    store_id: str = Field(..., min_length=1, max_length=64, examples=["f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e"])
    now: AwareDatetime = Field(..., examples=["2026-12-14T11:30:00Z"], description="Waktu sekarang, dengan zona waktu")
    orders: list[QueueOrder] = Field(..., min_length=1, max_length=200,
                                     description="Semua pesanan aktif (belum selesai) di store ini")
    target_order_id: str | None = Field(None, min_length=1, max_length=64,
                                        description="Bila diisi, hanya estimasi pesanan ini yang dikembalikan")
    batching: BatchingRules | None = Field(
        None, description="Aturan penggabungan menu sama. null/tidak dikirim = tanpa penggabungan (perilaku 0.3.0)")

    @model_validator(mode="after")
    def _consistent(self):
        ids = [o.order_id for o in self.orders]
        if len(set(ids)) != len(ids):
            raise ValueError("order_id harus unik")
        if self.target_order_id is not None and self.target_order_id not in ids:
            raise ValueError("target_order_id tidak ada di orders")
        for o in self.orders:
            if o.ordered_at > self.now + CLOCK_SKEW:
                raise ValueError(f"ordered_at pesanan {o.order_id} lebih lambat dari now")
            if o.started_at is not None and o.started_at > self.now + CLOCK_SKEW:
                raise ValueError(f"started_at pesanan {o.order_id} lebih lambat dari now")
        return self


class QueueEstimateOut(BaseModel):
    order_id: str
    position_in_queue: int
    queue_status: str
    estimate_minutes: int
    range_min: int
    range_max: int
    estimated_ready_at: datetime
    batched_with: list[str] = Field([], description="order_id lain yang dimasak sekaligus dengan pesanan ini")
    status_source: str = Field("input", description="input: status dari FS. antrean: status tidak dikirim, "
                                                    "ditentukan dari urutan FIFO dan slot dapur")


class PredictQueueResponse(BaseModel):
    method: str
    model_version: str
    is_synthetic: bool
    kitchen_slots: int
    warnings: list[str] = []
    held_order_ids: list[str] = Field([], description="Pesanan berstatus hold: tidak dihitung di antrean")
    estimates: list[QueueEstimateOut]


class MenuItemOut(BaseModel):
    item_name: str
    category: str
    base_minutes: float
    per_extra_qty_minutes: float
    source: str


class MenuItemsResponse(BaseModel):
    is_synthetic: bool
    note: str
    items: list[MenuItemOut]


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
