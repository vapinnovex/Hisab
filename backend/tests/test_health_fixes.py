"""Regression tests for the December 2026 health check: cross-shop staff takeover,
galla carry-over between days, and parallel entries from two devices."""

from datetime import datetime, timedelta

from conftest import PASSWORD, login
from test_hishob import add, create, root

from app.db import new_id, now
from app.routers import hishob

WORKER = "+919876543211"  # setup_shop's worker, who already has a password
NEW = "another long passphrase 77"


def other_owner(client, mobile="+919800000099", name="Other Shop"):
    auth = login(client, mobile)
    shop = client.post("/api/shops", headers=auth, json={"name": name, "timezone": "Asia/Kolkata"})
    assert shop.status_code == 201, shop.text
    return auth, shop.json()["id"]


def test_another_owner_cannot_take_over_a_linked_worker(client, setup_shop):
    db = client.app.state.db
    attacker, other = other_owner(client)
    added = client.post(
        f"/api/shops/{other}/workers", headers=attacker, json={"name": "Asha", "mobile": WORKER}
    )
    assert added.status_code == 201, added.text
    assert added.json()["login_enabled"] is False  # a profile, not the worker's login
    assert db.memberships.find_one({"_id": added.json()["id"]})["user_id"] is None

    # Anyone can file a reset request; the other shop still cannot set the password.
    who = {"mobile": WORKER, "role": "WORKER"}
    assert client.post("/api/auth/staff/reset-request", json=who).status_code == 200
    code = client.post(f"/api/shops/{other}/team/{added.json()['id']}/password-access", headers=attacker)
    assert code.status_code == 200, code.text
    setup = {**who, "setup_code": code.json()["setup_code"], "password": NEW, "confirm_password": NEW}
    assert client.post("/api/auth/staff/password/setup", json=setup).status_code == 409
    assert client.post("/api/auth/password/login", json={**who, "password": PASSWORD}).status_code == 200
    assert client.post("/api/auth/password/login", json={**who, "password": NEW}).status_code == 401

    # Managers are never linked to someone else's login.
    manager = client.post(
        f"/api/shops/{other}/managers", headers=attacker, json={"name": "Asha", "mobile": WORKER}
    )
    assert manager.status_code == 409


def test_an_existing_cross_shop_link_blocks_password_approval(client, setup_shop):
    db = client.app.state.db
    attacker, other = other_owner(client)
    user = db.users.find_one({"mobile": WORKER})
    # A link created before this fix.
    staff = new_id()
    db.memberships.insert_one(
        {
            "_id": staff,
            "shop_id": other,
            "user_id": user["_id"],
            "role": "WORKER",
            "name": "Asha",
            "active": True,
            "created_at": now(),
            "revision": 0,
        }
    )
    who = {"mobile": WORKER, "role": "WORKER"}
    assert client.post("/api/auth/staff/reset-request", json=who).status_code == 200
    response = client.post(f"/api/shops/{other}/team/{staff}/password-access", headers=attacker)
    assert response.status_code == 403
    assert db.users.find_one({"_id": user["_id"]}).get("password_setup") is None


def test_a_number_prepared_at_another_shop_is_not_linked_later(client, setup_shop):
    owner, shop, _, _ = setup_shop
    attacker, other = other_owner(client)
    mobile = "+919811111111"
    staff = client.post(
        f"/api/shops/{other}/workers", headers=attacker, json={"name": "Ravi", "mobile": mobile}
    )
    assert staff.json()["login_enabled"] is True  # a brand-new number links as before
    added = client.post(f"/api/shops/{shop}/workers", headers=owner, json={"name": "Ravi", "mobile": mobile})
    assert added.status_code == 201
    assert added.json()["login_enabled"] is False
    assert added.json()["mobile"] == mobile


def test_same_owner_second_shop_still_links_the_worker(client, setup_shop):
    owner = setup_shop[0]
    second = client.post(
        "/api/shops", headers=owner, json={"name": "Branch", "timezone": "Asia/Kolkata"}
    ).json()
    added = client.post(
        f"/api/shops/{second['id']}/workers", headers=owner, json={"name": "Asha", "mobile": WORKER}
    )
    assert added.status_code == 201
    assert added.json()["login_enabled"] is True


