from __future__ import annotations

import hashlib
import hmac
import json
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from redis.exceptions import RedisError

from app.config import Store, settings, stores

TEST_APP_SECRET = "test_whatsapp_app_secret_123456"
TEST_VERIFY_TOKEN = "test_verify_token_7890"
TEST_PHONE_ID = "100200300400"
TEST_PHONE_ID_NO_COD = "100200300401"
TEST_STORE_ID = "11111111-1111-4111-8111-111111111111"
TEST_STORE_ID_NO_COD = "22222222-2222-4222-8222-222222222222"
TEST_BULK_TOKEN = "bulk_api_secret_token_abc"
TEST_BULK_TOKEN_NO_COD = "bulk_api_secret_token_nocod"
TEST_SENDER = "919876543210"

DEFAULT_STORES_DICT: dict[str, dict[str, Any]] = {
    TEST_PHONE_ID: {
        "store_id": TEST_STORE_ID,
        "shop_domain": "test-store.myshopify.com",
        "shopify_token": "shpat_test_secret_token",
        "whatsapp_token": "wa_test_access_token",
        "bulk_api_token": TEST_BULK_TOKEN,
        "locale": "hi-IN",
        "cod_template": "cod_verify_v1",
        "cod_template_language": "hi",
        "cod_gateways": ["Cash on Delivery (COD)", "COD"],
    },
    TEST_PHONE_ID_NO_COD: {
        "store_id": TEST_STORE_ID_NO_COD,
        "shop_domain": "nocod-store.myshopify.com",
        "shopify_token": "shpat_nocod_secret_token",
        "whatsapp_token": "wa_nocod_access_token",
        "bulk_api_token": TEST_BULK_TOKEN_NO_COD,
        "locale": "en-IN",
        "cod_template": None,
        "cod_template_language": "en",
        "cod_gateways": ["Cash on Delivery (COD)"],
    },
}


def sign_whatsapp_payload(body: bytes | str, secret: str = TEST_APP_SECRET) -> str:
    raw = body.encode("utf-8") if isinstance(body, str) else body
    digest = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


class FakeRedis:
    """In-memory async Redis / ArqRedis stand-in for deterministic tests."""

    def __init__(self) -> None:
        self.data: dict[str, bytes | str] = {}
        self.ttls: dict[str, int | None] = {}
        self.jobs: list[dict[str, Any]] = []
        self._job_ids: set[str] = set()
        self.closed: bool = False
        self.fail_ping: bool = False
        self.fail_enqueue: bool = False

    async def ping(self) -> bool:
        if self.fail_ping:
            raise RedisError("redis connection refused")
        return True

    async def get(self, key: str) -> bytes | str | None:
        return self.data.get(key)

    async def set(
        self,
        key: str,
        value: bytes | str,
        *,
        nx: bool = False,
        ex: int | None = None,
    ) -> bool | None:
        if nx and key in self.data:
            return None
        self.data[key] = value
        self.ttls[key] = ex
        return True

    async def exists(self, key: str) -> int:
        return 1 if key in self.data else 0

    async def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self.data:
                del self.data[key]
                self.ttls.pop(key, None)
                removed += 1
        return removed

    async def enqueue_job(
        self,
        function: str,
        *args: Any,
        _job_id: str | None = None,
        _queue_name: str | None = None,
        _expires: int | None = None,
        **kwargs: Any,
    ) -> dict[str, Any] | None:
        if self.fail_enqueue:
            raise RedisError("redis enqueue failed")
        if _job_id is not None and _job_id in self._job_ids:
            return None
        if _job_id is not None:
            self._job_ids.add(_job_id)
        record = {
            "function": function,
            "args": args,
            "kwargs": kwargs,
            "job_id": _job_id,
            "queue_name": _queue_name,
            "expires": _expires,
        }
        self.jobs.append(record)
        return record

    async def aclose(self) -> None:
        self.closed = True


class FakeRepo:
    """In-memory async Repository stand-in modeling Postgres constraints and idempotency."""

    def __init__(self) -> None:
        self.faq_result: tuple[str, float, float | None] | None = None
        self.faq_bucket_result: list[tuple[str, list[float]]] | None = []
        self.faq_calls: list[tuple[UUID, str, str, list[float], str]] = []
        self.faq_bucket_calls: list[tuple[UUID, str, str, str]] = []
        self.handoffs: list[tuple[UUID, str, str, str]] = []
        self._actions_by_key: dict[tuple[UUID, str, str, str | None], dict[str, Any]] = {}
        self._actions_by_token: dict[tuple[UUID, str], dict[str, Any]] = {}
        self.claim_calls: list[tuple[UUID, str, str, str, str | None]] = []
        self.finish_calls: list[tuple[UUID, str, str]] = []

    async def faq(
        self, store_id: UUID, locale: str, topic: str, vector: list[float], model: str
    ) -> tuple[str, float, float | None] | None:
        self.faq_calls.append((store_id, locale, topic, vector, model))
        return self.faq_result

    async def faq_bucket(
        self, store_id: UUID, locale: str, topic: str, model: str
    ) -> list[tuple[str, list[float]]] | None:
        self.faq_bucket_calls.append((store_id, locale, topic, model))
        return self.faq_bucket_result

    async def handoff(self, store_id: UUID, event: str, sender: str, reason: str) -> None:
        self.handoffs.append((store_id, event, sender, reason))

    async def claim_action(
        self, store_id: UUID, token: str, kind: str, order_id: str, line_id: str | None
    ) -> str:
        self.claim_calls.append((store_id, token, kind, order_id, line_id))
        unique_key = (store_id, kind, order_id, line_id)
        token_key = (store_id, token)
        if unique_key not in self._actions_by_key and token_key not in self._actions_by_token:
            row = {
                "store_id": store_id,
                "token": token,
                "kind": kind,
                "order_id": order_id,
                "line_id": line_id,
                "provider_id": None,
            }
            self._actions_by_key[unique_key] = row
            self._actions_by_token[token_key] = row
            return "claimed"
        existing = self._actions_by_key.get(unique_key)
        return "done" if existing and existing["provider_id"] else "review"

    async def finish_action(self, store_id: UUID, token: str, provider_id: str) -> None:
        self.finish_calls.append((store_id, token, provider_id))
        row = self._actions_by_token.get((store_id, token))
        if row is not None:
            row["provider_id"] = provider_id


