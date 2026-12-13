from datetime import date
from typing import Literal, Optional

from pydantic import Field, model_validator

from .schemas import Input

Condition = Literal["GOOD", "SHORT", "DAMAGED"]


class GoodsDetails(Input):
    received_on: date
    supplier: str = Field(min_length=2, max_length=100)
    transporter: str = Field(default="", max_length=100)
    lr_number: str = Field(default="", max_length=40)
    parcels: Optional[int] = Field(default=None, ge=1, le=10_000)
    supplier_bill_no: str = Field(default="", max_length=40)
    # Reference only: a delivery is never a payment, a purchase entry or a supplier due.
    bill_amount_paise: Optional[int] = Field(default=None, gt=0, le=10_000_000_000)
    condition: Condition = "GOOD"
    note: str = Field(default="", max_length=500)
    photo_ids: list[str] = Field(default_factory=list, max_length=4)

    @model_validator(mode="after")
    def checks(self):
        if self.condition != "GOOD" and len(self.note) < 2:
            raise ValueError("Describe what is short or damaged.")
        if len(set(self.photo_ids)) != len(self.photo_ids):
            raise ValueError("Each photo can be attached only once.")
        return self


class GoodsCreate(GoodsDetails):
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class GoodsUpdate(GoodsDetails):
    revision: int = Field(ge=1)


class GoodsDelete(Input):
    revision: int = Field(ge=1)
    reason: str = Field(min_length=2, max_length=300)


class PhotoUpload(Input):
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    # Base64 of at most ~6 MB; the app downsizes before upload, so real photos are far smaller.
    data: str = Field(min_length=100, max_length=8_200_000)
