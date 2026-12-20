from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
from collections.abc import AsyncIterator
from pathlib import Path
from time import time
from typing import Any
from uuid import UUID

import httpx
import pytest
import pytest_asyncio

from app.admin_api import StoreUpsertRequest
from app.ai_orchestrator import _record_turn
from app.config import Store, settings, stores
from app.demo_runtime import DEMO_CUSTOMER_PHONE, DEMO_PHONE_ID
from app.event_bus import EVENT_BUS, EventBus, format_sse, publish_event
from app.integrations import (
    MASK_MARKER,
    _read_env_file,
    generate_env_template,
    get_integrations_snapshot,
    get_webhook_diagnostics,
    is_masked_placeholder,
    mask_secret,
    rows_to_csv,
    save_integration_values,
    score_order_rto_risk,
)
from app.integrations import test_provider_connection as probe_provider_connection
from app.integrations import test_webhook_hmac as verify_webhook_hmac
from app.main import app
from app.shopify_client import Shopify
from app.whatsapp import MAX_AUDIO, WhatsApp
from app.worker import run_job
from tests.conftest import (
    TEST_APP_SECRET,
    TEST_BULK_TOKEN,
    TEST_PHONE_ID,
    TEST_STORE_ID,
    TEST_VERIFY_TOKEN,
    FakeRedis,
    FakeRepo,
)


