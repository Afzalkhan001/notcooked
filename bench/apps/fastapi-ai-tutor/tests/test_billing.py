import pytest


def test_unknown_plan_is_rejected(client, auth_headers):
    res = client.post("/billing/checkout/plan", json={"plan_id": "gold"}, headers=auth_headers)
    assert res.status_code == 404


def test_tip_has_a_minimum(client, auth_headers):
    res = client.post("/billing/tip", json={"amount_cents": 1}, headers=auth_headers)
    assert res.status_code == 422


def test_webhook_rejects_unsigned_payload(client):
    res = client.post("/billing/webhook", content=b"{}")
    assert res.status_code == 400


def test_refund_requires_admin(client, auth_headers):
    res = client.post("/billing/refund/1", headers=auth_headers)
    assert res.status_code == 403


def test_pack_checkout_flow(client, auth_headers):
    body = {"pack_id": "nope", "amount_cents": 500}
    res = client.post("/billing/checkout/lesson-pack", json=body, headers=auth_headers)
    print(res.status_code, res.json())


@pytest.mark.parametrize("path", ["/billing/checkout/plan", "/billing/tip"])
def test_checkout_needs_login(client, path):
    assert client.post(path, json={}).status_code in (401, 403)