class _FakeGeminiModels:
    def __init__(self, parent: FakeGeminiClient) -> None:
        self._parent = parent

    async def generate_content_stream(
        self, *, model: str, contents: str, config: Any
    ) -> AsyncIterator[SimpleNamespace]:
        self._parent.classify_calls.append({"model": model, "contents": contents, "config": config})
        if self._parent.classify_error is not None:
            raise self._parent.classify_error
        payload = self._parent.next_intent_payload()
        raw = payload if isinstance(payload, str) else json.dumps({"intent": payload}, ensure_ascii=False)
        mid = max(1, len(raw) // 2)

        async def _stream() -> AsyncIterator[SimpleNamespace]:
            yield SimpleNamespace(text=raw[:mid])
            if raw[mid:]:
                yield SimpleNamespace(text=raw[mid:])

        return _stream()

    async def embed_content(
        self, *, model: str, contents: str, config: Any
    ) -> SimpleNamespace:
        self._parent.embed_calls.append({"model": model, "contents": contents, "config": config})
        if self._parent.embed_error is not None:
            raise self._parent.embed_error
        vector = self._parent.embedding_vector
        if vector is None:
            return SimpleNamespace(embeddings=[])
        return SimpleNamespace(embeddings=[SimpleNamespace(values=vector)])


class FakeGeminiClient:
    """Async Gemini client stand-in supporting streaming intent classification and embeddings."""

    def __init__(
        self,
        intent_payload: dict[str, Any] | str | None = None,
        embedding_vector: list[float] | None = None,
    ) -> None:
        self._queue: list[dict[str, Any] | str] = []
        if intent_payload is not None:
            self._queue.append(intent_payload)
        self.default_intent: dict[str, Any] = {
            "kind": "escalate_to_human",
            "locale": "hi-IN",
            "ambiguous": False,
        }
        self.embedding_vector: list[float] | None = (
            embedding_vector if embedding_vector is not None else [1.0] + [0.0] * 767
        )
        self.classify_error: Exception | None = None
        self.embed_error: Exception | None = None
        self.classify_calls: list[dict[str, Any]] = []
        self.embed_calls: list[dict[str, Any]] = []
        self.models = _FakeGeminiModels(self)
        self.closed = False

    def enqueue_intent(self, payload: dict[str, Any] | str) -> None:
        self._queue.append(payload)

    def next_intent_payload(self) -> dict[str, Any] | str:
        if self._queue:
            return self._queue.pop(0)
        return self.default_intent

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture(autouse=True)
def _clean_settings_env(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Clear lru_cache on settings/stores and set deterministic test env vars."""
    settings.cache_clear()
    stores.cache_clear()

    monkeypatch.setenv("WHATSAPP_APP_SECRET", TEST_APP_SECRET)
    monkeypatch.setenv("WHATSAPP_VERIFY_TOKEN", TEST_VERIFY_TOKEN)
    monkeypatch.setenv("STORES_JSON", json.dumps(DEFAULT_STORES_DICT))
    monkeypatch.setenv("GEMINI_API_KEY", "test_gemini_key")
    monkeypatch.setenv("SARVAM_API_KEY", "test_sarvam_key")
    monkeypatch.setenv("ASR_PROVIDER", "sarvam")
    monkeypatch.setenv("TTS_PROVIDER", "sarvam")
    monkeypatch.setenv("ASR_MIN_CONFIDENCE", "0.8")
    monkeypatch.setenv("FAQ_MIN_SIMILARITY", "0.88")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "")

    yield

    settings.cache_clear()
    stores.cache_clear()


@pytest.fixture
def fake_redis() -> FakeRedis:
    return FakeRedis()


@pytest.fixture
def fake_repo() -> FakeRepo:
    return FakeRepo()


@pytest.fixture
def fake_gemini() -> FakeGeminiClient:
    return FakeGeminiClient()


@pytest.fixture
def test_store() -> Store:
    return stores()[TEST_PHONE_ID]
