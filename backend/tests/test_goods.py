import base64
import io
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from PIL import Image
from test_flow import manager_login


def today():
    return datetime.now(ZoneInfo("Asia/Kolkata")).date()


def jpeg(width=800, height=600, gps=False):
    image = Image.new("RGB", (width, height), (200, 180, 120))
    buffer = io.BytesIO()
    exif = Image.Exif()
    if gps:
        exif[0x010F] = "PhoneMaker"  # Make
        exif[0x8825] = {2: (19.0, 4.0, 0.0), 4: (72.0, 52.0, 0.0)}  # GPS latitude/longitude
    image.save(buffer, "JPEG", exif=exif)
    return base64.b64encode(buffer.getvalue()).decode()


def enable(client, owner, shop, **extra):
    result = client.put(
        f"/api/shops/{shop}/settings", headers=owner, json={"goods_received_enabled": True, **extra}
    )
    assert result.status_code == 200, result.text


def delivery(**extra):
    return {
        "request_id": "goods-request-0001",
        "received_on": today().isoformat(),
        "supplier": "Surat Textiles",
        "transporter": "VRL Logistics",
        "lr_number": "VRL 12-345",
        "parcels": 4,
        "supplier_bill_no": "ST/889",
        "bill_amount_paise": 4550000,
        **extra,
    }


def test_goods_is_off_by_default_and_owner_controlled(client, setup_shop):
    owner, shop, _, worker_auth = setup_shop
    base = f"/api/shops/{shop}/goods"
    assert client.get(f"/api/shops/{shop}/settings", headers=owner).json()["goods_received_enabled"] is False
    assert client.get(base, headers=owner).status_code == 403
    me = client.get("/api/auth/me", headers=owner).json()
    assert me["memberships"][0]["permissions"]["record_goods"] is False
    enable(client, owner, shop)
    me = client.get("/api/auth/me", headers=owner).json()
    assert me["memberships"][0]["permissions"]["record_goods"] is True
    assert client.get(base, headers=owner).status_code == 200
    # Workers never see the register.
    assert client.get(base, headers=worker_auth).status_code == 403
    _, manager = manager_login(client, setup_shop)
    assert client.get(base, headers=manager).status_code == 200
    enable(client, owner, shop, manager_can_record_goods=False)
    assert client.get(base, headers=manager).status_code == 403


def test_record_search_edit_and_delete_delivery(client, setup_shop):
    owner, shop, _, _ = setup_shop
    base = f"/api/shops/{shop}/goods"
    enable(client, owner, shop)
    db = client.app.state.db

    photo = client.post(
        base + "/photos", headers=owner, json={"request_id": "photo-req-0001", "data": jpeg(gps=True)}
    )
    assert photo.status_code == 201, photo.text
    photo_id = photo.json()["id"]
    assert db.goods_photos.find_one({"_id": photo_id})["expires_at"]
    full = client.get(base + f"/photos/{photo_id}?size=full", headers=owner).json()
    stored = Image.open(io.BytesIO(base64.b64decode(full["data"])))
    assert stored.format == "JPEG" and not stored.getexif()  # Location and device metadata removed.

    created = client.post(base, headers=owner, json=delivery(photo_ids=[photo_id]))
    assert created.status_code == 201, created.text
    receipt = created.json()
    assert receipt["revision"] == 1 and receipt["can_edit"] and receipt["can_delete"]
    # A retried save returns the same delivery instead of a duplicate.
    again = client.post(base, headers=owner, json=delivery(photo_ids=[photo_id]))
    assert again.json()["id"] == receipt["id"]
    assert db.goods_receipts.count_documents({"shop_id": shop}) == 1
    assert "expires_at" not in db.goods_photos.find_one({"_id": photo_id})
    # One photo cannot belong to two deliveries.
    taken = client.post(
        base, headers=owner, json=delivery(request_id="goods-request-0002", photo_ids=[photo_id])
    )
    assert taken.status_code == 409

    listed = client.get(base, headers=owner, params={"q": "vrl12345"}).json()
    assert [row["id"] for row in listed["receipts"]] == [receipt["id"]]
    assert listed["summary"] == {"deliveries": 1, "parcels": 4, "bill_amount_paise": 4550000}
    matches = client.get(base + "/lr-check", headers=owner, params={"lr": "vrl-12345"}).json()["matches"]
    assert matches[0]["supplier"] == "Surat Textiles"
    assert (
        client.get(
            base + "/lr-check", headers=owner, params={"lr": "vrl12345", "exclude": receipt["id"]}
        ).json()["matches"]
        == []
    )
    assert client.get(base + "/suggestions", headers=owner).json() == {
        "suppliers": ["Surat Textiles"],
        "transporters": ["VRL Logistics"],
    }
    overview = client.get(base + "/overview", headers=owner).json()
    assert overview["today_count"] == 1 and overview["today_parcels"] == 4 and overview["issues_7d"] == 0

    # A problem must be described; future dates are refused.
    short = delivery(request_id="goods-request-0003", condition="SHORT")
    assert client.post(base, headers=owner, json=short).status_code == 422
    future = delivery(request_id="goods-request-0004", received_on=(today() + timedelta(days=3)).isoformat())
    assert client.post(base, headers=owner, json=future).status_code == 422

    edit = {key: value for key, value in delivery().items() if key != "request_id"}
    edit.update(revision=1, condition="DAMAGED", note="One bundle wet", parcels=3, photo_ids=[])
    updated = client.put(base + f"/{receipt['id']}", headers=owner, json=edit)
    assert updated.status_code == 200, updated.text
    history = updated.json()["history"]
    assert history[0]["changes"]["parcels"] == {"from": 4, "to": 3}
    assert history[0]["changes"]["photos"] == {"from": 1, "to": 0}
    assert db.goods_photos.find_one({"_id": photo_id})["receipt_id"] is None  # Released photo will expire.
    # Resending identical values is a no-op, but a stale change is refused rather than overwriting.
    assert client.put(base + f"/{receipt['id']}", headers=owner, json=edit).status_code == 200
    assert (
        client.put(base + f"/{receipt['id']}", headers=owner, json={**edit, "parcels": 9}).status_code == 409
    )
    assert client.get(base, headers=owner, params={"condition": "ISSUE"}).json()["counts"] == {
        "ALL": 1,
        "ISSUE": 1,
    }

    assert (
        client.post(
            base + f"/{receipt['id']}/delete", headers=owner, json={"revision": 2, "reason": "x"}
        ).status_code
        == 422
    )
    deleted = client.post(
        base + f"/{receipt['id']}/delete", headers=owner, json={"revision": 2, "reason": "Entered twice"}
    )
    assert deleted.status_code == 200, deleted.text
    assert client.get(base, headers=owner).json()["receipts"] == []
    assert client.get(base + f"/{receipt['id']}", headers=owner).status_code == 404
    assert db.goods_receipts.find_one({"_id": receipt["id"]})["deleted_reason"] == "Entered twice"


