from datetime import datetime, timezone
from uuid import uuid4

from fastapi import Request
from pymongo import ASCENDING


def now():
    return datetime.now(timezone.utc)


def new_id():
    return str(uuid4())


def public(document):
    if document is None:
        return None
    return {("id" if key == "_id" else key): value for key, value in document.items()}


def get_db(request: Request):
    return request.app.state.db


def create_indexes(db):
    db.goods_receipts.create_index([("shop_id", 1), ("request_id", 1)], unique=True)
    db.goods_receipts.create_index([("shop_id", 1), ("deleted", 1), ("received_on", -1), ("created_at", -1)])
    db.goods_receipts.create_index([("shop_id", 1), ("lr_key", 1)])
    db.goods_photos.create_index([("shop_id", 1), ("request_id", 1)], unique=True)
    db.goods_photos.create_index("expires_at", expireAfterSeconds=0)
    db.radiosoft_pair_limits.create_index("expires_at", expireAfterSeconds=0)
    db.radiosoft_real_integrations.create_index("credential_hash", unique=True, sparse=True)
    db.radiosoft_real_integrations.create_index("pairing.code_hash", unique=True, sparse=True)
    for collection in (db.radiosoft_real_bills, db.radiosoft_real_people):
        collection.create_index([("shop_id", 1), ("source_id", 1), ("generation", 1)])
    db.radiosoft_real_bills.create_index([("shop_id", 1), ("snapshot.business_date", 1)])
    db.radiosoft_integrations.create_index("credential_hash", unique=True, sparse=True)
    db.radiosoft_integrations.create_index("pairing.code_hash", unique=True, sparse=True)
    db.radiosoft_bills.create_index([("shop_id", 1), ("source_id", 1), ("generation", 1), ("_id", 1)])
    db.radiosoft_bills.create_index(
        [("shop_id", 1), ("source_id", 1), ("generation", 1), ("observed_at", -1)]
    )
    db.radiosoft_bills.create_index(
        [("shop_id", 1), ("source_id", 1), ("generation", 1), ("events.business_date", 1)]
    )
    db.radiosoft_evidence.create_index([("shop_id", 1), ("date", 1), ("at", -1)])
    db.face_shops.create_index("devices.token_hash", sparse=True)
    db.face_shops.create_index("pairing.code_hash", sparse=True)
    db.face_enrollments.create_index("expires_at", expireAfterSeconds=0)
    db.face_enrollments.create_index([("shop_id", 1), ("device_id", 1)])
    db.face_limits.create_index("expires_at", expireAfterSeconds=0)
    db.attendance.create_index("face_receipts.request_id", sparse=True, unique=True)
    db.hishob_days.create_index("staff_request_keys", unique=True, sparse=True)
    db.hishob_days.create_index([("shop_id", 1), ("transactions.staff_id", 1), ("date", -1)])
    db.staff_notes.create_index([("shop_id", 1), ("staff_id", 1), ("date", -1)])
    db.hishob_days.create_index("due_receipt_keys", unique=True, sparse=True)
    db.hishob_days.create_index([("shop_id", 1), ("transactions.type", 1), ("date", -1)])
    db.hishob_days.create_index([("shop_id", 1), ("due_keys", 1)])
    db.hishob_days.create_index([("shop_id", 1), ("date", 1)], unique=True)
    db.hishob_days.create_index([("shop_id", 1), ("status", 1), ("date", -1)])
    db.users.create_index("mobile", unique=True)
    db.users.create_index("email", unique=True, partialFilterExpression={"email": {"$type": "string"}})
    db.email_change_history.create_index("challenge_id", unique=True)
    db.email_change_history.create_index([("user_id", ASCENDING), ("changed_at", -1)])
    db.shops.create_index("created_by")
    # Build the replacement constraint BEFORE removing the legacy index. Existing
    # linked memberships keep identical uniqueness; profile-only staff have no user.
    db.memberships.create_index(
        [("shop_id", ASCENDING), ("user_id", ASCENDING), ("role", ASCENDING)],
        unique=True,
        name="linked_membership_unique",
        partialFilterExpression={"user_id": {"$type": "string"}},
    )
    if "shop_id_1_user_id_1_role_1" in db.memberships.index_information():
        db.memberships.drop_index("shop_id_1_user_id_1_role_1")
    db.memberships.create_index("login_invite.hash", unique=True, sparse=True)
    db.memberships.create_index([("user_id", ASCENDING), ("active", ASCENDING)])
    db.memberships.create_index([("shop_id", ASCENDING), ("role", ASCENDING), ("active", ASCENDING)])
    db.worker_profiles.create_index("membership_id", unique=True)
    db.attendance.create_index(
        [("shop_id", ASCENDING), ("worker_id", ASCENDING), ("date", ASCENDING)], unique=True
    )
    # One open shift per worker, including overnight shifts.
    db.attendance.create_index(
        [("shop_id", ASCENDING), ("worker_id", ASCENDING)],
        unique=True,
        partialFilterExpression={"is_open": True},
        name="one_open_shift",
    )
    db.attendance.create_index([("shop_id", ASCENDING), ("date", ASCENDING)])
    db.otp_challenges.create_index("expires_at", expireAfterSeconds=0)
    db.otp_limits.create_index("expires_at", expireAfterSeconds=0)
    db.sessions.create_index("expires_at", expireAfterSeconds=0)
    db.sessions.create_index([("user_id", 1), ("role", 1), ("revoked", 1), ("expires_at", -1)])
