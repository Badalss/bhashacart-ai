from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
import pytest_asyncio

from app.cli import main as cli_main
from app.config import BULK_QUEUE, HIGH_QUEUE, settings, stores
from app.demo_runtime import (
    DEMO_CUSTOMER_PHONE,
    DEMO_DISPLAY_NAME,
    DEMO_PHONE_ID,
    DEMO_STORE_ID,
)
from app.main import app


def _guardrail(trace: dict[str, Any], name: str) -> dict[str, Any]:
    for item in trace.get("guardrails", []):
        if item.get("name") == name:
            return item
    raise AssertionError(f"Guardrail {name!r} not found in {trace.get('guardrails', [])}")


def _order_by_name(orders: list[dict[str, Any]], name: str) -> dict[str, Any]:
    for order in orders:
        if order.get("name") == name:
            return order
    raise AssertionError(f"Order {name!r} not found in {[o.get('name') for o in orders]}")


@pytest_asyncio.fixture
async def demo_client(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[httpx.AsyncClient]:
    """Run the full FastAPI lifespan in DEMO_MODE=true with isolated state."""
    monkeypatch.setenv("DEMO_MODE", "true")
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


class TestDemoModeLifespanAndReadEndpoints:
    @pytest.mark.asyncio
    async def test_spa_index_healthz_and_readyz(self, demo_client: httpx.AsyncClient) -> None:
        index_res = await demo_client.get("/")
        assert index_res.status_code == 200
        assert "text/html" in index_res.headers.get("content-type", "")
        assert "BhashaCart" in index_res.text

        health_res = await demo_client.get("/healthz")
        assert health_res.status_code == 200
        assert health_res.json() == {"status": "ok"}

        ready_res = await demo_client.get("/readyz")
        assert ready_res.status_code == 200
        assert ready_res.json() == {"status": "ready"}

    @pytest.mark.asyncio
    async def test_admin_overview_returns_demo_kpis_queues_and_events(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.get("/api/admin/overview")
        assert res.status_code == 200
        data = res.json()

        assert data["demo_mode"] is True
        assert data["store"]["store_id"] == str(DEMO_STORE_ID)
        assert data["store"]["phone_id"] == DEMO_PHONE_ID
        assert data["store"]["display_name"] == DEMO_DISPLAY_NAME

        kpis = data["kpis"]
        assert kpis["budget_ms"] == 800
        assert kpis["faq_count"] > 0
        assert kpis["open_handoffs"] >= 1
        assert kpis["pending_reconciliations"] >= 1
        assert kpis["cod_confirmed_count"] >= 1
        assert kpis["estimated_rto_saved_inr"] >= 350

        queues = data["queues"]
        assert HIGH_QUEUE in queues
        assert BULK_QUEUE in queues
        assert queues[HIGH_QUEUE]["status"] == "healthy"
        assert queues[BULK_QUEUE]["status"] == "healthy"

        locales = {row["locale"] for row in data["language_breakdown"]}
        assert locales == {"hi-IN", "ta-IN", "bn-IN", "en-IN"}
        assert len(data["recent_events"]) > 0

    @pytest.mark.asyncio
    async def test_admin_stores_returns_demo_store_and_readiness(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.get("/api/admin/stores")
        assert res.status_code == 200
        data = res.json()

        assert data["demo_mode"] is True
        assert len(data["stores"]) == 1
        assert data["stores"][0]["store_id"] == str(DEMO_STORE_ID)
        assert data["stores"][0]["phone_id"] == DEMO_PHONE_ID

        readiness = data["readiness"]
        assert readiness["valkey"] == "demo"
        assert readiness["postgres"] == "demo"
        assert readiness["gemini_model"]
        assert readiness["gemini_embedding_model"]
        assert readiness["asr_provider"] in {"sarvam", "bhashini"}
        assert readiness["tts_provider"] in {"sarvam", "bhashini"}

    @pytest.mark.asyncio
    async def test_admin_metrics_returns_budget_targets_and_hops(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.get("/api/admin/metrics")
        assert res.status_code == 200
        data = res.json()

        assert data["budget_ms"] == 800
        assert len(data["warm_path_targets"]) == 5
        target_hops = {t["hop"] for t in data["warm_path_targets"]}
        assert target_hops == {
            "webhook_queue",
            "asr",
            "llm_ttft",
            "shopify_api",
            "tts_first_chunk",
        }
        assert len(data["hops"]) > 0
        for hop_entry in data["hops"]:
            assert hop_entry["count"] > 0
            assert hop_entry["p95_ms"] >= hop_entry["p50_ms"]

    @pytest.mark.asyncio
    async def test_admin_bootstrap_returns_all_console_slices(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.get("/api/admin/bootstrap")
        assert res.status_code == 200
        data = res.json()

        expected_keys = {
            "overview",
            "stores",
            "metrics",
            "faqs",
            "handoffs",
            "actions",
            "campaigns",
            "orders",
            "conversations",
            "integrations",
        }
        assert set(data.keys()) == expected_keys
        assert data["overview"]["demo_mode"] is True
        assert data["overview"]["store"]["store_id"] == str(DEMO_STORE_ID)
        assert data["stores"]["demo_mode"] is True
        assert len(data["stores"]["stores"]) == 1
        assert data["metrics"]["budget_ms"] == 800
        assert isinstance(data["faqs"], list) and len(data["faqs"]) > 0
        assert isinstance(data["handoffs"], list) and len(data["handoffs"]) > 0
        assert isinstance(data["actions"], list) and len(data["actions"]) > 0
        assert isinstance(data["campaigns"], list) and len(data["campaigns"]) > 0
        assert isinstance(data["orders"], list) and len(data["orders"]) > 0
        assert isinstance(data["conversations"], list) and len(data["conversations"]) > 0
        assert isinstance(data["integrations"], dict)
        assert "providers" in data["integrations"]

    @pytest.mark.asyncio
    async def test_admin_bootstrap_gzip_compression(self, demo_client: httpx.AsyncClient) -> None:
        res = await demo_client.get(
            "/api/admin/bootstrap",
            headers={"Accept-Encoding": "gzip"},
        )
        assert res.status_code == 200
        assert res.headers.get("content-encoding") == "gzip"
        data = res.json()
        assert set(data.keys()) == {
            "overview",
            "stores",
            "metrics",
            "faqs",
            "handoffs",
            "actions",
            "campaigns",
            "orders",
            "conversations",
            "integrations",
        }
        assert len(data) == 10
        assert data["overview"]["demo_mode"] is True

    @pytest.mark.asyncio
    async def test_favicon_and_static_cache_headers(self, demo_client: httpx.AsyncClient) -> None:
        fav_res = await demo_client.get("/favicon.ico")
        assert fav_res.status_code == 200
        assert "image/svg+xml" in fav_res.headers.get("content-type", "")
        assert fav_res.headers.get("cache-control") == "public, max-age=86400"
        assert "#4F46E5" in fav_res.text
        assert "भ" in fav_res.text

        index_res = await demo_client.get("/")
        assert index_res.status_code == 200
        assert index_res.headers.get("cache-control") == "no-cache"


class TestVernacularSandboxE2E:
    @pytest.mark.asyncio
    async def test_hinglish_order_tracking_with_everyday_number(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "Bhai mera order #1042 2 din se kahan hai?"},
        )
        assert res.status_code == 200
        data = res.json()

        assert len(data["outbound"]) == 1
        reply = data["outbound"][0]
        assert reply["kind"] == "text"
        assert "#1042" in reply["body"]
        assert "Delhivery" in reply["body"]
        assert "DLV847291042" in reply["body"]

        trace = data["trace"]
        assert trace["intent"]["kind"] == "check_order"
        assert trace["within_budget"] is True
        assert _guardrail(trace, "order_evidence")["passed"] is True
        assert _guardrail(trace, "phone_ownership")["passed"] is True

    @pytest.mark.asyncio
    async def test_tanglish_cod_confirmation_two_step_consent_and_idempotency(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        prompt_res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "En order #1043 COD confirm pannunga"},
        )
        assert prompt_res.status_code == 200
        prompt_data = prompt_res.json()

        assert len(prompt_data["outbound"]) == 1
        assert prompt_data["outbound"][0]["kind"] == "buttons"
        buttons = prompt_data["outbound"][0]["buttons"]
        assert len(buttons) >= 1
        confirm_button_id = buttons[0]["id"]
        assert confirm_button_id.startswith("apply:")

        # Order #1043 must NOT be tagged before explicit button confirmation.
        order_before = _order_by_name(prompt_data["orders"], "#1043")
        assert "bhashacart-cod-confirmed" not in order_before["tags"]

        # First button tap: executes Shopify mutation and records completed action.
        tap1_res = await demo_client.post(
            "/api/admin/sandbox/button",
            json={"button_id": confirm_button_id, "button_title": buttons[0]["title"]},
        )
        assert tap1_res.status_code == 200
        tap1_data = tap1_res.json()
        assert len(tap1_data["outbound"]) == 1
        assert tap1_data["outbound"][0]["kind"] == "text"
        order_after = _order_by_name(tap1_data["orders"], "#1043")
        assert "bhashacart-cod-confirmed" in order_after["tags"]
        assert order_after["cod_eligible"] is False

        token = confirm_button_id.split(":", 1)[1]
        actions_res = await demo_client.get("/api/admin/actions")
        assert actions_res.status_code == 200
        actions = actions_res.json()["actions"]
        recorded = next((a for a in actions if a["token"] == token), None)
        assert recorded is not None
        assert recorded["kind"] == "confirm_cod"
        assert recorded["order_id"] == "gid://shopify/Order/5001043"
        assert recorded["reconciliation_status"] == "completed"
        assert recorded["provider_id"] == "gid://shopify/Order/5001043"

        # Second button tap with the exact same button ID: idempotent confirmation reply.
        tap2_res = await demo_client.post(
            "/api/admin/sandbox/button",
            json={"button_id": confirm_button_id, "button_title": buttons[0]["title"]},
        )
        assert tap2_res.status_code == 200
        tap2_data = tap2_res.json()
        assert len(tap2_data["outbound"]) == 1
        assert tap2_data["outbound"][0]["kind"] == "text"
        assert tap2_data["outbound"][0]["body"] == tap1_data["outbound"][0]["body"]
        assert _guardrail(tap2_data["trace"], "cod_eligibility")["passed"] is True
        assert _guardrail(tap2_data["trace"], "cod_eligibility")["detail"] == "already_confirmed"

    @pytest.mark.asyncio
    async def test_bengali_single_item_return_flow(self, demo_client: httpx.AsyncClient) -> None:
        prompt_res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "আমার অর্ডার #1044 রিটার্ন করতে চাই"},
        )
        assert prompt_res.status_code == 200
        prompt_data = prompt_res.json()

        assert prompt_data["trace"]["detected_locale"] == "bn-IN"
        assert prompt_data["trace"]["intent"]["kind"] == "initiate_return"
        assert len(prompt_data["outbound"]) == 1
        assert prompt_data["outbound"][0]["kind"] == "buttons"
        buttons = prompt_data["outbound"][0]["buttons"]
        assert buttons[0]["id"].startswith("apply:")

        tap_res = await demo_client.post(
            "/api/admin/sandbox/button",
            json={"button_id": buttons[0]["id"], "button_title": buttons[0]["title"]},
        )
        assert tap_res.status_code == 200
        tap_data = tap_res.json()
        assert len(tap_data["outbound"]) == 1
        assert tap_data["outbound"][0]["kind"] == "text"
        assert "ফেরত" in tap_data["outbound"][0]["body"]
        assert _guardrail(tap_data["trace"], "return_request_mutation")["passed"] is True

        token = buttons[0]["id"].split(":", 1)[1]
        actions_res = await demo_client.get("/api/admin/actions")
        assert actions_res.status_code == 200
        recorded = next((a for a in actions_res.json()["actions"] if a["token"] == token), None)
        assert recorded is not None
        assert recorded["kind"] == "initiate_return"
        assert recorded["order_id"] == "gid://shopify/Order/5001044"
        assert recorded["reconciliation_status"] == "completed"
        assert str(recorded["provider_id"]).startswith("gid://shopify/Return/")

    @pytest.mark.asyncio
    async def test_multi_item_return_creates_handoff(self, demo_client: httpx.AsyncClient) -> None:
        res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "Please return order #1045"},
        )
        assert res.status_code == 200
        data = res.json()
        event_id = data["event_id"]

        assert data["trace"]["intent"]["kind"] == "initiate_return"
        assert len(data["outbound"]) == 1
        assert data["outbound"][0]["kind"] == "text"
        assert _guardrail(data["trace"], "human_handoff")["passed"] is False

        handoffs_res = await demo_client.get("/api/admin/handoffs", params={"status": "open"})
        assert handoffs_res.status_code == 200
        handoffs = handoffs_res.json()["handoffs"]
        created = next((h for h in handoffs if h["event_id"] == event_id), None)
        assert created is not None
        assert created["reason"] == "return_requires_item_selection"
        assert created["sender"] == DEMO_CUSTOMER_PHONE
        assert created["resolved_at"] is None

    @pytest.mark.asyncio
    async def test_ownership_isolation_guardrail_blocks_unowned_order(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "Track order #1047"},
        )
        assert res.status_code == 200
        data = res.json()

        assert len(data["outbound"]) == 1
        reply = data["outbound"][0]
        assert reply["kind"] == "buttons"
        body = reply["body"]
        assert "#1047" not in body
        assert "Tussar" not in body
        assert "Pune" not in body
        assert "PENDING" not in body

        ownership = _guardrail(data["trace"], "phone_ownership")
        assert ownership["passed"] is False

    @pytest.mark.asyncio
    async def test_voice_note_confidence_gating(self, demo_client: httpx.AsyncClient) -> None:
        high_res = await demo_client.post(
            "/api/admin/sandbox/voice",
            json={
                "transcript": "मेरा ऑर्डर #1042 कहाँ है?",
                "detected_locale": "hi-IN",
                "confidence": 0.94,
            },
        )
        assert high_res.status_code == 200
        high_data = high_res.json()
        assert len(high_data["outbound"]) == 1
        assert high_data["outbound"][0]["kind"] == "audio"
        assert "#1042" in high_data["outbound"][0]["body"]
        assert high_data["trace"]["asr_confidence"] == pytest.approx(0.94)
        assert _guardrail(high_data["trace"], "asr_confidence_gate")["passed"] is True

        low_res = await demo_client.post(
            "/api/admin/sandbox/voice",
            json={
                "transcript": "कुछ समझ नहीं",
                "detected_locale": "hi-IN",
                "confidence": 0.55,
            },
        )
        assert low_res.status_code == 200
        low_data = low_res.json()
        assert len(low_data["outbound"]) == 1
        assert low_data["outbound"][0]["kind"] == "buttons"
        assert low_data["trace"]["asr_confidence"] == pytest.approx(0.55)
        assert _guardrail(low_data["trace"], "asr_confidence_gate")["passed"] is False

    @pytest.mark.asyncio
    async def test_faq_cold_miss_to_warm_cache_hit_and_crud_invalidation(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        # 1. Cold miss on Hinglish return policy query -> grounded FAQ reply & populates Valkey cache.
        cold_res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "Return policy kya hai?"},
        )
        assert cold_res.status_code == 200
        cold_data = cold_res.json()
        assert len(cold_data["outbound"]) == 1
        assert cold_data["outbound"][0]["kind"] == "text"
        assert "7 दिनों" in cold_data["outbound"][0]["body"]
        cold_hops = {h["hop"] for h in cold_data["trace"]["hops"]}
        assert "faq_pgvector" in cold_hops
        assert "faq_cache_rank" not in cold_hops
        assert _guardrail(cold_data["trace"], "faq_grounding")["passed"] is True

        # 2. Second identical query hits Valkey warm cache.
        warm_res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "Return policy kya hai?"},
        )
        assert warm_res.status_code == 200
        warm_data = warm_res.json()
        assert warm_data["outbound"][0]["body"] == cold_data["outbound"][0]["body"]
        warm_hops = {h["hop"] for h in warm_data["trace"]["hops"]}
        assert "faq_cache_rank" in warm_hops
        assert "faq_pgvector" not in warm_hops

        # 3. FAQ CRUD lifecycle + test-match + cache invalidation.
        create_res = await demo_client.post(
            "/api/admin/faqs",
            json={
                "locale": "en-IN",
                "topic": "general",
                "question": "Where is your flagship boutique located and what are opening hours?",
                "answer": "Our flagship studio is in Indiranagar, Bengaluru, open Tuesday to Sunday from 11 AM to 8 PM.",
            },
        )
        assert create_res.status_code == 201
        created = create_res.json()
        faq_id = created["faq_id"]
        assert created["cached"] is False

        list_res = await demo_client.get(
            "/api/admin/faqs", params={"locale": "en-IN", "topic": "general"}
        )
        assert list_res.status_code == 200
        listed_ids = {row["faq_id"] for row in list_res.json()["faqs"]}
        assert faq_id in listed_ids

        # Cold test-match populates bucket cache.
        match1 = await demo_client.post(
            "/api/admin/faqs/test-match",
            json={
                "locale": "en-IN",
                "topic": "general",
                "query": "Where is your flagship boutique located and what are opening hours?",
            },
        )
        assert match1.status_code == 200
        m1 = match1.json()
        assert m1["matched"] is True
        assert m1["cache_hit"] is False
        assert "Indiranagar, Bengaluru" in m1["answer"]

        # Warm test-match hits populated Valkey cache.
        match2 = await demo_client.post(
            "/api/admin/faqs/test-match",
            json={
                "locale": "en-IN",
                "topic": "general",
                "query": "Where is your flagship boutique located and what are opening hours?",
            },
        )
        assert match2.status_code == 200
        assert match2.json()["matched"] is True
        assert match2.json()["cache_hit"] is True

        # PUT updates the FAQ and invalidates the Valkey cache bucket.
        put_res = await demo_client.put(
            f"/api/admin/faqs/{faq_id}",
            json={
                "answer": "Our flagship studio is in Indiranagar, Bengaluru, open daily from 10 AM to 8 PM.",
            },
        )
        assert put_res.status_code == 200
        assert put_res.json()["cached"] is False
        assert "open daily from 10 AM to 8 PM" in put_res.json()["answer"]

        # Next test-match must observe cache invalidation (cache_hit=False) and return updated answer.
        match3 = await demo_client.post(
            "/api/admin/faqs/test-match",
            json={
                "locale": "en-IN",
                "topic": "general",
                "query": "Where is your flagship boutique located and what are opening hours?",
            },
        )
        assert match3.status_code == 200
        m3 = match3.json()
        assert m3["matched"] is True
        assert m3["cache_hit"] is False
        assert "open daily from 10 AM to 8 PM" in m3["answer"]

        # DELETE removes the FAQ and invalidates cache.
        del_res = await demo_client.delete(f"/api/admin/faqs/{faq_id}")
        assert del_res.status_code == 200
        assert del_res.json() == {"deleted": True, "faq_id": faq_id}

        list_after = await demo_client.get(
            "/api/admin/faqs", params={"locale": "en-IN", "topic": "general"}
        )
        assert faq_id not in {row["faq_id"] for row in list_after.json()["faqs"]}

    @pytest.mark.asyncio
    async def test_handoff_resolution_and_action_reconciliation(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        # Resolve a seeded open handoff.
        open_res = await demo_client.get("/api/admin/handoffs", params={"status": "open"})
        assert open_res.status_code == 200
        open_handoffs = open_res.json()["handoffs"]
        assert len(open_handoffs) >= 1
        target_event_id = open_handoffs[0]["event_id"]

        resolve_res = await demo_client.post(
            f"/api/admin/handoffs/{target_event_id}/resolve",
            json={"resolution_note": "Called customer and confirmed item return pickup."},
        )
        assert resolve_res.status_code == 200
        resolved = resolve_res.json()
        assert resolved["event_id"] == target_event_id
        assert resolved["resolved_at"] is not None
        assert resolved["resolution_note"] == "Called customer and confirmed item return pickup."

        open_after = await demo_client.get("/api/admin/handoffs", params={"status": "open"})
        assert target_event_id not in {h["event_id"] for h in open_after.json()["handoffs"]}

        resolved_list = await demo_client.get("/api/admin/handoffs", params={"status": "resolved"})
        assert target_event_id in {h["event_id"] for h in resolved_list.json()["handoffs"]}

        # Reconcile a seeded pending action.
        actions_res = await demo_client.get("/api/admin/actions")
        assert actions_res.status_code == 200
        pending = next(
            (a for a in actions_res.json()["actions"] if a["reconciliation_status"] == "pending"),
            None,
        )
        assert pending is not None
        token = pending["token"]

        rec_res = await demo_client.post(
            f"/api/admin/actions/{token}/reconcile",
            json={
                "provider_id": "gid://shopify/Order/5001041",
                "reconciliation_status": "reconciled",
            },
        )
        assert rec_res.status_code == 200
        rec = rec_res.json()
        assert rec["token"] == token
        assert rec["reconciliation_status"] == "reconciled"
        assert rec["provider_id"] == "gid://shopify/Order/5001041"
        assert rec["completed_at"] is not None

        actions_after = await demo_client.get("/api/admin/actions")
        updated = next((a for a in actions_after.json()["actions"] if a["token"] == token), None)
        assert updated is not None
        assert updated["reconciliation_status"] == "reconciled"

    @pytest.mark.asyncio
    async def test_bulk_cod_campaign_batch_and_opt_in_validation(
        self, demo_client: httpx.AsyncClient
    ) -> None:
        batch_res = await demo_client.post(
            "/api/admin/campaigns/batch",
            json={
                "campaign_id": "festive-cod-batch-01",
                "items": [
                    {
                        "order_name": "#1043",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "opted_in": True,
                    },
                    {
                        "order_name": "#1046",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "opted_in": True,
                    },
                ],
            },
        )
        assert batch_res.status_code == 200
        data = batch_res.json()
        assert data["campaign_id"] == "festive-cod-batch-01"
        assert data["processed"] == 2
        statuses = {r["order_name"]: r["status"] for r in data["results"]}
        assert statuses == {"#1043": "sent", "#1046": "skipped"}

        # opted_in=False must be rejected with HTTP 422.
        bad_res = await demo_client.post(
            "/api/admin/campaigns/batch",
            json={
                "campaign_id": "festive-cod-batch-02",
                "items": [
                    {
                        "order_name": "#1043",
                        "recipient": DEMO_CUSTOMER_PHONE,
                        "opted_in": False,
                    }
                ],
            },
        )
        assert bad_res.status_code == 422

    @pytest.mark.asyncio
    async def test_sandbox_reset_restores_order_tags(self, demo_client: httpx.AsyncClient) -> None:
        # Confirm COD on #1043 first so its tags are mutated.
        prompt_res = await demo_client.post(
            "/api/admin/sandbox/message",
            json={"text": "confirm COD for #1043"},
        )
        button_id = prompt_res.json()["outbound"][0]["buttons"][0]["id"]
        tap_res = await demo_client.post(
            "/api/admin/sandbox/button",
            json={"button_id": button_id},
        )
        assert "bhashacart-cod-confirmed" in _order_by_name(tap_res.json()["orders"], "#1043")["tags"]

        # Reset sandbox and confirm #1043 tags are restored to unconfirmed state.
        reset_res = await demo_client.post("/api/admin/sandbox/reset")
        assert reset_res.status_code == 200
        reset_data = reset_res.json()
        assert reset_data["reset"] is True
        order_1043 = _order_by_name(reset_data["orders"], "#1043")
        assert "bhashacart-cod-confirmed" not in order_1043["tags"]
        assert order_1043["cod_eligible"] is True


class TestProductionAdminAuthGuard:
    @pytest.mark.asyncio
    async def test_admin_overview_requires_bearer_token_when_demo_mode_disabled(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("DEMO_MODE", "false")
        monkeypatch.setenv("ADMIN_API_TOKEN", "super-secret-admin")
        settings.cache_clear()
        stores.cache_clear()

        previous_demo = getattr(app.state, "demo", None)
        app.state.demo = None
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                no_auth = await client.get("/api/admin/overview")
                assert no_auth.status_code == 401

                wrong_auth = await client.get(
                    "/api/admin/overview",
                    headers={"Authorization": "Bearer wrong-token"},
                )
                assert wrong_auth.status_code == 401
        finally:
            app.state.demo = previous_demo
            settings.cache_clear()
            stores.cache_clear()


class TestCLISmoke:
    def test_cli_verify_config_in_demo_mode(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setenv("DEMO_MODE", "true")
        settings.cache_clear()
        stores.cache_clear()

        rc = cli_main(["verify-config"])
        out = capsys.readouterr().out
        assert rc == 0
        assert "DEMO_MODE" in out
        assert "Configuration verified successfully." in out

    def test_cli_benchmark_three_iterations(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setenv("DEMO_MODE", "true")
        settings.cache_clear()
        stores.cache_clear()

        rc = cli_main(["benchmark", "--iterations", "3"])
        out = capsys.readouterr().out
        assert rc == 0
        assert "Overall Warm Path:" in out
        assert "PASS" in out
