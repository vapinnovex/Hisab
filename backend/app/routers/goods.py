"""Goods received register: deliveries, transport LR numbers and bill photos.

A delivery record is evidence that goods arrived. It never changes stock, the cashbook or supplier dues.
"""

import base64
import binascii
import io
import re
from datetime import date, timedelta
from typing import Literal, Optional

from bson import Binary
from fastapi import APIRouter, Depends, HTTPException, Query
from PIL import Image, ImageOps, UnidentifiedImageError
from pymongo.errors import DuplicateKeyError

from ..db import get_db, new_id, now
from ..goods_schemas import GoodsCreate, GoodsDelete, GoodsDetails, GoodsUpdate, PhotoUpload
from ..security import current_identity, shop_access
from ..shop_policy import permissions_for, settings_for
from .hishob import actor, business_today

router = APIRouter(prefix="/shops/{shop_id}/goods", tags=["Goods received"])

PAGE_SIZE = 30
MAX_UPLOAD_BYTES = 6_000_000
MAX_SOURCE_PIXELS = 40_000_000
FULL_EDGE = 1600
THUMB_EDGE = 360
UNATTACHED_PHOTO_LIFETIME = timedelta(hours=24)
FIELDS = (
    "received_on",
    "supplier",
    "transporter",
    "lr_number",
    "parcels",
    "supplier_bill_no",
    "bill_amount_paise",
    "condition",
    "note",
)


def access(db, shop_id, identity, permission="record_goods"):
    member, shop = shop_access(shop_id, db, identity, {"OWNER", "MANAGER", "ADMIN"})
    if not settings_for(shop)["goods_received_enabled"]:
        raise HTTPException(403, "Goods received is turned off for this shop.")
    if not permissions_for(member, shop)[permission]:
        raise HTTPException(403, "Your shop owner has not enabled this permission for your role.")
    return member, shop


def lr_key(value):
    """LR numbers are compared without spaces, dashes or case: "vrl 12-345" matches "VRL12345"."""
    return re.sub(r"[^0-9A-Z]", "", value.upper())


def name_key(value):
    return " ".join(value.lower().split())


def can_edit(member, identity, doc):
    return member["role"] == "OWNER" or doc["created_by"]["user_id"] == identity.user["_id"]


def view(doc, member, identity, history=False):
    result = {
        "id": doc["_id"],
        **{field: doc.get(field) for field in FIELDS},
        "photo_ids": doc.get("photo_ids", []),
        "revision": doc["revision"],
        "created_at": doc["created_at"],
        "created_by": doc["created_by"],
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
        "can_edit": can_edit(member, identity, doc),
        "can_delete": member["role"] == "OWNER",
    }
    if history:
        result["history"] = doc.get("history", [])
    return result


def details(body: GoodsDetails, shop):
    if body.received_on > business_today(shop):
        raise HTTPException(422, "Date received cannot be in the future.")
    values = body.model_dump(mode="json", include=set(FIELDS))
    return {
        **values,
        "supplier_key": name_key(body.supplier),
        "transporter_key": name_key(body.transporter),
        "lr_key": lr_key(body.lr_number),
    }


def check_photos(db, shop_id, photo_ids, receipt_id=None):
    if not photo_ids:
        return
    usable = db.goods_photos.count_documents(
        {"_id": {"$in": photo_ids}, "shop_id": shop_id, "receipt_id": {"$in": [None, receipt_id]}}
    )
    if usable != len(photo_ids):
        raise HTTPException(409, "A photo is missing or already attached to another delivery. Add it again.")


def attach_photos(db, shop_id, receipt_id, keep, previous=()):
    if keep:
        db.goods_photos.update_many(
            {"_id": {"$in": list(keep)}, "shop_id": shop_id},
            {"$set": {"receipt_id": receipt_id}, "$unset": {"expires_at": ""}},
        )
    removed = [photo for photo in previous if photo not in keep]
    if removed:
        # Removed photos are released and expire like any unattached upload.
        db.goods_photos.update_many(
            {"_id": {"$in": removed}, "shop_id": shop_id, "receipt_id": receipt_id},
            {"$set": {"receipt_id": None, "expires_at": now() + UNATTACHED_PHOTO_LIFETIME}},
        )


