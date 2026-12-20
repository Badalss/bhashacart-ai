from __future__ import annotations

import hashlib
import json

import httpx
import pytest
import pytest_asyncio

from app.config import BULK_QUEUE, HIGH_QUEUE
from app.main import MAX_WEBHOOK_BYTES, app
from tests.conftest import (
    TEST_APP_SECRET,
    TEST_BULK_TOKEN,
    TEST_BULK_TOKEN_NO_COD,
    TEST_PHONE_ID,
    TEST_PHONE_ID_NO_COD,
    TEST_SENDER,
    TEST_VERIFY_TOKEN,
    FakeRedis,
    sign_whatsapp_payload,
)


def _webhook_bytes(
    messages: list[dict],
    *,
    phone_id: str = TEST_PHONE_ID,
    field: str = "messages",
) -> bytes:
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "field": field,
                        "value": {
                            "metadata": {"phone_number_id": phone_id},
                            "messages": messages,
                        },
                    }
                ]
            }
        ],
    }
    return json.dumps(payload).encode("utf-8")


@pytest_asyncio.fixture
async def api_client(fake_redis: FakeRedis):
    app.state.redis = fake_redis
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest.mark.asyncio
async def test_healthz_returns_ok(api_client: httpx.AsyncClient) -> None:
    response = await api_client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_readyz_succeeds_when_redis_pings(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    fake_redis.fail_ping = False
    response = await api_client.get("/readyz")
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}


@pytest.mark.asyncio
async def test_readyz_returns_503_on_redis_error(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    fake_redis.fail_ping = True
    response = await api_client.get("/readyz")
    assert response.status_code == 503


@pytest.mark.asyncio
async def test_webhook_verify_valid_subscribe(api_client: httpx.AsyncClient) -> None:
    response = await api_client.get(
        "/webhooks/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": TEST_VERIFY_TOKEN,
            "hub.challenge": "9876543210",
        },
    )
    assert response.status_code == 200
    assert response.text == "9876543210"
    assert "text/plain" in response.headers["content-type"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("mode", "token"),
    [
        ("subscribe", "wrong_token"),
        ("unsubscribe", TEST_VERIFY_TOKEN),
    ],
)
async def test_webhook_verify_rejects_bad_mode_or_token(
    api_client: httpx.AsyncClient, mode: str, token: str
) -> None:
    response = await api_client.get(
        "/webhooks/whatsapp",
        params={
            "hub.mode": mode,
            "hub.verify_token": token,
            "hub.challenge": "123456",
        },
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_webhook_verify_rejects_non_numeric_challenge(api_client: httpx.AsyncClient) -> None:
    response = await api_client.get(
        "/webhooks/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": TEST_VERIFY_TOKEN,
            "hub.challenge": "<script>alert(1)</script>",
        },
    )
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("sig_header", [{}, {"X-Hub-Signature-256": "sha256=deadbeef"}])
async def test_post_webhook_missing_or_bad_signature_returns_401(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis, sig_header: dict[str, str]
) -> None:
    body = _webhook_bytes(
        [{"id": "wamid.1", "from": TEST_SENDER, "type": "text", "text": {"body": "hi"}}]
    )
    response = await api_client.post("/webhooks/whatsapp", content=body, headers=sig_header)
    assert response.status_code == 401
    assert fake_redis.jobs == []


@pytest.mark.asyncio
async def test_post_webhook_oversized_payload_returns_413(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    body = b"x" * (MAX_WEBHOOK_BYTES + 1)
    response = await api_client.post(
        "/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": sign_whatsapp_payload(body, TEST_APP_SECRET)},
    )
    assert response.status_code == 413
    assert fake_redis.jobs == []


@pytest.mark.asyncio
async def test_post_webhook_malformed_json_returns_400(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    body = b"{not-valid-json"
    response = await api_client.post(
        "/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": sign_whatsapp_payload(body, TEST_APP_SECRET)},
    )
    assert response.status_code == 400
    assert fake_redis.jobs == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "message",
    [
        {"id": "wamid.text.1", "from": TEST_SENDER, "type": "text", "text": {"body": "Order #1042"}},
        {"id": "wamid.audio.1", "from": TEST_SENDER, "type": "audio", "audio": {"id": "777888999"}},
        {
            "id": "wamid.int.1",
            "from": TEST_SENDER,
            "type": "interactive",
            "interactive": {"type": "button_reply", "button_reply": {"id": "support"}},
        },
        {
            "id": "wamid.btn.1",
            "from": TEST_SENDER,
            "type": "button",
            "button": {"payload": "apply:" + "b" * 32},
        },
    ],
)
async def test_post_webhook_valid_messages_enqueue_and_deduplicate(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis, message: dict
) -> None:
    body = _webhook_bytes([message])
    headers = {"X-Hub-Signature-256": sign_whatsapp_payload(body, TEST_APP_SECRET)}

    first = await api_client.post("/webhooks/whatsapp", content=body, headers=headers)
    assert first.status_code == 200
    assert len(fake_redis.jobs) == 1

    dedup_key = f"wa:dedup:{TEST_PHONE_ID}:{message['id']}"
    expected_job_id = hashlib.sha256(dedup_key.encode()).hexdigest()

    job = fake_redis.jobs[0]
    assert job["function"] == "process_live"
    assert job["queue_name"] == HIGH_QUEUE
    assert job["job_id"] == expected_job_id
    assert job["args"][0] == TEST_PHONE_ID
    assert await fake_redis.exists(dedup_key) == 1

    # Redelivering exact same message must deduplicate and NOT enqueue a second job
    second = await api_client.post("/webhooks/whatsapp", content=body, headers=headers)
    assert second.status_code == 200
    assert len(fake_redis.jobs) == 1