def next_day(monkeypatch, day, days=1):
    later = datetime.fromisoformat(day["date"] + "T12:00:00+00:00") + timedelta(days=days)
    monkeypatch.setattr(hishob, "now", lambda: later)


def close(client, base, owner, day, amount, note=""):
    response = client.post(
        base + f"/days/{day['id']}/close",
        headers=owner,
        json={"revision": day["revision"], "actual_closing_cash": amount, "difference_note": note},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_cannot_open_a_day_while_an_earlier_day_is_open(client, setup_shop, monkeypatch):
    owner = setup_shop[0]
    base = root(setup_shop)
    first = create(client, setup_shop, "100")
    next_day(monkeypatch, first)
    blocked = client.post(base + "/days", headers=owner, json={"opening_cash": "100"})
    assert blocked.status_code == 409
    assert "Close the earlier open Hishob day first" in blocked.json()["detail"]
    close(client, base, owner, first, "100")
    assert client.post(base + "/days", headers=owner, json={}).json()["opening_cash"] == "100.00"


def test_reclosing_a_day_carries_into_an_open_next_day(client, setup_shop, monkeypatch):
    owner = setup_shop[0]
    base = root(setup_shop)
    first = close(client, base, owner, create(client, setup_shop, "100"), "100")
    next_day(monkeypatch, first)
    second = client.post(base + "/days", headers=owner, json={}).json()
    assert second["opening_cash"] == "100.00"

    reopened = client.post(
        base + f"/days/{first['id']}/reopen",
        headers=owner,
        json={"revision": first["revision"], "reason": "Missed tea"},
    ).json()
    reopened = add(client, base, owner, reopened, "EXPENSE", "30", key="missed-expense")
    close(client, base, owner, reopened, "70")

    second = client.get(base + f"/days/{second['id']}", headers=owner).json()
    assert second["opening_cash"] == "70.00"
    assert second["expected_closing_cash"] == "70.00"
    assert second["opening_source"]["actual_closing_cash"] == "70.00"
    assert second["audit"][-1]["action"] == "CARRY_OPENING"
    assert not second.get("opening_mismatch")


def test_reclosing_flags_a_closed_or_hand_set_next_day(client, setup_shop, monkeypatch):
    owner = setup_shop[0]
    base = root(setup_shop)
    first = close(client, base, owner, create(client, setup_shop, "100"), "100")
    next_day(monkeypatch, first)
    second = client.post(base + "/days", headers=owner, json={}).json()
    second = close(client, base, owner, second, "100")

    reopened = client.post(
        base + f"/days/{first['id']}/reopen",
        headers=owner,
        json={"revision": first["revision"], "reason": "Recount"},
    ).json()
    close(client, base, owner, reopened, "90", "Recounted")
    second = client.get(base + f"/days/{second['id']}", headers=owner).json()
    assert second["opening_cash"] == "100.00"  # a closed day's numbers are never rewritten
    assert second["opening_mismatch"] == {"date": first["date"], "actual_closing_cash": "90.00"}

    # Reopen the next day and set its opening deliberately: the flag clears.
    second = client.post(
        base + f"/days/{second['id']}/reopen",
        headers=owner,
        json={"revision": second["revision"], "reason": "Fix"},
    ).json()
    second = client.patch(
        base + f"/days/{second['id']}/opening",
        headers=owner,
        json={"revision": second["revision"], "opening_cash": "90", "reason": "Matches recount"},
    ).json()
    assert not second.get("opening_mismatch")


def test_two_devices_can_add_entries_to_the_same_day(client, setup_shop):
    owner = setup_shop[0]
    base = root(setup_shop)
    day = create(client, setup_shop, "0")
    add(client, base, owner, day, "CASH_SALE", "10", key="device-one-sale")
    # The second phone still holds the original revision.
    after = add(client, base, owner, day, "CASH_SALE", "20", key="device-two-sale")
    assert after["expected_closing_cash"] == "30.00"
    assert len(after["transactions"]) == 2
    # A retry of the same entry is still recognised and not added twice.
    again = add(client, base, owner, day, "CASH_SALE", "20", key="device-two-sale")
    assert len(again["transactions"]) == 2