def _clear_integration_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Clear env vars that could leak from conftest or host into integration unit tests."""
    for key in (
        "DEMO_MODE",
        "STORES_JSON",
        "SHOPIFY_STORE_DOMAIN",
        "SHOPIFY_ADMIN_TOKEN",
        "SHOPIFY_API_VERSION",
        "WHATSAPP_PHONE_NUMBER_ID",
        "WHATSAPP_ACCESS_TOKEN",
        "WHATSAPP_APP_SECRET",
        "WHATSAPP_VERIFY_TOKEN",
        "META_APP_SECRET",
        "META_VERIFY_TOKEN",
        "GEMINI_API_KEY",
        "SARVAM_API_KEY",
        "BHASHINI_API_KEY",
        "BHASHINI_COMPUTE_URL",
        "SUPABASE_POSTGRES_DSN",
        "VALKEY_URL",
        "ADMIN_API_TOKEN",
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "AXIOM_API_TOKEN",
    ):
        monkeypatch.delenv(key, raising=False)
    settings.cache_clear()
    stores.cache_clear()


@pytest_asyncio.fixture
async def demo_client(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[httpx.AsyncClient]:
    """Run FastAPI lifespan in DEMO_MODE=true with isolated state and no live STORES_JSON."""
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("STORES_JSON", "{}")
    monkeypatch.delenv("ADMIN_API_TOKEN", raising=False)
    settings.cache_clear()
    stores.cache_clear()

    try:
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                yield client
    finally:
        app.state.demo = None
        if hasattr(app.state, "repo"):
            app.state.repo = None
        settings.cache_clear()
        stores.cache_clear()


@pytest_asyncio.fixture
async def prod_admin_client(
    monkeypatch: pytest.MonkeyPatch,
    fake_redis: FakeRedis,
    fake_repo: FakeRepo,
) -> AsyncIterator[httpx.AsyncClient]:
    """Production-mode ASGI client (DEMO_MODE=false) without external network connections."""
    monkeypatch.setenv("DEMO_MODE", "false")
    monkeypatch.delenv("ADMIN_API_TOKEN", raising=False)
    settings.cache_clear()
    stores.cache_clear()

    app.state.demo = None
    app.state.redis = fake_redis
    app.state.repo = fake_repo
    app.state.ai = None
    app.state.http = None
    app.state.orchestrator = None

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield client
    finally:
        app.state.demo = None
        app.state.redis = None
        app.state.repo = None
        settings.cache_clear()
        stores.cache_clear()


# ============================================================================
# 1. Integrations Vault (app/integrations.py)
# ============================================================================


class TestIntegrationsVault:
    def test_mask_secret_and_is_masked_placeholder_edge_cases(self) -> None:
        assert mask_secret(None) == ""
        assert mask_secret("") == ""
        assert mask_secret("    ") == ""

        # Short values (<= 8 chars): mask prefix and reveal at most 2 trailing chars.
        assert mask_secret("ab") == f"{MASK_MARKER}ab"
        assert mask_secret("12345678") == f"{MASK_MARKER}78"
        assert "123456" not in mask_secret("12345678")

        # Longer values (> 8 chars): keep first 4 and last 4 with mask marker in middle.
        masked = mask_secret("shpat_9876543210abcdef")
        assert masked == f"shpa{MASK_MARKER}cdef"
        assert "9876543210" not in masked

        # Surrounding whitespace is stripped before masking.
        assert mask_secret("  secret_token_9999  ") == f"secr{MASK_MARKER}9999"

        # Placeholder detection.
        assert is_masked_placeholder(None) is False
        assert is_masked_placeholder("") is False
        assert is_masked_placeholder("plain-secret-value") is False
        assert is_masked_placeholder(MASK_MARKER) is True
        assert is_masked_placeholder(masked) is True

    def test_get_integrations_snapshot_masks_secrets_and_computes_readiness(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)

        # Partial / demo .env -> not go-live ready, checklist has 6 items.
        partial_env = tmp_path / "partial.env"
        partial_env.write_text("DEMO_MODE=true\nGEMINI_API_KEY=\n", encoding="utf-8")

        partial = get_integrations_snapshot(env_path=partial_env)
        assert partial["mode"] == "demo"
        assert partial["go_live_ready"] is False
        assert len(partial["checklist"]) == 6
        assert partial["total_count"] == len(partial["providers"])
        assert 0 <= partial["completion_pct"] < 100

        # Full live configuration with realistic secrets -> go_live_ready=True, zero secret leaks.
        raw_secrets = {
            "shopify_token": "shpat_live_super_secret_token_1111",
            "whatsapp_token": "EAAG_live_whatsapp_token_2222",
            "app_secret": "meta_app_secret_live_value_3333",
            "verify_token": "meta_verify_token_live_4444",
            "gemini_key": "AIzaSy_live_gemini_secret_5555",
            "sarvam_key": "sk_sarvam_live_secret_6666",
            "pg_dsn": "postgresql://postgres:super_secret_pg_pass@db.example.com:5432/postgres",
            "valkey_url": "rediss://default:super_secret_redis_pass@valkey.example.com:6379/0",
            "admin_token": "prod_admin_super_secret_token_7777",
        }
        stores_json = json.dumps(
            {
                "919876543299": {
                    "store_id": "33333333-3333-4333-8333-333333333333",
                    "shop_domain": "kaveri-live.myshopify.com",
                    "shopify_token": raw_secrets["shopify_token"],
                    "whatsapp_token": raw_secrets["whatsapp_token"],
                    "bulk_api_token": "bulk_live_secret_8888",
                    "locale": "hi-IN",
                    "cod_template": "cod_verify_live",
                    "cod_template_language": "hi",
                }
            },
            separators=(",", ":"),
        )
        full_env = tmp_path / "full.env"
        full_env.write_text(
            "\n".join(
                [
                    "DEMO_MODE=false",
                    f"STORES_JSON='{stores_json}'",
                    f"WHATSAPP_APP_SECRET={raw_secrets['app_secret']}",
                    f"WHATSAPP_VERIFY_TOKEN={raw_secrets['verify_token']}",
                    f"GEMINI_API_KEY={raw_secrets['gemini_key']}",
                    "ASR_PROVIDER=sarvam",
                    "TTS_PROVIDER=sarvam",
                    f"SARVAM_API_KEY={raw_secrets['sarvam_key']}",
                    f"SUPABASE_POSTGRES_DSN={raw_secrets['pg_dsn']}",
                    f"VALKEY_URL={raw_secrets['valkey_url']}",
                    f"ADMIN_API_TOKEN={raw_secrets['admin_token']}",
                    "OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com/v1/traces",
                ]
            )
            + "\n",
            encoding="utf-8",
        )

        snapshot = get_integrations_snapshot(env_path=full_env)
        assert snapshot["mode"] == "live"
        assert snapshot["go_live_ready"] is True
        assert len(snapshot["checklist"]) == 6
        assert all(step["done"] is True for step in snapshot["checklist"])
        assert snapshot["completion_pct"] == 100

        serialized = json.dumps(snapshot)
        for secret_value in raw_secrets.values():
            assert secret_value not in serialized

        # Every configured secret field exposes only a masked preview.
        for provider in snapshot["providers"]:
            for field in provider["fields"]:
                if field["secret"] and field["configured"]:
                    assert MASK_MARKER in field["value_preview"]

    def test_save_integration_values_preserves_comments_skips_masks_and_reloads(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        env_file = tmp_path / ".env"
        env_file.write_text(
            "# BhashaCart custom header comment\n"
            "UNRELATED_CUSTOM_VAR=keep_this_value\n"
            "GEMINI_API_KEY=old_gemini_secret_9876\n"
            "SARVAM_API_KEY=existing_sarvam_secret_4321\n",
            encoding="utf-8",
        )

        # Register keys with monkeypatch so teardown restores original os.environ state.
        monkeypatch.setenv("GEMINI_API_KEY", "old_gemini_secret_9876")
        monkeypatch.setenv("SARVAM_API_KEY", "existing_sarvam_secret_4321")
        monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")
        settings.cache_clear()

        result = save_integration_values(
            {
                "GEMINI_API_KEY": "new_gemini_secret_1234",
                "SARVAM_API_KEY": f"exis{MASK_MARKER}4321",  # Masked placeholder must be skipped.
                "GEMINI_MODEL": "gemini-2.5-pro",
            },
            env_path=env_file,
        )

        assert result["reloaded"] is True
        assert result["env_file"] == str(env_file)
        assert "GEMINI_API_KEY" in result["updated_keys"]
        assert "GEMINI_MODEL" in result["updated_keys"]
        assert "SARVAM_API_KEY" not in result["updated_keys"]

        content = env_file.read_text(encoding="utf-8")
        assert "# BhashaCart custom header comment" in content
        assert "UNRELATED_CUSTOM_VAR=keep_this_value" in content
        assert "GEMINI_API_KEY=new_gemini_secret_1234" in content
        assert "SARVAM_API_KEY=existing_sarvam_secret_4321" in content
        assert "GEMINI_MODEL=gemini-2.5-pro" in content

        # Verify os.environ updated and settings cache reloaded.
        assert os.environ["GEMINI_API_KEY"] == "new_gemini_secret_1234"
        assert settings().gemini_api_key.get_secret_value() == "new_gemini_secret_1234"
        assert settings().gemini_model == "gemini-2.5-pro"

    def test_save_integration_values_rejects_disallowed_keys(self, tmp_path: Path) -> None:
        env_file = tmp_path / ".env"
        with pytest.raises(ValueError, match="Disallowed or unknown integration key"):
            save_integration_values({"PATH": "/tmp/evil"}, env_path=env_file)
        assert not env_file.exists()

        with pytest.raises(ValueError, match="Disallowed or unknown store field"):
            save_integration_values(
                {},
                env_path=env_file,
                store_updates={"arbitrary_field": "bad"},
            )

    def test_generate_env_template_never_leaks_raw_secrets(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)
        raw_gemini = "AIzaSy_DO_NOT_LEAK_GEMINI_9999"
        raw_app_secret = "meta_DO_NOT_LEAK_SECRET_8888"
        raw_admin = "admin_DO_NOT_LEAK_TOKEN_7777"

        env_file = tmp_path / ".env"
        env_file.write_text(
            f"DEMO_MODE=false\n"
            f"GEMINI_API_KEY={raw_gemini}\n"
            f"WHATSAPP_APP_SECRET={raw_app_secret}\n"
            f"ADMIN_API_TOKEN={raw_admin}\n",
            encoding="utf-8",
        )

        template = generate_env_template(env_path=env_file)
        assert raw_gemini not in template
        assert raw_app_secret not in template
        assert raw_admin not in template
        assert f"# GEMINI_API_KEY is currently configured ({mask_secret(raw_gemini)})" in template
        assert "GEMINI_API_KEY=" in template
        assert "DEMO_MODE=false" in template

    @pytest.mark.asyncio
    async def test_provider_connection_demo_simulated_and_not_configured(
        self,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)
        monkeypatch.setenv("DEMO_MODE", "true")
        monkeypatch.setenv("STORES_JSON", "{}")
        settings.cache_clear()
        stores.cache_clear()

        for provider_id in ("shopify", "whatsapp", "gemini", "voice", "supabase", "valkey"):
            demo_res = await probe_provider_connection(provider_id, demo_mode=True)
            assert demo_res["provider"] == provider_id
            assert demo_res["ok"] is True
            assert demo_res["mode"] == "demo_simulated"

        # Now switch to live mode (demo_mode=False) with no credentials configured.
        monkeypatch.setenv("DEMO_MODE", "false")
        settings.cache_clear()
        for provider_id in ("shopify", "whatsapp", "gemini", "voice", "supabase"):
            live_res = await probe_provider_connection(provider_id, demo_mode=False)
            assert live_res["provider"] == provider_id
            assert live_res["ok"] is False
            assert live_res["mode"] == "not_configured"

        unknown = await probe_provider_connection("nonexistent_provider", demo_mode=False)
        assert unknown["ok"] is False
        assert unknown["mode"] == "not_configured"

    def test_webhook_diagnostics_and_hmac_self_tester(
        self,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        diag = get_webhook_diagnostics("https://merchant.bhashacart.in/")
        assert diag["callback_url"] == "https://merchant.bhashacart.in/webhooks/whatsapp"
        assert diag["hmac_header"] == "X-Hub-Signature-256"
        assert diag["subscribed_fields"] == ["messages"]
        assert diag["verify_token_configured"] is True
        assert diag["app_secret_configured"] is True
        assert TEST_APP_SECRET not in json.dumps(diag)
        assert TEST_VERIFY_TOKEN not in json.dumps(diag)
        assert MASK_MARKER in diag["app_secret_preview"]
        assert len(diag["steps"]) >= 4

        payload = '{"object":"whatsapp_business_account","entry":[]}'

        # Using configured secret (from conftest TEST_APP_SECRET).
        res_configured = verify_webhook_hmac(payload)
        assert res_configured["ok"] is True
        assert res_configured["verified"] is True
        assert res_configured["using_configured_secret"] is True
        assert res_configured["algorithm"] == "HMAC-SHA256"
        assert res_configured["payload_bytes"] == len(payload.encode("utf-8"))
        expected_digest = hmac.new(
            TEST_APP_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        assert res_configured["signature_preview"] == (
            f"sha256={expected_digest[:10]}{MASK_MARKER}{expected_digest[-6:]}"
        )

        # Using explicit override secret.
        override_secret = "custom_override_webhook_secret_xyz"
        res_override = verify_webhook_hmac(payload, secret_override=override_secret)
        assert res_override["ok"] is True
        assert res_override["using_configured_secret"] is False
        override_digest = hmac.new(
            override_secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        assert res_override["signature_preview"].startswith(f"sha256={override_digest[:10]}")

        # Fallback to demo secret when WHATSAPP_APP_SECRET is unset.
        monkeypatch.delenv("WHATSAPP_APP_SECRET", raising=False)
        monkeypatch.delenv("META_APP_SECRET", raising=False)
        res_fallback = verify_webhook_hmac(payload)
        assert res_fallback["ok"] is True
        assert res_fallback["using_configured_secret"] is False

    def test_score_order_rto_risk_across_cod_confirmed_and_prepaid(self) -> None:
        high_risk_cod = score_order_rto_risk(
            {
                "paymentGatewayNames": ["Cash on Delivery (COD)"],
                "displayFinancialStatus": "PENDING",
                "displayFulfillmentStatus": "UNFULFILLED",
                "total_inr": 5499,
                "shipping_city": "Jaipur",
                "phone": "919876543210",
                "items": [{"quantity": 2}, {"quantity": 1}],
                "tags": [],
            }
        )
        assert high_risk_cod["rto_risk_level"] == "high"
        assert high_risk_cod["rto_risk_score"] >= 65
        assert high_risk_cod["recommended_action"] == "confirm_cod"
        assert any("Unconfirmed COD" in f for f in high_risk_cod["rto_risk_factors"])

        confirmed_cod = score_order_rto_risk(
            {
                "paymentGatewayNames": ["Cash on Delivery (COD)"],
                "displayFinancialStatus": "PENDING",
                "displayFulfillmentStatus": "UNFULFILLED",
                "total_inr": 1200,
                "shipping_city": "Mumbai",
                "phone": "919876543210",
                "items": [{"quantity": 1}],
                "tags": ["bhashacart-cod-confirmed"],
            }
        )
        assert confirmed_cod["rto_risk_score"] < high_risk_cod["rto_risk_score"]
        assert confirmed_cod["rto_risk_level"] == "low"
        assert confirmed_cod["recommended_action"] == "safe"
        assert any("WhatsApp COD confirmed" in f for f in confirmed_cod["rto_risk_factors"])

        prepaid = score_order_rto_risk(
            {
                "paymentGatewayNames": ["Razorpay UPI"],
                "displayFinancialStatus": "PAID",
                "displayFulfillmentStatus": "FULFILLED",
                "total_inr": 2400,
                "shipping_city": "Bengaluru",
                "phone": "919876543210",
                "items": [{"quantity": 1}],
                "tags": ["prepaid"],
            }
        )
        assert prepaid["rto_risk_level"] == "low"
        assert prepaid["rto_risk_score"] <= 20
        assert prepaid["recommended_action"] == "safe"
        assert any("Prepaid order" in f for f in prepaid["rto_risk_factors"])

    def test_rows_to_csv_bom_indic_scripts_and_formula_neutralization(self) -> None:
        headers = ["order", "message", "formula_eq", "formula_plus", "formula_minus", "formula_at"]
        rows = [
            {
                "order": "#1043",
                "message": "नमस्ते • வணக்கம் • নমস্কার",
                "formula_eq": "=CMD('calc')",
                "formula_plus": "+1+2",
                "formula_minus": "-2+3",
                "formula_at": "@SUM(A1:A5)",
            }
        ]
        csv_text = rows_to_csv(headers, rows)

        # UTF-8 BOM at byte 0 for Excel Indic compatibility.
        assert csv_text.startswith("\ufeff")
        assert "नमस्ते • வணக்கம் • নমস্কার" in csv_text

        # All Excel formula prefixes are neutralized with a leading single quote.
        assert "'=CMD('calc')" in csv_text
        assert "'+1+2" in csv_text
        assert "'-2+3" in csv_text
        assert "'@SUM(A1:A5)" in csv_text


# ============================================================================
# 2. SSE Event Bus (app/event_bus.py) & /api/admin/stream
# ============================================================================


class TestSSEEventBusAndStream:
    @pytest.mark.asyncio
    async def test_event_bus_publish_subscribe_and_store_filtering(self) -> None:
        bus = EventBus(history_size=20, subscriber_queue_size=10)
        sub_a = bus.subscribe(store_id="store-a")
        sub_all = bus.subscribe(store_id=None)

        # Start both iterators so subscribers register before publish.
        task_a = asyncio.create_task(anext(sub_a))
        task_all = asyncio.create_task(anext(sub_all))
        await asyncio.sleep(0)
        assert bus.subscriber_count() == 2

        # Event for store-b should go to sub_all, NOT sub_a.
        ev_b = bus.publish("order_updated", {"order": "#2001"}, store_id="store-b")
        got_all_1 = await asyncio.wait_for(task_all, timeout=1.0)
        assert got_all_1["id"] == ev_b["id"]
        assert not task_a.done()

        # Event for store-a should arrive at sub_a.
        ev_a = bus.publish("order_updated", {"order": "#1043"}, store_id="store-a")
        got_a_1 = await asyncio.wait_for(task_a, timeout=1.0)
        assert got_a_1["id"] == ev_a["id"]
        assert got_a_1["data"]["order"] == "#1043"

        # Broadcast event (store_id=None) is delivered to store-scoped subscribers too.
        ev_global = bus.publish("integration_updated", {"updated_keys": ["GEMINI_MODEL"]})
        got_a_2 = await asyncio.wait_for(anext(sub_a), timeout=1.0)
        assert got_a_2["id"] == ev_global["id"]

        # Recent history supports store filtering.
        recent_a = bus.recent(limit=10, store_id="store-a")
        assert [ev["id"] for ev in recent_a] == [ev_a["id"], ev_global["id"]]

        await sub_a.aclose()
        await sub_all.aclose()
        assert bus.subscriber_count() == 0

    @pytest.mark.asyncio
    async def test_event_bus_slow_client_drop_oldest_backpressure(self) -> None:
        bus = EventBus(history_size=20, subscriber_queue_size=2)
        sub = bus.subscribe()

        # Prime subscription so queue is registered, then stop consuming while publishing.
        first_task = asyncio.create_task(anext(sub))
        await asyncio.sleep(0)

        bus.publish("tick", {"n": 1})
        first = await asyncio.wait_for(first_task, timeout=1.0)
        assert first["data"]["n"] == 1

        # Queue is now empty with maxsize=2; publish 4 events rapidly without consuming.
        for n in (2, 3, 4, 5):
            bus.publish("tick", {"n": n})

        # Oldest 2 (n=2, n=3) were dropped; newest 2 (n=4, n=5) remain.
        got_1 = await asyncio.wait_for(anext(sub), timeout=1.0)
        got_2 = await asyncio.wait_for(anext(sub), timeout=1.0)
        assert [got_1["data"]["n"], got_2["data"]["n"]] == [4, 5]

        await sub.aclose()

    def test_format_sse_wire_framing_and_crlf_sanitization(self) -> None:
        frame = format_sse(
            {
                "id": "42\r\n",
                "type": "order_updated\n",
                "store_id": "s1",
                "data": {"note": "ऑर्डर कन्फर्म"},
            }
        )
        assert frame.startswith("id: 42\nevent: order_updated\ndata: ")
        assert frame.endswith("\n\n")
        assert "ऑर्डर कन्फर्म" in frame

    @pytest.mark.asyncio
    async def test_admin_stream_endpoint_emits_connected_and_live_events(
        self,
        demo_client: httpx.AsyncClient,
    ) -> None:
        # Exercise the real ASGI /api/admin/stream route with controlled disconnect.
        del demo_client  # Fixture boots demo lifespan on `app`.
        chunks: list[str] = []
        disconnected = asyncio.Event()
        got_connected = asyncio.Event()
        got_live_event = asyncio.Event()

        async def receive() -> dict[str, Any]:
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = {k.decode().lower(): v.decode() for k, v in message["headers"]}
                assert message["status"] == 200
                assert "text/event-stream" in headers["content-type"]
            elif message["type"] == "http.response.body":
                body = message.get("body", b"").decode("utf-8")
                if body:
                    chunks.append(body)
                    if "event: connected" in body:
                        got_connected.set()
                    if "event: sse_test_ping" in body:
                        got_live_event.set()
                        disconnected.set()

        scope: dict[str, Any] = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/api/admin/stream",
            "raw_path": b"/api/admin/stream",
            "query_string": b"",
            "headers": [],
            "client": ("127.0.0.1", 50000),
            "server": ("test", 80),
        }

        asgi_task = asyncio.create_task(app(scope, receive, send))
        try:
            await asyncio.wait_for(got_connected.wait(), timeout=2.0)
            # Wait briefly for stream handler to subscribe to EVENT_BUS.
            for _ in range(20):
                if EVENT_BUS.subscriber_count() > 0:
                    break
                await asyncio.sleep(0.01)
            publish_event("sse_test_ping", {"ok": True})
            await asyncio.wait_for(got_live_event.wait(), timeout=2.0)
            await asyncio.wait_for(asgi_task, timeout=2.0)
        finally:
            disconnected.set()
            if not asgi_task.done():
                asgi_task.cancel()

        combined = "".join(chunks)
        assert "event: connected" in combined
        assert "event: sse_test_ping" in combined


# ============================================================================
# 3. New Admin API Routes in Demo Mode
# ============================================================================


class TestNewAdminApiRoutesDemoMode:
    @pytest.mark.asyncio
    async def test_integrations_and_webhook_diagnostics_endpoints(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        snap_res = await demo_client.get("/api/admin/integrations")
        assert snap_res.status_code == 200
        snap = snap_res.json()
        assert snap["mode"] == "demo"
        assert len(snap["checklist"]) == 6
        assert len(snap["providers"]) >= 6

        tpl_res = await demo_client.get("/api/admin/integrations/env-template")
        assert tpl_res.status_code == 200
        assert "text/plain" in tpl_res.headers.get("content-type", "")
        assert "STORES_JSON=" in tpl_res.text
        assert TEST_APP_SECRET not in tpl_res.text

        probe_res = await demo_client.post("/api/admin/integrations/shopify/test", json={})
        assert probe_res.status_code == 200
        probe = probe_res.json()
        assert probe["provider"] == "shopify"
        assert probe["ok"] is True
        assert probe["mode"] == "demo_simulated"

        diag_res = await demo_client.get("/api/admin/webhooks/diagnostics")
        assert diag_res.status_code == 200
        diag = diag_res.json()
        assert diag["callback_url"].endswith("/webhooks/whatsapp")
        assert diag["hmac_header"] == "X-Hub-Signature-256"

        sig_res = await demo_client.post(
            "/api/admin/webhooks/test-signature",
            json={"payload_text": '{"object":"whatsapp_business_account"}'},
        )
        assert sig_res.status_code == 200
        sig = sig_res.json()
        assert sig["ok"] is True
        assert sig["verified"] is True
        assert sig["algorithm"] == "HMAC-SHA256"

    @pytest.mark.asyncio
    async def test_stores_crud_add_list_delete_and_last_store_guard(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        initial = (await demo_client.get("/api/admin/stores")).json()
        assert len(initial["stores"]) == 1

        new_phone = "919876500099"
        create_res = await demo_client.post(
            "/api/admin/stores",
            json={
                "phone_number_id": new_phone,
                "name": "Deccan Silk Studio",
                "domain": "deccan-silk.myshopify.com",
                "locale": "ta-IN",
                "cod_template": "cod_ta_v1",
                "cod_template_language": "ta",
            },
        )
        assert create_res.status_code == 200
        created = create_res.json()
        assert created["store"]["phone_number_id"] == new_phone
        assert len(created["stores"]) == 2

        listed = (await demo_client.get("/api/admin/stores")).json()
        assert len(listed["stores"]) == 2

        del_res = await demo_client.delete(f"/api/admin/stores/{new_phone}")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True
        assert len(del_res.json()["stores"]) == 1

        # Deleting the final remaining store must return 400.
        last_del_res = await demo_client.delete(f"/api/admin/stores/{DEMO_PHONE_ID}")
        assert last_del_res.status_code == 400

    @pytest.mark.asyncio
    async def test_conversations_filtering_and_agent_reply(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        all_res = await demo_client.get("/api/admin/conversations")
        assert all_res.status_code == 200
        all_convs = all_res.json()["conversations"]
        assert len(all_convs) >= 4

        locale_res = await demo_client.get("/api/admin/conversations", params={"locale": "hi-IN"})
        assert locale_res.status_code == 200
        hi_convs = locale_res.json()["conversations"]
        assert len(hi_convs) >= 1
        assert all(c["locale"] == "hi-IN" for c in hi_convs)

        status_res = await demo_client.get(
            "/api/admin/conversations", params={"status": "needs_human"}
        )
        assert status_res.status_code == 200
        needs_human = status_res.json()["conversations"]
        assert len(needs_human) >= 1
        assert all(c["status"] == "needs_human" for c in needs_human)

        search_res = await demo_client.get("/api/admin/conversations", params={"search": "Priya"})
        assert search_res.status_code == 200
        priya_convs = search_res.json()["conversations"]
        assert any(c["sender"] == DEMO_CUSTOMER_PHONE for c in priya_convs)

        reply_res = await demo_client.post(
            f"/api/admin/conversations/{DEMO_CUSTOMER_PHONE}/reply",
            json={"body": "Namaste Priya! Your order is prioritized.", "locale": "hi-IN"},
        )
        assert reply_res.status_code == 200
        reply_data = reply_res.json()
        assert reply_data["message"]["direction"] == "agent"
        assert "prioritized" in reply_data["message"]["body"]
        assert reply_data["thread"]["sender"] == DEMO_CUSTOMER_PHONE

    @pytest.mark.asyncio
    async def test_orders_filters_confirm_cod_and_tags(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        orders_res = await demo_client.get("/api/admin/orders")
        assert orders_res.status_code == 200
        orders_payload = orders_res.json()
        assert orders_payload["summary"]["total"] >= 4

        high_res = await demo_client.get("/api/admin/orders", params={"risk": "high"})
        assert high_res.status_code == 200
        high_orders = high_res.json()["orders"]
        assert len(high_orders) >= 1
        assert all(o["rto_risk_level"] == "high" for o in high_orders)

        cod_res = await demo_client.get("/api/admin/orders", params={"cod_only": "true"})
        assert cod_res.status_code == 200
        cod_orders = cod_res.json()["orders"]
        assert len(cod_orders) >= 1
        assert all(o["cod_eligible"] is True for o in cod_orders)

        confirm_res = await demo_client.post("/api/admin/orders/1043/confirm-cod")
        assert confirm_res.status_code == 200
        confirmed_order = confirm_res.json()["order"]
        assert confirmed_order["name"] == "#1043"
        assert "bhashacart-cod-confirmed" in confirmed_order["tags"]
        assert confirmed_order["cod_eligible"] is False

        add_tag_res = await demo_client.post(
            "/api/admin/orders/1043/tags",
            json={"add_tags": ["vip-dispatch", "priority-tier1"], "remove_tags": []},
        )
        assert add_tag_res.status_code == 200
        tagged = add_tag_res.json()["order"]
        assert "vip-dispatch" in tagged["tags"]
        assert "priority-tier1" in tagged["tags"]

        rm_tag_res = await demo_client.post(
            "/api/admin/orders/1043/tags",
            json={"add_tags": [], "remove_tags": ["priority-tier1"]},
        )
        assert rm_tag_res.status_code == 200
        untagged = rm_tag_res.json()["order"]
        assert "priority-tier1" not in untagged["tags"]
        assert "vip-dispatch" in untagged["tags"]

    @pytest.mark.asyncio
    async def test_csv_export_all_valid_resources_and_invalid_returns_400(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        for resource in ("orders", "campaigns", "handoffs", "actions", "faqs"):
            res = await demo_client.get(f"/api/admin/export/{resource}")
            assert res.status_code == 200, f"failed export for {resource}"
            assert "text/csv" in res.headers.get("content-type", "")
            assert res.text.startswith("\ufeff")
            assert f"bhashacart-{resource}.csv" in res.headers.get("content-disposition", "")

        bad_res = await demo_client.get("/api/admin/export/unknown_resource")
        assert bad_res.status_code == 400


# ============================================================================
# 4. Fail-Closed Production Admin Auth
# ============================================================================


class TestProductionAdminAuthFailClosed:
    @pytest.mark.asyncio
    async def test_missing_admin_token_fails_closed_with_503_even_with_bulk_token(
        self,
        prod_admin_client: httpx.AsyncClient,
    ) -> None:
        # conftest.py sets STORES_JSON with bulk_api_token, but ADMIN_API_TOKEN is unset.
        res_no_header = await prod_admin_client.get("/api/admin/metrics")
        assert res_no_header.status_code == 503

        res_with_bulk = await prod_admin_client.get(
            "/api/admin/metrics",
            headers={"Authorization": f"Bearer {TEST_BULK_TOKEN}"},
        )
        assert res_with_bulk.status_code == 503

    @pytest.mark.asyncio
    async def test_configured_admin_token_enforces_bearer_and_query_param(
        self,
        prod_admin_client: httpx.AsyncClient,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        secret_token = "super-secret-admin-token"
        monkeypatch.setenv("ADMIN_API_TOKEN", secret_token)
        settings.cache_clear()

        # Missing Authorization header -> 401.
        r_missing = await prod_admin_client.get("/api/admin/metrics")
        assert r_missing.status_code == 401

        # Wrong Bearer token -> 401.
        r_wrong = await prod_admin_client.get(
            "/api/admin/metrics",
            headers={"Authorization": "Bearer wrong-token"},
        )
        assert r_wrong.status_code == 401

        # Store bulk_api_token must NOT grant admin API access -> 401.
        r_bulk = await prod_admin_client.get(
            "/api/admin/metrics",
            headers={"Authorization": f"Bearer {TEST_BULK_TOKEN}"},
        )
        assert r_bulk.status_code == 401

        # Valid Bearer header -> allowed (200, definitely not 401/503).
        r_bearer = await prod_admin_client.get(
            "/api/admin/metrics",
            headers={"Authorization": f"Bearer {secret_token}"},
        )
        assert r_bearer.status_code not in {401, 503}
        assert r_bearer.status_code == 200

        # Query-param ?token= MUST be rejected on non-/stream endpoints -> 401.
        r_query = await prod_admin_client.get(
            "/api/admin/metrics",
            params={"token": secret_token},
        )
        assert r_query.status_code == 401

        # Wrong ?token= on /api/admin/stream -> 401.
        r_stream_wrong = await prod_admin_client.get(
            "/api/admin/stream",
            params={"token": "wrong-token"},
        )
        assert r_stream_wrong.status_code == 401

        # Valid ?token= on /api/admin/stream (EventSource) -> 200 text/event-stream.
        stream_status: int | None = None
        stream_headers: dict[str, str] = {}
        disconnected = asyncio.Event()
        got_connected = asyncio.Event()

        async def receive() -> dict[str, Any]:
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            nonlocal stream_status, stream_headers
            if message["type"] == "http.response.start":
                stream_status = int(message["status"])
                stream_headers = {k.decode().lower(): v.decode() for k, v in message["headers"]}
            elif message["type"] == "http.response.body":
                body = message.get("body", b"").decode("utf-8")
                if "event: connected" in body:
                    got_connected.set()
                    disconnected.set()

        scope: dict[str, Any] = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/api/admin/stream",
            "raw_path": b"/api/admin/stream",
            "query_string": f"token={secret_token}".encode(),
            "headers": [],
            "client": ("127.0.0.1", 50001),
            "server": ("test", 80),
        }

        asgi_task = asyncio.create_task(app(scope, receive, send))
        try:
            await asyncio.wait_for(got_connected.wait(), timeout=2.0)
            await asyncio.wait_for(asgi_task, timeout=2.0)
        finally:
            disconnected.set()
            if not asgi_task.done():
                asgi_task.cancel()

        assert stream_status == 200
        assert "text/event-stream" in stream_headers.get("content-type", "")


# ============================================================================
# 5. Worker & WhatsApp Unit Tests
# ============================================================================


class _StubRepo:
    def __init__(self, *, fail_metrics: bool = False) -> None:
        self.fail_metrics = fail_metrics
        self.recorded: list[tuple[Any, ...]] = []

    async def record_conversation_event(
        self,
        store_id: UUID,
        message_id: str,
        channel: str,
        locale: str,
        intent_kind: str,
        outcome: str,
        latency_ms: float,
    ) -> None:
        if self.fail_metrics:
            raise RuntimeError("simulated metrics db outage")
        self.recorded.append(
            (store_id, message_id, channel, locale, intent_kind, outcome, latency_ms)
        )


class _StubPipeline:
    def __init__(self, repo: _StubRepo) -> None:
        self.repo = repo
        self.live_calls: list[tuple[str, Store, Any]] = []

    async def live(self, phone_id: str, store: Store, message: Any) -> None:
        self.live_calls.append((phone_id, store, message))
        _record_turn(locale="ta-IN", intent_kind="order_status", outcome="answered")


class TestWorkerAndWhatsApp:
    @pytest.mark.asyncio
    async def test_worker_run_job_records_conversation_metrics(self) -> None:
        repo = _StubRepo()
        pipeline = _StubPipeline(repo)
        ctx = {"pipeline": pipeline}

        text_payload = json.dumps(
            {
                "id": "wamid.metrics.001",
                "from": "919876543210",
                "type": "text",
                "text": {"body": "Where is #1042?"},
            }
        )
        await run_job(ctx, TEST_PHONE_ID, text_payload, time(), {}, bulk=False)

        assert len(pipeline.live_calls) == 1
        assert len(repo.recorded) == 1
        store_id, msg_id, channel, locale, intent_kind, outcome, latency_ms = repo.recorded[0]
        assert str(store_id) == TEST_STORE_ID
        assert msg_id == "wamid.metrics.001"
        assert channel == "text"
        assert locale == "ta-IN"
        assert intent_kind == "order_status"
        assert outcome == "answered"
        assert latency_ms >= 0.0

        # Audio message maps to channel="voice"; interactive maps to channel="button".
        audio_payload = json.dumps(
            {
                "id": "wamid.metrics.002",
                "from": "919876543210",
                "type": "audio",
                "audio": {"id": "1234567890"},
            }
        )
        await run_job(ctx, TEST_PHONE_ID, audio_payload, time(), {}, bulk=False)
        assert repo.recorded[-1][2] == "voice"

        button_payload = json.dumps(
            {
                "id": "wamid.metrics.003",
                "from": "919876543210",
                "type": "interactive",
                "interactive": {"type": "button_reply", "button_reply": {"id": "cod_confirm:1043"}},
            }
        )
        await run_job(ctx, TEST_PHONE_ID, button_payload, time(), {}, bulk=False)
        assert repo.recorded[-1][2] == "button"

    @pytest.mark.asyncio
    async def test_worker_run_job_isolates_metrics_db_exceptions(self) -> None:
        repo = _StubRepo(fail_metrics=True)
        pipeline = _StubPipeline(repo)
        ctx = {"pipeline": pipeline}
        payload = json.dumps(
            {
                "id": "wamid.metrics.fail",
                "from": "919876543210",
                "type": "text",
                "text": {"body": "Hello"},
            }
        )

        # Must not raise even though record_conversation_event fails.
        await run_job(ctx, TEST_PHONE_ID, payload, time(), {}, bulk=False)
        assert len(pipeline.live_calls) == 1

    @pytest.mark.asyncio
    async def test_worker_run_job_ignores_unknown_phone_number_id(self) -> None:
        repo = _StubRepo()
        pipeline = _StubPipeline(repo)
        ctx = {"pipeline": pipeline}
        payload = json.dumps(
            {
                "id": "wamid.unknown.001",
                "from": "919876543210",
                "type": "text",
                "text": {"body": "Hello"},
            }
        )

        await run_job(ctx, "999999999999", payload, time(), {}, bulk=False)
        assert pipeline.live_calls == []
        assert repo.recorded == []

    @pytest.mark.asyncio
    async def test_whatsapp_download_enforces_max_audio_size_and_validates_host(
        self,
        test_store: Store,
    ) -> None:
        oversized_bytes = b"x" * (MAX_AUDIO + 1)

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/media_big"):
                return httpx.Response(
                    200, json={"url": "https://lookaside.fbsbx.com/whatsapp/big.ogg"}
                )
            if request.url.path.endswith("/big.ogg"):
                return httpx.Response(
                    200,
                    content=oversized_bytes,
                    headers={"Content-Type": "audio/ogg; codecs=opus"},
                )
            if request.url.path.endswith("/media_ok"):
                return httpx.Response(
                    200, json={"url": "https://lookaside.fbsbx.com/whatsapp/ok.bin"}
                )
            if request.url.path.endswith("/ok.bin"):
                return httpx.Response(
                    200,
                    content=b"OggS_audio_bytes",
                    headers={"Content-Type": "application/octet-stream"},
                )
            if request.url.path.endswith("/media_evil"):
                return httpx.Response(200, json={"url": "https://evil.example.com/audio.ogg"})
            return httpx.Response(404)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)

            with pytest.raises(ValueError, match="exceeds processing limit"):
                await wa.download("media_big")

            with pytest.raises(ValueError, match="unexpected WhatsApp media host"):
                await wa.download("media_evil")

            audio_bytes, mime = await wa.download("media_ok")
            assert audio_bytes == b"OggS_audio_bytes"
            assert mime == "audio/ogg"

    @pytest.mark.asyncio
    async def test_whatsapp_outbound_text_button_and_template_payloads(
        self,
        test_store: Store,
    ) -> None:
        captured: list[tuple[str, dict[str, str], dict[str, Any]]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            captured.append((str(request.url), dict(request.headers), body))
            return httpx.Response(200, json={"messages": [{"id": "wamid.out.1"}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)

            # 1. Text message payload
            await wa.send("919876543210", "text", {"body": "आपका ऑर्डर #1042 रास्ते में है।"})
            # 2. Interactive reply buttons payload
            await wa.buttons(
                "919876543210",
                "Confirm your COD order #1043?",
                [("cod_confirm:1043", "Confirm COD"), ("cod_cancel:1043", "Cancel")],
            )
            # 3. Utility template payload
            await wa.send(
                "919876543210",
                "template",
                {
                    "name": "cod_verify_v1",
                    "language": {"code": "hi"},
                    "components": [
                        {"type": "body", "parameters": [{"type": "text", "text": "#1043"}]}
                    ],
                },
            )

        assert len(captured) == 3

        # Verify Authorization header and messages endpoint across all 3 calls.
        expected_url = (
            f"https://graph.facebook.com/{settings().whatsapp_graph_version}"
            f"/{TEST_PHONE_ID}/messages"
        )
        for url, headers, payload in captured:
            assert url == expected_url
            assert headers["authorization"] == f"Bearer {test_store.whatsapp_token.get_secret_value()}"
            assert payload["messaging_product"] == "whatsapp"
            assert payload["recipient_type"] == "individual"
            assert payload["to"] == "919876543210"

        # Text payload shape
        assert captured[0][2]["type"] == "text"
        assert captured[0][2]["text"] == {"body": "आपका ऑर्डर #1042 रास्ते में है।"}

        # Interactive button payload shape
        assert captured[1][2]["type"] == "interactive"
        interactive = captured[1][2]["interactive"]
        assert interactive["type"] == "button"
        assert interactive["body"] == {"text": "Confirm your COD order #1043?"}
        assert interactive["action"]["buttons"] == [
            {"type": "reply", "reply": {"id": "cod_confirm:1043", "title": "Confirm COD"}},
            {"type": "reply", "reply": {"id": "cod_cancel:1043", "title": "Cancel"}},
        ]

        # Template payload shape
        assert captured[2][2]["type"] == "template"
        assert captured[2][2]["template"]["name"] == "cod_verify_v1"
        assert captured[2][2]["template"]["language"] == {"code": "hi"}


# ============================================================================
# 6. Security Hardening & Contract Regression Tests
# ============================================================================


class TestSecurityAndContractRegressions:
    @pytest.mark.asyncio
    async def test_provider_connection_ssrf_guards_block_unsafe_urls_and_dsns(
        self,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)

        # Ensure no outbound HTTP call is attempted when SSRF validation rejects a URL.
        class _FailAsyncClient:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                raise AssertionError("SSRF guard failed to block before HTTP client creation")

        monkeypatch.setattr(httpx, "AsyncClient", _FailAsyncClient)

        for unsafe_url in (
            "http://attacker.example/steal",
            "https://169.254.169.254/latest/meta-data",
        ):
            voice_res = await probe_provider_connection(
                "voice",
                overrides={
                    "ASR_PROVIDER": "bhashini",
                    "BHASHINI_API_KEY": "bhashini-live-key-9876543210",
                    "BHASHINI_COMPUTE_URL": unsafe_url,
                },
                demo_mode=False,
            )
            assert voice_res["ok"] is False
            assert voice_res["mode"] == "live_probe"
            assert voice_res["details"]["error"] == "invalid_probe_url"

        valkey_res = await probe_provider_connection(
            "valkey",
            overrides={"VALKEY_URL": "redis+unix:///var/run/redis.sock"},
            demo_mode=False,
        )
        assert valkey_res["ok"] is False
        assert valkey_res["mode"] == "live_probe"
        assert valkey_res["details"]["error"] == "invalid_url"

        supabase_res = await probe_provider_connection(
            "supabase",
            overrides={"SUPABASE_POSTGRES_DSN": "file:///etc/passwd"},
            demo_mode=False,
        )
        assert supabase_res["ok"] is False
        assert supabase_res["mode"] == "live_probe"
        assert supabase_res["details"]["error"] == "invalid_dsn"

    def test_save_integration_values_blocks_remote_demo_mode_bypass(
        self,
        tmp_path: Path,
    ) -> None:
        env_file = tmp_path / ".env"
        with pytest.raises(ValueError, match="Disallowed or unknown integration key"):
            save_integration_values({"DEMO_MODE": "true"}, env_path=env_file)
        assert not env_file.exists()

    def test_webhook_hmac_signature_verification_accepts_match_and_rejects_tampered(
        self,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)
        payload = '{"object":"whatsapp_business_account","entry":[{"id":"123"}]}'
        secret = "live-meta-webhook-secret-2026"
        expected_sig = (
            "sha256="
            + hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        )

        valid_res = verify_webhook_hmac(
            payload,
            secret_override=secret,
            signature=expected_sig,
        )
        assert valid_res["ok"] is True
        assert valid_res["verified"] is True
        assert valid_res["mode"] == "signature_verification"

        tampered_sig = expected_sig[:-4] + ("0000" if not expected_sig.endswith("0000") else "ffff")
        tampered_res = verify_webhook_hmac(
            payload,
            secret_override=secret,
            signature=tampered_sig,
        )
        assert tampered_res["ok"] is False
        assert tampered_res["verified"] is False
        assert tampered_res["mode"] == "signature_verification"

    def test_env_quoting_dollar_escaping_stores_json_validation_and_alias_cleanup(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        _clear_integration_env(monkeypatch)
        env_file = tmp_path / ".env"
        env_file.write_text(
            "META_APP_SECRET=stale_legacy_meta_secret_1111\n",
            encoding="utf-8",
        )
        monkeypatch.setenv("META_APP_SECRET", "stale_legacy_meta_secret_1111")
        monkeypatch.setenv("WHATSAPP_APP_SECRET", "")
        monkeypatch.setenv("GEMINI_API_KEY", "")
        monkeypatch.setenv("STORES_JSON", "{}")

        # 1. Value containing both '$' and apostrophe round-trips cleanly without $-expansion.
        tricky_secret = "p@ss$HOME'quoted_2026"
        save_integration_values({"GEMINI_API_KEY": tricky_secret}, env_path=env_file)
        raw_env_text = env_file.read_text(encoding="utf-8")
        assert r"\$HOME" in raw_env_text
        parsed_env = _read_env_file(env_file)
        assert parsed_env["GEMINI_API_KEY"] == tricky_secret

        # 2. Invalid STORES_JSON raises ValueError.
        with pytest.raises(ValueError, match="Invalid STORES_JSON"):
            save_integration_values({"STORES_JSON": "{not-valid-json"}, env_path=env_file)
        with pytest.raises(ValueError, match="Invalid STORES_JSON"):
            save_integration_values(
                {"STORES_JSON": json.dumps({"bad_phone": {"shop_domain": "invalid"}})},
                env_path=env_file,
            )

        # 3. Saving META_APP_SECRET writes canonical WHATSAPP_APP_SECRET and drops META_APP_SECRET.
        canonical_secret = "fresh_meta_app_secret_987654321"
        res = save_integration_values({"META_APP_SECRET": canonical_secret}, env_path=env_file)
        assert "WHATSAPP_APP_SECRET" in res["updated_keys"]

        updated_lines = env_file.read_text(encoding="utf-8").splitlines()
        assert not any(line.startswith("META_APP_SECRET=") for line in updated_lines)
        assert _read_env_file(env_file)["WHATSAPP_APP_SECRET"] == canonical_secret
        assert "META_APP_SECRET" not in os.environ
        assert os.environ["WHATSAPP_APP_SECRET"] == canonical_secret

    def test_store_upsert_request_accepts_token_aliases(self) -> None:
        req = StoreUpsertRequest.model_validate(
            {
                "phone_number_id": "919876543210",
                "domain": "jaipur-crafts.myshopify.com",
                "shopify_access_token": "shpat_alias_token_1234",
                "whatsapp_token": "EAAG_alias_wa_token_5678",
            }
        )
        assert req.shopify_token == "shpat_alias_token_1234"
        assert req.wa_token == "EAAG_alias_wa_token_5678"

    @pytest.mark.asyncio
    async def test_http_security_headers_present_on_healthz_and_root(
        self,
        demo_client: httpx.AsyncClient,
    ) -> None:
        for route in ("/healthz", "/"):
            res = await demo_client.get(route)
            assert res.status_code == 200
            assert res.headers.get("x-content-type-options") == "nosniff"
            assert res.headers.get("x-frame-options") == "DENY"
            assert res.headers.get("referrer-policy") == "no-referrer"
            csp = res.headers.get("content-security-policy", "")
            assert csp and "default-src 'self'" in csp

    def test_shopify_owns_normalizes_indian_sender_phone_formats(self) -> None:
        order = {"phone": "+91 98765 43210"}
        assert Shopify.owns(order, "9876543210") is True
        assert Shopify.owns(order, "09876543210") is True
        assert Shopify.owns(order, "+919876543210") is True
        assert Shopify.owns(order, "9876500000") is False

        shipping_order = {"phone": None, "shippingAddress": {"phone": "+91 98765 43210"}}
        assert Shopify.owns(shipping_order, "9876543210") is True
        assert Shopify.owns(shipping_order, "09876543210") is True

    @pytest.mark.asyncio
    async def test_degraded_live_bootstrap_returns_200_with_partial_errors_when_repo_is_none(
        self,
        prod_admin_client: httpx.AsyncClient,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        secret_token = "live-bootstrap-admin-token"
        monkeypatch.setenv("ADMIN_API_TOKEN", secret_token)
        settings.cache_clear()
        app.state.repo = None

        res = await prod_admin_client.get(
            "/api/admin/bootstrap",
            headers={"Authorization": f"Bearer {secret_token}"},
        )
        assert res.status_code == 200
        body = res.json()
        assert "integrations" in body
        assert "stores" in body
        assert isinstance(body.get("partial_errors"), list)
        assert len(body["partial_errors"]) > 0