def test_manager_edits_own_deliveries_only_and_cannot_delete(client, setup_shop):
    owner, shop, _, _ = setup_shop
    base = f"/api/shops/{shop}/goods"
    enable(client, owner, shop)
    _, manager = manager_login(client, setup_shop)
    mine = client.post(base, headers=manager, json=delivery(request_id="manager-req-0001")).json()
    assert mine["created_by"]["role"] == "MANAGER" and mine["can_edit"] and not mine["can_delete"]
    theirs = client.post(base, headers=owner, json=delivery(request_id="owner-req-0001")).json()
    listed = {row["id"]: row for row in client.get(base, headers=manager).json()["receipts"]}
    assert listed[theirs["id"]]["can_edit"] is False
    edit = {key: value for key, value in delivery().items() if key != "request_id"}
    assert (
        client.put(base + f"/{theirs['id']}", headers=manager, json={**edit, "revision": 1}).status_code
        == 403
    )
    assert (
        client.put(
            base + f"/{mine['id']}", headers=manager, json={**edit, "parcels": 5, "revision": 1}
        ).status_code
        == 200
    )
    assert (
        client.put(
            base + f"/{mine['id']}", headers=owner, json={**edit, "parcels": 6, "revision": 2}
        ).status_code
        == 200
    )
    assert (
        client.post(
            base + f"/{mine['id']}/delete", headers=manager, json={"revision": 3, "reason": "Duplicate"}
        ).status_code
        == 403
    )
    # Another person cannot replay someone else's request ID.
    assert client.post(base, headers=owner, json=delivery(request_id="manager-req-0001")).status_code == 409


def test_photo_upload_refuses_non_images_and_tiny_or_huge_files(client, setup_shop):
    owner, shop, _, _ = setup_shop
    base = f"/api/shops/{shop}/goods/photos"
    enable(client, owner, shop)
    text = base64.b64encode(b"not an image at all " * 20).decode()
    assert (
        client.post(base, headers=owner, json={"request_id": "bad-photo-0001", "data": text}).status_code
        == 422
    )
    assert (
        client.post(
            base, headers=owner, json={"request_id": "bad-photo-0002", "data": "%%%" * 50}
        ).status_code
        == 422
    )
    tiny = jpeg(60, 60)
    assert (
        client.post(base, headers=owner, json={"request_id": "bad-photo-0003", "data": tiny}).status_code
        == 422
    )
    big = client.post(base, headers=owner, json={"request_id": "big-photo-0001", "data": jpeg(3000, 2000)})
    assert big.status_code == 201 and max(big.json()["width"], big.json()["height"]) == 1600
    thumb = client.get(base + f"/{big.json()['id']}", headers=owner).json()
    assert max(Image.open(io.BytesIO(base64.b64decode(thumb["data"]))).size) == 360