@pytest.mark.asyncio
async def test_post_webhook_ignores_unknown_phone_or_non_messages_field(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    msg = {"id": "wamid.ignore.1", "from": TEST_SENDER, "type": "text", "text": {"body": "hello"}}

    for body in (
        _webhook_bytes([msg], phone_id="999999999999"),
        _webhook_bytes([msg], field="account_update"),
    ):
        headers = {"X-Hub-Signature-256": sign_whatsapp_payload(body, TEST_APP_SECRET)}
        response = await api_client.post("/webhooks/whatsapp", content=body, headers=headers)
        assert response.status_code == 200
    assert fake_redis.jobs == []


@pytest.mark.asyncio
async def test_post_webhook_returns_503_on_redis_failure(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    fake_redis.fail_enqueue = True
    body = _webhook_bytes(
        [{"id": "wamid.err.1", "from": TEST_SENDER, "type": "text", "text": {"body": "hi"}}]
    )
    headers = {"X-Hub-Signature-256": sign_whatsapp_payload(body, TEST_APP_SECRET)}
    response = await api_client.post("/webhooks/whatsapp", content=body, headers=headers)
    assert response.status_code == 503


@pytest.mark.asyncio
async def test_internal_cod_invalid_bearer_returns_401(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    payload = {
        "campaign_id": "camp_1",
        "order_name": "#1042",
        "recipient": TEST_SENDER,
        "opted_in": True,
    }
    response = await api_client.post(
        f"/internal/cod/{TEST_PHONE_ID}",
        json=payload,
        headers={"Authorization": "Bearer wrong-token"},
    )
    assert response.status_code == 401
    assert fake_redis.jobs == []


@pytest.mark.asyncio
async def test_internal_cod_missing_template_returns_409(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    payload = {
        "campaign_id": "camp_1",
        "order_name": "#1042",
        "recipient": TEST_SENDER,
        "opted_in": True,
    }
    response = await api_client.post(
        f"/internal/cod/{TEST_PHONE_ID_NO_COD}",
        json=payload,
        headers={"Authorization": f"Bearer {TEST_BULK_TOKEN_NO_COD}"},
    )
    assert response.status_code == 409
    assert fake_redis.jobs == []


@pytest.mark.asyncio
async def test_internal_cod_enqueues_and_deduplicates(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    headers = {"Authorization": f"Bearer {TEST_BULK_TOKEN}"}
    payload = {
        "campaign_id": "diwali_01",
        "order_name": "#BC-1042",
        "recipient": TEST_SENDER,
        "opted_in": True,
    }

    first = await api_client.post(f"/internal/cod/{TEST_PHONE_ID}", json=payload, headers=headers)
    assert first.status_code == 202
    assert first.json() == {"status": "accepted"}
    assert len(fake_redis.jobs) == 1

    dedup_key = f"cod:dedup:{TEST_PHONE_ID}:diwali_01:bc-1042"
    expected_job_id = hashlib.sha256(dedup_key.encode()).hexdigest()

    job = fake_redis.jobs[0]
    assert job["function"] == "process_bulk"
    assert job["queue_name"] == BULK_QUEUE
    assert job["job_id"] == expected_job_id
    assert await fake_redis.exists(dedup_key) == 1

    # Redelivery without '#' and different casing hits exact same dedup key
    dup_payload = {**payload, "order_name": "bc-1042"}
    second = await api_client.post(
        f"/internal/cod/{TEST_PHONE_ID}", json=dup_payload, headers=headers
    )
    assert second.status_code == 202
    assert len(fake_redis.jobs) == 1


@pytest.mark.asyncio
async def test_internal_cod_rejects_opted_in_false(
    api_client: httpx.AsyncClient, fake_redis: FakeRedis
) -> None:
    headers = {"Authorization": f"Bearer {TEST_BULK_TOKEN}"}
    payload = {
        "campaign_id": "diwali_01",
        "order_name": "#1042",
        "recipient": TEST_SENDER,
        "opted_in": False,
    }
    response = await api_client.post(
        f"/internal/cod/{TEST_PHONE_ID}", json=payload, headers=headers
    )
    assert response.status_code == 422
    assert fake_redis.jobs == []