def get_receipt(db, shop_id, receipt_id):
    doc = db.goods_receipts.find_one({"_id": receipt_id, "shop_id": shop_id, "deleted": False})
    if not doc:
        raise HTTPException(404, "Delivery not found")
    return doc


def search_query(shop_id, q, start, end):
    query = {"shop_id": shop_id, "deleted": False}
    if start or end:
        query["received_on"] = {
            **({"$gte": start.isoformat()} if start else {}),
            **({"$lte": end.isoformat()} if end else {}),
        }
    text = q.strip()
    if text:
        pattern = {"$regex": re.escape(text), "$options": "i"}
        options = [
            {field: pattern} for field in ("supplier", "transporter", "lr_number", "supplier_bill_no", "note")
        ]
        if lr_key(text):
            options.append({"lr_key": {"$regex": re.escape(lr_key(text))}})
        query["$or"] = options
    return query


@router.get("")
def list_goods(
    shop_id: str,
    q: str = Query(default="", max_length=100),
    start: Optional[date] = None,
    end: Optional[date] = None,
    condition: Literal["ALL", "ISSUE"] = "ALL",
    page: int = Query(default=1, ge=1, le=1000),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    member, _ = access(db, shop_id, identity)
    base = search_query(shop_id, q, start, end)
    query = {**base, **({"condition": {"$ne": "GOOD"}} if condition == "ISSUE" else {})}
    totals = next(
        db.goods_receipts.aggregate(
            [
                {"$match": base},
                {
                    "$group": {
                        "_id": None,
                        "deliveries": {"$sum": 1},
                        "issues": {"$sum": {"$cond": [{"$ne": ["$condition", "GOOD"]}, 1, 0]}},
                        "parcels": {"$sum": {"$ifNull": ["$parcels", 0]}},
                        "bill_amount_paise": {"$sum": {"$ifNull": ["$bill_amount_paise", 0]}},
                    }
                },
            ]
        ),
        {"deliveries": 0, "issues": 0, "parcels": 0, "bill_amount_paise": 0},
    )
    rows = list(
        db.goods_receipts.find(query)
        .sort([("received_on", -1), ("created_at", -1)])
        .skip((page - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE + 1)
    )
    return {
        "receipts": [view(row, member, identity) for row in rows[:PAGE_SIZE]],
        "has_more": len(rows) > PAGE_SIZE,
        "counts": {"ALL": totals["deliveries"], "ISSUE": totals["issues"]},
        "summary": {
            "deliveries": totals["deliveries"],
            "parcels": totals["parcels"],
            "bill_amount_paise": totals["bill_amount_paise"],
        },
    }


@router.get("/overview")
def overview(shop_id: str, identity=Depends(current_identity), db=Depends(get_db)):
    _, shop = access(db, shop_id, identity)
    today = business_today(shop)
    week = (today - timedelta(days=6)).isoformat()
    todays = list(
        db.goods_receipts.find(
            {"shop_id": shop_id, "deleted": False, "received_on": today.isoformat()}, {"parcels": 1}
        )
    )
    return {
        "today": today.isoformat(),
        "today_count": len(todays),
        "today_parcels": sum(row.get("parcels") or 0 for row in todays),
        "issues_7d": db.goods_receipts.count_documents(
            {
                "shop_id": shop_id,
                "deleted": False,
                "received_on": {"$gte": week},
                "condition": {"$ne": "GOOD"},
            }
        ),
    }


@router.get("/suggestions")
def suggestions(shop_id: str, identity=Depends(current_identity), db=Depends(get_db)):
    access(db, shop_id, identity)
    recent = db.goods_receipts.find(
        {"shop_id": shop_id, "deleted": False}, {"supplier": 1, "transporter": 1}
    ).sort("created_at", -1)
    suppliers, transporters, seen = [], [], set()
    for row in recent.limit(500):
        for value, bucket, kind in (
            (row["supplier"], suppliers, "s"),
            (row.get("transporter", ""), transporters, "t"),
        ):
            key = (kind, name_key(value))
            if value and key not in seen and len(bucket) < 50:
                seen.add(key)
                bucket.append(value)
    return {"suppliers": suppliers, "transporters": transporters}


@router.get("/lr-check")
def lr_check(
    shop_id: str,
    lr: str = Query(max_length=40),
    exclude: str = Query(default="", max_length=100),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    access(db, shop_id, identity)
    key = lr_key(lr)
    if not key:
        return {"matches": []}
    rows = db.goods_receipts.find(
        {"shop_id": shop_id, "deleted": False, "lr_key": key, "_id": {"$ne": exclude}},
        {"received_on": 1, "supplier": 1, "transporter": 1, "lr_number": 1},
    ).sort("received_on", -1)
    return {
        "matches": [
            {
                "id": row["_id"],
                "received_on": row["received_on"],
                "supplier": row["supplier"],
                "transporter": row.get("transporter", ""),
                "lr_number": row["lr_number"],
            }
            for row in rows.limit(5)
        ]
    }


@router.post("", status_code=201)
def create_goods(shop_id: str, body: GoodsCreate, identity=Depends(current_identity), db=Depends(get_db)):
    member, shop = access(db, shop_id, identity)
    existing = db.goods_receipts.find_one({"shop_id": shop_id, "request_id": body.request_id})
    if existing:
        if existing["created_by"]["user_id"] != identity.user["_id"]:
            raise HTTPException(409, "Request ID already used for another action")
        return view(existing, member, identity)
    values = details(body, shop)
    check_photos(db, shop_id, body.photo_ids)
    timestamp = now()
    doc = {
        "_id": new_id(),
        "shop_id": shop_id,
        "request_id": body.request_id,
        **values,
        "photo_ids": body.photo_ids,
        "revision": 1,
        "deleted": False,
        "created_at": timestamp,
        "created_by": actor(identity, member),
        "history": [],
    }
    try:
        db.goods_receipts.insert_one(doc)
    except DuplicateKeyError:
        # A concurrent retry of the same request already saved it.
        doc = db.goods_receipts.find_one({"shop_id": shop_id, "request_id": body.request_id})
        return view(doc, member, identity)
    attach_photos(db, shop_id, doc["_id"], body.photo_ids)
    return view(doc, member, identity)


@router.get("/{receipt_id}")
def goods_detail(shop_id: str, receipt_id: str, identity=Depends(current_identity), db=Depends(get_db)):
    member, _ = access(db, shop_id, identity)
    return view(get_receipt(db, shop_id, receipt_id), member, identity, history=True)


@router.put("/{receipt_id}")
def update_goods(
    shop_id: str, receipt_id: str, body: GoodsUpdate, identity=Depends(current_identity), db=Depends(get_db)
):
    member, shop = access(db, shop_id, identity)
    doc = get_receipt(db, shop_id, receipt_id)
    if not can_edit(member, identity, doc):
        raise HTTPException(403, "Only the owner or the person who recorded this delivery can edit it.")
    values = details(body, shop)
    check_photos(db, shop_id, body.photo_ids, receipt_id)
    changes = {
        field: {"from": doc.get(field), "to": values[field]}
        for field in FIELDS
        if doc.get(field) != values[field]
    }
    if doc.get("photo_ids", []) != body.photo_ids:
        changes["photos"] = {"from": len(doc.get("photo_ids", [])), "to": len(body.photo_ids)}
    if not changes:
        return view(doc, member, identity, history=True)
    timestamp = now()
    editor = actor(identity, member)
    result = db.goods_receipts.find_one_and_update(
        {"_id": receipt_id, "shop_id": shop_id, "deleted": False, "revision": body.revision},
        {
            "$set": {**values, "photo_ids": body.photo_ids, "updated_at": timestamp, "updated_by": editor},
            "$inc": {"revision": 1},
            "$push": {"history": {"at": timestamp, "by": editor, "changes": changes}},
        },
        return_document=True,
    )
    if not result:
        raise HTTPException(409, "This delivery was changed by someone else. Refresh and try again.")
    attach_photos(db, shop_id, receipt_id, body.photo_ids, doc.get("photo_ids", []))
    return view(result, member, identity, history=True)


@router.post("/{receipt_id}/delete")
def delete_goods(
    shop_id: str, receipt_id: str, body: GoodsDelete, identity=Depends(current_identity), db=Depends(get_db)
):
    member, _ = access(db, shop_id, identity, "delete_goods")
    get_receipt(db, shop_id, receipt_id)
    # Soft delete keeps the record and its photos for audit; it only leaves the register.
    result = db.goods_receipts.update_one(
        {"_id": receipt_id, "shop_id": shop_id, "deleted": False, "revision": body.revision},
        {
            "$set": {
                "deleted": True,
                "deleted_at": now(),
                "deleted_by": actor(identity, member),
                "deleted_reason": body.reason,
            },
            "$inc": {"revision": 1},
        },
    )
    if not result.modified_count:
        raise HTTPException(409, "This delivery was changed by someone else. Refresh and try again.")
    return {"deleted": True}


def encode(image, quality):
    buffer = io.BytesIO()
    # A fresh JPEG carries no EXIF, so phone location and device details are dropped.
    image.save(buffer, "JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def process_photo(raw):
    unreadable = HTTPException(422, "This photo could not be read. Take it again or choose another image.")
    try:
        # Check format and size before decoding pixels, so oversized or disguised files are refused cheaply.
        with Image.open(io.BytesIO(raw)) as probe:
            if probe.format not in {"JPEG", "PNG", "WEBP"}:
                raise unreadable
            if probe.width * probe.height > MAX_SOURCE_PIXELS or min(probe.width, probe.height) < 120:
                raise unreadable
        with Image.open(io.BytesIO(raw)) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError):
        raise unreadable
    image.thumbnail((FULL_EDGE, FULL_EDGE))
    thumb = image.copy()
    thumb.thumbnail((THUMB_EDGE, THUMB_EDGE))
    return encode(image, 80), encode(thumb, 72), image.width, image.height


@router.post("/photos", status_code=201)
def upload_photo(shop_id: str, body: PhotoUpload, identity=Depends(current_identity), db=Depends(get_db)):
    access(db, shop_id, identity)
    existing = db.goods_photos.find_one(
        {"shop_id": shop_id, "request_id": body.request_id}, {"width": 1, "height": 1, "created_by": 1}
    )
    if existing:
        if existing["created_by"] != identity.user["_id"]:
            raise HTTPException(409, "Request ID already used for another action")
        return {"id": existing["_id"], "width": existing["width"], "height": existing["height"]}
    try:
        raw = base64.b64decode(body.data, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(422, "This photo could not be read. Take it again or choose another image.")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "This photo is too large. Take it again or choose a smaller image.")
    full, thumb, width, height = process_photo(raw)
    photo = {
        "_id": new_id(),
        "shop_id": shop_id,
        "request_id": body.request_id,
        "receipt_id": None,
        "full": Binary(full),
        "thumb": Binary(thumb),
        "width": width,
        "height": height,
        "created_at": now(),
        "created_by": identity.user["_id"],
        # Uploads that are never saved with a delivery are removed automatically.
        "expires_at": now() + UNATTACHED_PHOTO_LIFETIME,
    }
    try:
        db.goods_photos.insert_one(photo)
    except DuplicateKeyError:
        photo = db.goods_photos.find_one({"shop_id": shop_id, "request_id": body.request_id})
    return {"id": photo["_id"], "width": photo["width"], "height": photo["height"]}


@router.get("/photos/{photo_id}")
def get_photo(
    shop_id: str,
    photo_id: str,
    size: Literal["thumb", "full"] = "thumb",
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    access(db, shop_id, identity)
    photo = db.goods_photos.find_one(
        {"_id": photo_id, "shop_id": shop_id}, {size: 1, "width": 1, "height": 1}
    )
    if not photo:
        raise HTTPException(404, "Photo not found")
    return {
        "id": photo_id,
        "content_type": "image/jpeg",
        "width": photo["width"],
        "height": photo["height"],
        "data": base64.b64encode(photo[size]).decode(),
    }
