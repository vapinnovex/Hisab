"""Daily cash book: entries, totals, audit and snapshots commit as one Mongo document."""

import calendar
import re
from copy import deepcopy
from datetime import date, datetime
from decimal import Decimal
from typing import Literal, Optional
from zoneinfo import ZoneInfo

from bson import BSON
from fastapi import APIRouter, Depends, HTTPException, Query
from pymongo.errors import DuplicateKeyError

from ..cashbook import MONEY_KEYS, calculate, hydrate, paise
from ..db import get_db, new_id, now
from ..dues import protect_credit_change
from ..financial_schemas import (
    CloseInput,
    DayCreate,
    OpeningUpdate,
    ReasonInput,
    TransactionCreate,
    TransactionEdit,
    TransactionType,
)
from ..security import current_identity, shop_access
from ..shop_policy import permissions_for, require_permission, settings_for

router = APIRouter(prefix="/shops/{shop_id}/hishob", tags=["Daily Hishob"])


def serialize(value, key=None):
    if isinstance(value, datetime):
        return value.replace(microsecond=(value.microsecond // 1000) * 1000)
    if key in MONEY_KEYS and isinstance(value, int):
        return format(Decimal(value) / 100, ".2f")
    if isinstance(value, dict):
        return {("id" if k == "_id" else k): serialize(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [serialize(item) for item in value]
    return value


def access(db, shop_id, identity, permission="view_hishob"):
    member, shop = shop_access(shop_id, db, identity, {"OWNER", "MANAGER", "ADMIN"})
    require_permission(member, shop, permission)
    return member, shop


def actor(identity, member):
    return {
        "user_id": identity.user["_id"],
        "name": identity.user.get("name") or member.get("name") or identity.user["mobile"],
        "role": identity.role,
    }


def business_today(shop):
    return now().astimezone(ZoneInfo(shop["timezone"])).date()


def get_day(db, shop_id, day_id):
    day = db.hishob_days.find_one({"_id": day_id, "shop_id": shop_id})
    if not day:
        raise HTTPException(404, "Hishob day not found in this shop.")
    return hydrate(day)


def prior_closed(db, shop_id, day):
    return db.hishob_days.find_one(
        {"shop_id": shop_id, "date": {"$lt": str(day)}, "status": "CLOSED"}, sort=[("date", -1)]
    )


def check_open(day, revision):
    if day["status"] != "OPEN":
        raise HTTPException(409, "This day is closed. The owner must reopen it before making changes.")
    if day["revision"] != revision:
        raise HTTPException(409, "This day changed on another device. Refresh and try again.")


def audit(day, action, who, before, after, reason=""):
    day["audit"].append(
        {
            "id": new_id(),
            "action": action,
            "actor": who,
            "at": now(),
            "previous": deepcopy(before),
            "new": deepcopy(after),
            "reason": reason,
        }
    )


class StaleDay(HTTPException):
    def __init__(self):
        super().__init__(409, "This day changed on another device. Refresh and try again.")


def save(db, day, revision):
    day["updated_at"] = now()
    day["revision"] = revision + 1
    # Reject growth before Mongo's 16 MB limit; financial history is never truncated.
    if len(BSON.encode(day)) > 12_000_000:
        raise HTTPException(
            409, "This day has reached its storage limit. Contact support before adding more entries."
        )
    try:
        result = db.hishob_days.replace_one(
            {"_id": day["_id"], "shop_id": day["shop_id"], "revision": revision}, day
        )
    except DuplicateKeyError:
        raise HTTPException(
            409, "A payment or cancellation was recorded at the same time. Refresh before trying again."
        )
    if not result.modified_count:
        raise StaleDay()
    return serialize(day)


@router.get("/today")
def today(shop_id: str, identity=Depends(current_identity), db=Depends(get_db)):
    return day_context(shop_id, None, identity, db)


@router.get("/day-context")
def day_context(
    shop_id: str,
    for_date: Optional[date] = Query(default=None),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    member, shop = access(db, shop_id, identity)
    day = for_date or business_today(shop)
    validate_business_date(shop, day)
    current = db.hishob_days.find_one({"shop_id": shop_id, "date": str(day)})
    previous = prior_closed(db, shop_id, day)
    return {
        "date": str(day),
        "timezone": shop["timezone"],
        "day": serialize(hydrate(current)),
        "suggested_opening_cash": serialize(previous["actual_closing_cash"], "opening_cash")
        if previous
        else None,
        "previous_closed_date": previous["date"] if previous else None,
        "permissions": permissions_for(member, shop),
    }


def validate_business_date(shop, target):
    if (
        target > business_today(shop)
        or target < shop["created_at"].astimezone(ZoneInfo(shop["timezone"])).date()
    ):
        raise HTTPException(422, "Choose a date between shop creation and today.")


@router.post("/days", status_code=201)
def create_day(shop_id: str, body: DayCreate, identity=Depends(current_identity), db=Depends(get_db)):
    member, shop = access(db, shop_id, identity, "add_hishob_transactions")
    target = body.date or business_today(shop)
    validate_business_date(shop, target)
    if target < business_today(shop):
        if member["role"] != "OWNER":
            raise HTTPException(403, "Ask the owner to open this missed day before adding entries.")
        if len(body.reason) < 2:
            raise HTTPException(422, "Add a reason for opening this missed day.")
    if db.hishob_days.find_one({"shop_id": shop_id, "date": {"$lt": str(target)}, "status": "OPEN"}):
        raise HTTPException(
            409, "Close the earlier open Hishob day first. Its closing cash becomes this day's opening cash."
        )
    previous = prior_closed(db, shop_id, target)
    suggested = previous["actual_closing_cash"] if previous else None
    if body.opening_cash is None and suggested is None:
        raise HTTPException(422, "Enter opening cash for your first Hishob day.")
    opening = paise(body.opening_cash) if body.opening_cash is not None else suggested
    if suggested is not None and opening != suggested and len(body.reason) < 2:
        raise HTTPException(422, "Add a reason for changing the carried opening cash.")
    timestamp = now()
    day = {
        "_id": new_id(),
        "shop_id": shop_id,
        "date": str(target),
        "timezone": shop["timezone"],
        "mode": settings_for(shop)["hishob_mode"],
        "credit_tracking": True,
        "opening_cash": opening,
        "opening_source": {
            "day_id": previous["_id"],
            "date": previous["date"],
            "revision": previous["revision"],
            "actual_closing_cash": suggested,
        }
        if previous
        else None,
        "status": "OPEN",
        "notes": "",
        "difference_note": "",
        "actual_closing_cash": None,
        "difference": None,
        "closed_by": None,
        "closed_at": None,
        "created_at": timestamp,
        "updated_at": timestamp,
        "revision": 1,
        "transactions": [],
        "audit": [],
        "closing_snapshots": [],
    }
    calculate(day)
    audit(
        day,
        "OPEN_DAY",
        actor(identity, member),
        None,
        {"opening_cash": opening, "opening_source": day["opening_source"]},
        body.reason,
    )
    try:
        db.hishob_days.insert_one(day)
    except DuplicateKeyError:
        raise HTTPException(409, "This business date already has a Hishob. Open the existing day.")
    return serialize(day)


@router.get("/days")
def list_days(
    shop_id: str,
    from_date: date = Query(),
    to_date: date = Query(),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    access(db, shop_id, identity)
    if from_date > to_date or (to_date - from_date).days > 366:
        raise HTTPException(422, "Choose a date range of at most 366 days.")
    records = db.hishob_days.find(
        {"shop_id": shop_id, "date": {"$gte": str(from_date), "$lte": str(to_date)}},
        {"transactions": 0, "audit": 0, "closing_snapshots": 0},
    ).sort("date", -1)
    return [serialize(hydrate(day)) for day in records]


@router.get("/monthly-summary")
def monthly_summary(
    shop_id: str,
    month: str = Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    _, shop = access(db, shop_id, identity)
    year, number = map(int, month.split("-"))
    if not 1 <= year <= 9999:
        raise HTTPException(422, "Choose a valid month.")
    start = date(year, number, 1)
    end = date(year, number, calendar.monthrange(year, number)[1])
    records = [
        hydrate(day)
        for day in db.hishob_days.find(
            {"shop_id": shop_id, "date": {"$gte": str(start), "$lte": str(end)}},
            {"transactions": 0, "audit": 0, "closing_snapshots": 0},
        )
    ]
    closed = [day for day in records if day["status"] == "CLOSED"]
    fields = [
        "cash_sales",
        "digital_sales",
        "credit_sales",
        "total_sales",
        "unallocated_sales",
        "expenses_total",
        "supplier_payments",
        "bank_deposit",
        "withdrawals",
    ]
    totals = {field: sum(day.get(field) or 0 for day in closed) for field in fields}
    estimated = sum(day["cash_sales"] for day in closed if day["mode"] == "COUNTED")
    first = max(start, shop["created_at"].astimezone(ZoneInfo(shop["timezone"])).date())
    last = min(end, business_today(shop))
    elapsed = max(0, (last - first).days + 1)
    return serialize(
        {
            "month": month,
            **totals,
            "estimated_sales": estimated,
            "recorded_sales": totals["total_sales"] - estimated,
            "closed_days": len(closed),
            "open_days": len(records) - len(closed),
            "not_started_days": max(0, elapsed - len(records)),
            "estimated_days": sum(day["mode"] == "COUNTED" for day in closed),
            "unallocated_days": sum(day["mode"] == "BILLING" and day["cash_sales"] is None for day in closed),
            "difference_days": sum(bool(day["difference"]) for day in closed),
        }
    )


@router.get("/transactions")
def search_transactions(
    shop_id: str,
    q: str = Query(default="", max_length=100),
    transaction_type: Optional[TransactionType] = Query(default=None, alias="type"),
    from_date: Optional[date] = Query(default=None),
    to_date: Optional[date] = Query(default=None),
    entry_status: Literal["ACTIVE", "ALL", "DELETED"] = Query(default="ACTIVE"),
    page: int = Query(default=1, ge=1, le=10000),
    page_size: int = Query(default=30, ge=1, le=100),
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    access(db, shop_id, identity)
    if (from_date is None) != (to_date is None):
        raise HTTPException(422, "Choose both a start and end date, or search all dates.")
    match = {"shop_id": shop_id}
    if from_date is not None:
        if from_date > to_date or (to_date - from_date).days > 366:
            raise HTTPException(422, "Choose a date range of at most 366 days.")
        match["date"] = {"$gte": str(from_date), "$lte": str(to_date)}
    entries = {}
    if entry_status != "ALL":
        entries["transactions.deleted"] = entry_status == "DELETED"
    if transaction_type:
        entries["transactions.type"] = transaction_type.value
    if q.strip():
        # A literal substring search: user input can never become a regex expression.
        entries["$or"] = [
            {f"transactions.{field}": {"$regex": re.escape(q.strip()), "$options": "i"}}
            for field in ["description", "category", "created_by.name"]
        ]
    incoming = {
        "$or": [
            {
                "$and": [
                    {"$in": ["$transactions.type", ["CASH_SALE", "OTHER_CASH_IN"]]},
                    {"$ne": ["$transactions.payment_method", "DIGITAL"]},
                ]
            },
            {
                "$and": [
                    {"$eq": ["$transactions.type", "DUE_COLLECTION"]},
                    {"$eq": ["$transactions.payment_method", "CASH"]},
                ]
            },
        ]
    }
    outgoing = {
        "$and": [
            {"$in": ["$transactions.type", ["EXPENSE", "SUPPLIER_PAYMENT", "BANK_DEPOSIT", "WITHDRAWAL"]]},
            {"$ne": [{"$ifNull": ["$transactions.payment_method", "CASH"]}, "DIGITAL"]},
        ]
    }
    active = {"$eq": ["$transactions.deleted", False]}
    result = next(
        db.hishob_days.aggregate(
            [
                # Reuses the shop/date index; excludes audit and snapshots before unwinding.
                {"$match": match},
                {"$project": {"date": 1, "status": 1, "transactions": 1}},
                {"$unwind": "$transactions"},
                {"$match": entries},
                {"$sort": {"date": -1, "transactions.created_at": -1, "transactions.id": -1}},
                {
                    "$facet": {
                        "items": [
                            {"$skip": (page - 1) * page_size},
                            {"$limit": page_size},
                            {
                                "$project": {
                                    "_id": 0,
                                    "day_id": "$_id",
                                    "date": 1,
                                    "day_status": "$status",
                                    "entry": "$transactions",
                                }
                            },
                        ],
                        "summary": [
                            {
                                "$group": {
                                    "_id": None,
                                    "total": {"$sum": 1},
                                    "cash_in": {
                                        "$sum": {
                                            "$cond": [{"$and": [active, incoming]}, "$transactions.amount", 0]
                                        }
                                    },
                                    "cash_out": {
                                        "$sum": {
                                            "$cond": [
                                                {"$and": [active, outgoing]},
                                                "$transactions.amount",
                                                0,
                                            ]
                                        }
                                    },
                                }
                            }
                        ],
                    }
                },
            ],
            allowDiskUse=True,
            maxTimeMS=10000,
        )
    )
    summary = result["summary"][0] if result["summary"] else {"total": 0, "cash_in": 0, "cash_out": 0}
    return {
        "items": serialize(result["items"]),
        "total": summary["total"],
        "cash_in": serialize(summary["cash_in"], "amount"),
        "cash_out": serialize(summary["cash_out"], "amount"),
        "page": page,
        "page_size": page_size,
        "has_more": page * page_size < summary["total"],
    }


@router.get("/days/{day_id}")
def day_details(shop_id: str, day_id: str, identity=Depends(current_identity), db=Depends(get_db)):
    access(db, shop_id, identity)
    return serialize(get_day(db, shop_id, day_id))


@router.patch("/days/{day_id}/opening")
def update_opening(
    shop_id: str, day_id: str, body: OpeningUpdate, identity=Depends(current_identity), db=Depends(get_db)
):
    member, _ = access(db, shop_id, identity, "add_hishob_transactions")
    day = get_day(db, shop_id, day_id)
    check_open(day, body.revision)
    before = {"opening_cash": day["opening_cash"]}
    day["opening_cash"] = paise(body.opening_cash)
    day.pop("opening_mismatch", None)
    calculate(day)
    audit(
        day,
        "CHANGE_OPENING",
        actor(identity, member),
        before,
        {"opening_cash": day["opening_cash"]},
        body.reason,
    )
    return save(db, day, body.revision)


def transaction_values(body, day):
    if body.type.value == "DUE_COLLECTION":
        raise HTTPException(422, "Record payments through Customer dues.")
    if day["mode"] != "ENTRIES" and body.type.value in {"CASH_SALE", "DIGITAL_SALE"}:
        raise HTTPException(422, "Enter sales in the closing form for this shop’s Hishob method.")
    if body.payment_method != "CASH" and body.type.value not in {"EXPENSE", "SUPPLIER_PAYMENT"}:
        raise HTTPException(422, "Choose cash/digital payment only for expenses or supplier payments.")
    amount = paise(body.amount)
    if amount <= 0:
        raise HTTPException(422, "Enter an amount greater than zero.")
    return {
        "customer_name": body.customer_name,
        "type": body.type.value,
        "payment_method": body.payment_method,
        "amount": amount,
        "category": body.category,
        "description": body.description,
    }


@router.post("/days/{day_id}/transactions", status_code=201)
def add_transaction(
    shop_id: str, day_id: str, body: TransactionCreate, identity=Depends(current_identity), db=Depends(get_db)
):
    member, _ = access(db, shop_id, identity, "add_hishob_transactions")
    # Adding never edits another entry, so a revision bumped by another device is no
    # conflict: re-read and append again. request_id keeps retries idempotent.
    for attempt in range(5):
        day = get_day(db, shop_id, day_id)
        values = transaction_values(body, day)
        existing = next((t for t in day["transactions"] if t["id"] == body.request_id), None)
        if existing:
            if {"payment_method": "CASH", "customer_name": "", **existing["original"]} != values or existing[
                "created_by"
            ]["user_id"] != identity.user["_id"]:
                raise HTTPException(409, "This transaction reference was already used.")
            return serialize(day)
        check_open(day, day["revision"])
        who = actor(identity, member)
        entry = {
            "id": body.request_id,
            "shop_id": shop_id,
            "hishob_id": day_id,
            "date": day["date"],
            **values,
            "original": values,
            "created_by": who,
            "created_at": now(),
            "updated_at": now(),
            "deleted": False,
        }
        day["transactions"].append(entry)
        calculate(day)
        audit(day, "ADD_TRANSACTION", who, None, entry)
        try:
            return save(db, day, day["revision"])
        except StaleDay:
            if attempt == 4:
                raise


@router.patch("/days/{day_id}/transactions/{transaction_id}")
def edit_transaction(
    shop_id: str,
    day_id: str,
    transaction_id: str,
    body: TransactionEdit,
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    member, _ = access(db, shop_id, identity, "edit_hishob_transactions")
    day = get_day(db, shop_id, day_id)
    check_open(day, body.revision)
    entry = next((t for t in day["transactions"] if t["id"] == transaction_id and not t["deleted"]), None)
    if not entry:
        raise HTTPException(404, "Active transaction not found.")
    if entry.get("staff_id"):
        raise HTTPException(422, "Cancel this staff entry and record a new one to correct it.")
    before = deepcopy(entry)
    values = transaction_values(body, day)
    protect_credit_change(db, day, entry, values)
    entry.update(values, updated_at=now(), updated_by=actor(identity, member))
    calculate(day)
    audit(day, "EDIT_TRANSACTION", actor(identity, member), before, entry, body.reason)
    return save(db, day, body.revision)


@router.post("/days/{day_id}/transactions/{transaction_id}/delete")
def delete_transaction(
    shop_id: str,
    day_id: str,
    transaction_id: str,
    body: ReasonInput,
    identity=Depends(current_identity),
    db=Depends(get_db),
):
    member, _ = access(db, shop_id, identity, "edit_hishob_transactions")
    day = get_day(db, shop_id, day_id)
    check_open(day, body.revision)
    entry = next((t for t in day["transactions"] if t["id"] == transaction_id and not t["deleted"]), None)
    if not entry:
        raise HTTPException(404, "Active transaction not found.")
    before = deepcopy(entry)
    protect_credit_change(db, day, entry, None)
    entry.update(
        deleted=True,
        deleted_at=now(),
        deleted_by=actor(identity, member),
        updated_at=now(),
        cancellation={"reason": body.reason, "actor": actor(identity, member), "at": now()},
    )
    calculate(day)
    audit(day, "DELETE_TRANSACTION", actor(identity, member), before, entry, body.reason)
    return save(db, day, body.revision)


def carry_forward(db, day, who):
    """After a close, keep the next day's opening cash in step with this closing.

    An open next day that took the carried amount is updated, with an audit entry.
    Otherwise (closed next day, or an opening someone changed by hand) the next day
    is flagged with opening_mismatch until its opening matches or is set again.
    """
    closing = day["actual_closing_cash"]
    for _ in range(3):
        following = db.hishob_days.find_one(
            {"shop_id": day["shop_id"], "date": {"$gt": day["date"]}}, sort=[("date", 1)]
        )
        if not following:
            return
        following = hydrate(following)
        revision = following["revision"]
        source = following.get("opening_source") or {}
        carried = source.get("day_id") == day["_id"] and following["opening_cash"] == source.get(
            "actual_closing_cash"
        )
        if following["opening_cash"] == closing:
            if not following.get("opening_mismatch"):
                return
            following.pop("opening_mismatch")
        elif following["status"] == "OPEN" and carried:
            before = {"opening_cash": following["opening_cash"]}
            following["opening_cash"] = closing
            following["opening_source"] = {
                "day_id": day["_id"],
                "date": day["date"],
                "revision": day["revision"],
                "actual_closing_cash": closing,
            }
            following.pop("opening_mismatch", None)
            calculate(following)
            audit(
                following,
                "CARRY_OPENING",
                who,
                before,
                {"opening_cash": closing},
                f"{day['date']} was closed again",
            )
        else:
            following["opening_mismatch"] = {"date": day["date"], "actual_closing_cash": closing}
        try:
            save(db, following, revision)
            return
        except StaleDay:
            continue


@router.post("/days/{day_id}/close")
def close_day(
    shop_id: str, day_id: str, body: CloseInput, identity=Depends(current_identity), db=Depends(get_db)
):
    member, _ = access(db, shop_id, identity, "close_hishob")
    day = get_day(db, shop_id, day_id)
    check_open(day, body.revision)
    calculate(day)
    counted = paise(body.actual_closing_cash)
    bank, home = paise(body.closing_bank_deposit), paise(body.closing_withdrawal)
    if bank + home > counted:
        raise HTTPException(422, "Bank and take-home cash cannot exceed the cash you counted.")
    before = {
        key: deepcopy(day.get(key))
        for key in [
            "status",
            "reported_sales",
            "billing_input",
            "counted_cash",
            "closing_bank_deposit",
            "closing_withdrawal",
            "actual_closing_cash",
            "difference",
        ]
    }
    mode = day["mode"]
    if mode != "ENTRIES":
        credit = day["entry_credit_sales"] + day["legacy_credit_sales"]
        day["credit_tracking"] = True
        if body.credit_sales is not None and paise(body.credit_sales) != credit:
            raise HTTPException(
                422, "Unpaid sales are calculated from transactions. Refresh and review Customer dues."
            )
        # Unknown digital totals still prevent reconciliation, but credit is known from entries.
        if not (mode == "BILLING" and body.billing_input == "TOTAL" and body.digital_sales is None):
            body = body.model_copy(update={"credit_sales": format(Decimal(credit) / 100, ".2f")})
    if mode != "BILLING" and (body.billing_input != "SPLIT" or body.total_sales is not None):
        raise HTTPException(422, "Billing totals are only available for the billing method.")
    if body.billing_input == "SPLIT" and body.total_sales is not None:
        raise HTTPException(422, "Choose total sales only to enter a billing grand total.")
    if mode == "ENTRIES" and any(
        value is not None for value in [body.cash_sales, body.digital_sales, body.credit_sales]
    ):
        raise HTTPException(422, "Sales are already recorded as transactions. Do not enter them twice.")
    if mode == "BILLING" and body.billing_input == "TOTAL":
        if body.total_sales is None or body.cash_sales is not None:
            raise HTTPException(422, "Enter the billing total without a separate cash sales amount.")
        if (body.digital_sales is None) != (body.credit_sales is None):
            raise HTTPException(422, "Provide both digital and unpaid credit sales, or leave both unknown.")
        total = paise(body.total_sales)
        digital = paise(body.digital_sales) if body.digital_sales is not None else None
        credit = (
            day["entry_credit_sales"] + day["legacy_credit_sales"]
            if day.get("credit_tracking")
            else (paise(body.credit_sales) if body.credit_sales is not None else None)
        )
        cash = total - digital - credit if digital is not None else None
        if cash is not None and cash < 0:
            raise HTTPException(422, "Digital and unpaid credit sales cannot exceed total sales.")
        day["reported_sales"] = {
            "total_sales": total,
            "cash_sales": cash,
            "digital_sales": digital,
            "credit_sales": credit,
        }
    elif mode != "ENTRIES":
        if (
            body.digital_sales is None
            or body.credit_sales is None
            or (mode == "BILLING" and body.cash_sales is None)
        ):
            raise HTTPException(422, "Enter sales totals, including zero for payment types with no sales.")
        if mode == "COUNTED" and body.cash_sales is not None:
            raise HTTPException(422, "Cash sales are estimated from your count in this method.")
        cash = (
            paise(body.cash_sales)
            if mode == "BILLING"
            else (
                counted
                - day["opening_cash"]
                - day["other_cash_in"]
                + day["cash_expenses"]
                + day["cash_supplier_payments"]
                + day["bank_deposit"]
                - day["closing_bank_deposit"]
                + day["withdrawals"]
                - day["closing_withdrawal"]
            )
        )
        if cash < 0:
            raise HTTPException(
                422,
                "The count implies negative cash sales. Review opening cash, expenses and cash movements.",
            )
        day["reported_sales"] = {
            "cash_sales": cash,
            "digital_sales": paise(body.digital_sales),
            "credit_sales": paise(body.credit_sales),
        }
    if mode != "ENTRIES" and day.get("reported_sales"):
        reported = day["reported_sales"]
        if reported["cash_sales"] is not None and reported["cash_sales"] < day["same_day_cash_collections"]:
            raise HTTPException(
                422, "Cash sales cannot be less than cash collected for today’s unpaid sales."
            )
        if (
            reported["digital_sales"] is not None
            and reported["digital_sales"] < day["same_day_digital_collections"]
        ):
            raise HTTPException(422, "Include today’s collected UPI/card sales in the digital total.")
        if (
            reported.get("total_sales") is not None
            and reported["total_sales"]
            < day["entry_credit_sales"]
            + day["same_day_cash_collections"]
            + day["same_day_digital_collections"]
        ):
            raise HTTPException(
                422, "Total sales cannot be less than recorded credit sales and their same-day payments."
            )
    day.update(
        closing_bank_deposit=bank,
        closing_withdrawal=home,
        counted_cash=counted,
        billing_input=body.billing_input,
    )
    calculate(day)
    actual = counted - bank - home
    difference = actual - day["expected_closing_cash"] if day["expected_closing_cash"] is not None else None
    if difference and len(body.difference_note) < 2:
        raise HTTPException(422, "Add a difference note before closing with a shortage or extra cash.")
    day.update(
        status="CLOSED",
        actual_closing_cash=actual,
        difference=difference,
        notes=body.notes,
        difference_note=body.difference_note if difference is not None else "",
        closed_by=actor(identity, member),
        closed_at=now(),
    )
    snapshot = {
        key: deepcopy(value) for key, value in day.items() if key not in {"_id", "audit", "closing_snapshots"}
    }
    snapshot.update(revision=body.revision + 1, snapshot_id=new_id(), updated_at=day["closed_at"])
    day["closing_snapshots"].append(snapshot)
    audit(
        day,
        "CLOSE_DAY",
        actor(identity, member),
        before,
        {
            "status": "CLOSED",
            "mode": mode,
            "billing_input": body.billing_input,
            "reported_sales": day.get("reported_sales"),
            "counted_cash": counted,
            "closing_bank_deposit": bank,
            "closing_withdrawal": home,
            "expected_closing_cash": day["expected_closing_cash"],
            "actual_closing_cash": actual,
            "difference": difference,
        },
        body.difference_note,
    )
    result = save(db, day, body.revision)
    carry_forward(db, day, actor(identity, member))
    return result


@router.post("/days/{day_id}/reopen")
def reopen_day(
    shop_id: str, day_id: str, body: ReasonInput, identity=Depends(current_identity), db=Depends(get_db)
):
    member, _ = access(db, shop_id, identity, "reopen_hishob")
    day = get_day(db, shop_id, day_id)
    if day["status"] != "CLOSED" or day["revision"] != body.revision:
        raise HTTPException(409, "This closing changed. Refresh and try again.")
    before = {
        key: day[key]
        for key in [
            "status",
            "actual_closing_cash",
            "difference",
            "difference_note",
            "closed_by",
            "closed_at",
        ]
    }
    day.update(
        status="OPEN",
        actual_closing_cash=None,
        difference=None,
        difference_note="",
        closed_by=None,
        closed_at=None,
    )
    if day["mode"] != "ENTRIES":
        day["reported_sales"] = None
    calculate(day)
    audit(day, "REOPEN_DAY", actor(identity, member), before, {"status": "OPEN"}, body.reason)
    return save(db, day, body.revision)
