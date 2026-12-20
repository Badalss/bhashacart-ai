from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import httpx
import pytest

from app.ai_orchestrator import (
    COPY,
    Orchestrator,
    gemini_intent_schema,
    normalize_digits,
    order_evidence,
    rank_faqs,
)
from app.config import Store
from app.schemas import PendingAction, WhatsAppMessage
from app.whatsapp import MAX_AUDIO, WhatsApp
from tests.conftest import (
    TEST_PHONE_ID,
    TEST_SENDER,
    TEST_STORE_ID,
    FakeGeminiClient,
    FakeRedis,
    FakeRepo,
)


def _unit_vec(index: int, dim: int = 768) -> list[float]:
    vec = [0.0] * dim
    vec[index] = 1.0
    return vec


def _make_order(
    *,
    order_id: str = "gid://shopify/Order/1042",
    name: str = "#1042",
    phone: str = "+91 98765-43210",
    cancelled_at: str | None = None,
    financial_status: str = "PENDING",
    fulfillment_status: str = "IN_PROGRESS",
    gateways: list[str] | None = None,
    tags: list[str] | None = None,
    tracking: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    return {
        "id": order_id,
        "name": name,
        "phone": phone,
        "shippingAddress": None,
        "cancelledAt": cancelled_at,
        "displayFinancialStatus": financial_status,
        "displayFulfillmentStatus": fulfillment_status,
        "paymentGatewayNames": gateways if gateways is not None else ["Cash on Delivery (COD)"],
        "tags": tags if tags is not None else [],
        "fulfillments": [{"trackingInfo": tracking}] if tracking else [],
    }


def _text_msg(body: str, msg_id: str = "wamid.txt.1", sender: str = TEST_SENDER) -> WhatsAppMessage:
    return WhatsAppMessage.model_validate(
        {"id": msg_id, "from": sender, "type": "text", "text": {"body": body}}
    )


def _audio_msg(media_id: str = "555666777", msg_id: str = "wamid.aud.1") -> WhatsAppMessage:
    return WhatsAppMessage.model_validate(
        {"id": msg_id, "from": TEST_SENDER, "type": "audio", "audio": {"id": media_id}}
    )


def _interactive_msg(
    button_id: str, msg_id: str = "wamid.int.1", sender: str = TEST_SENDER
) -> WhatsAppMessage:
    return WhatsAppMessage.model_validate(
        {
            "id": msg_id,
            "from": sender,
            "type": "interactive",
            "interactive": {"type": "button_reply", "button_reply": {"id": button_id}},
        }
    )


class _Router:
    """Deterministic httpx.MockTransport router recording outbound HTTP calls."""

    def __init__(self) -> None:
        self.whatsapp_messages: list[dict[str, Any]] = []
        self.whatsapp_uploads: list[httpx.Request] = []
        self.shopify_calls: list[dict[str, Any]] = []
        self.sarvam_asr_calls: list[httpx.Request] = []
        self.sarvam_tts_calls: list[dict[str, Any]] = []

        self.order_find_nodes: list[dict[str, Any]] = []
        self.order_by_id: dict[str, Any] | None = None
        self.tags_add_response: dict[str, Any] = {
            "data": {"tagsAdd": {"node": {"id": "gid://shopify/Order/1042"}, "userErrors": []}}
        }
        self.tags_add_status: int = 200
        self.media_url: str = "https://lookaside.fbsbx.com/whatsapp/media/555666777"
        self.media_bytes: bytes = b"OggS-fake-audio"
        self.media_mime: str = "audio/ogg"
        self.sarvam_asr_payload: dict[str, Any] = {
            "transcript": "Mera order #1042 kahan hai",
            "language_code": "hi-IN",
            "confidence": 0.95,
        }
        self.sarvam_tts_bytes: bytes = b"ID3-fake-mp3-audio"

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)

        if "myshopify.com/admin/api/" in url:
            body = json.loads(request.content.decode("utf-8"))
            self.shopify_calls.append(body)
            query = body["query"]
            if "orders(first: 10" in query:
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "orders": {
                                "pageInfo": {"hasNextPage": False},
                                "nodes": self.order_find_nodes,
                            }
                        }
                    },
                )
            if "order(id: $id)" in query:
                return httpx.Response(200, json={"data": {"order": self.order_by_id}})
            if "tagsAdd(" in query:
                return httpx.Response(self.tags_add_status, json=self.tags_add_response)
            raise AssertionError(f"Unexpected Shopify query: {query}")

        if url.endswith(f"/{TEST_PHONE_ID}/messages"):
            self.whatsapp_messages.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"messages": [{"id": "wamid.out.1"}]})

        if url.endswith(f"/{TEST_PHONE_ID}/media"):
            self.whatsapp_uploads.append(request)
            return httpx.Response(200, json={"id": "uploaded-media-id-99"})

        if "graph.facebook.com" in url and request.method == "GET":
            return httpx.Response(200, json={"url": self.media_url})

        if url == self.media_url and request.method == "GET":
            return httpx.Response(
                200,
                content=self.media_bytes,
                headers={"Content-Type": self.media_mime},
            )

        if url == "https://api.sarvam.ai/speech-to-text":
            self.sarvam_asr_calls.append(request)
            return httpx.Response(200, json=self.sarvam_asr_payload)

        if url == "https://api.sarvam.ai/text-to-speech/stream":
            self.sarvam_tts_calls.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, content=self.sarvam_tts_bytes)

        raise AssertionError(f"Unexpected HTTP request: {request.method} {url}")


# ---------------------------------------------------------------------------
# Pure helper tests
# ---------------------------------------------------------------------------


class TestHelpers:
    def test_normalize_digits_indic_and_ascii(self) -> None:
        assert normalize_digits("ऑर्डर #१०४२") == "ऑर्डर #1042"  # Devanagari
        assert normalize_digits("অর্ডার ১০৪২") == "অর্ডার 1042"  # Bengali
        assert normalize_digits("ஆர்டர் \u0be7\u0be6\u0bea\u0be8") == "ஆர்டர் 1042"  # Tamil
        assert normalize_digits("Order #1042") == "Order #1042"  # ASCII

    def test_order_evidence_core_cases(self) -> None:
        assert order_evidence("Where is #1042?", "#1042") is True
        assert order_evidence("Where is #1042?", "1042") is True
        assert order_evidence("Check order 1042 please", "#1042") is True
        assert order_evidence("Check order 1042 please", "1042") is True
        # Multi-order rejection
        assert order_evidence("Check #1042 and #1043", "#1042") is False
        # Hallucinated order rejection
        assert order_evidence("Where is my order?", "#1042") is False
        assert order_evidence("Order #9999 status", "#1042") is False

    def test_order_evidence_ignores_everyday_numbers(self) -> None:
        assert order_evidence("Order #1042 2 din se pending hai", "#1042") is True

    def test_rank_faqs_ordering_runner_up_and_zero_vector_safety(self) -> None:
        v_query = [1.0, 0.0, 0.0]
        bucket = [
            ("zero-vec", [0.0, 0.0, 0.0]),
            ("second-best", [0.6, 0.8, 0.0]),  # cos = 0.6
            ("best-match", [1.0, 0.0, 0.0]),  # cos = 1.0
        ]
        result = rank_faqs(bucket, v_query)
        assert result is not None
        answer, score, runner_up = result
        assert answer == "best-match"
        assert score == pytest.approx(1.0)
        assert runner_up == pytest.approx(0.6)

        assert rank_faqs([("only", [1.0, 0.0, 0.0])], v_query) == ("only", pytest.approx(1.0), None)
        assert rank_faqs([("zero", [0.0, 0.0, 0.0])], v_query) is None
        assert rank_faqs([], v_query) is None

    def test_gemini_intent_schema_structure(self) -> None:
        schema = gemini_intent_schema()
        assert schema["type"] == "object"
        assert schema["required"] == ["intent"]
        assert schema["additionalProperties"] is False

        variants = schema["properties"]["intent"]["anyOf"]
        assert len(variants) == 5
        kinds = set()
        for variant in variants:
            assert variant["type"] == "object"
            assert variant["additionalProperties"] is False
            kinds.update(variant["properties"]["kind"]["enum"])
        assert kinds == {
            "check_order",
            "confirm_cod",
            "initiate_return",
            "escalate_to_human",
            "faq",
        }


# ---------------------------------------------------------------------------
# Orchestrator.live() & Orchestrator.bulk() end-to-end flows
# ---------------------------------------------------------------------------


class TestOrchestratorFlows:
    @pytest.mark.asyncio
    async def test_live_text_order_tracking_owned_and_unowned(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        router.order_find_nodes = [
            _make_order(
                name="#1042",
                phone="+91 98765-43210",
                fulfillment_status="FULFILLED",
                tracking=[{"company": "Delhivery", "number": "DLV9988"}],
            )
        ]
        fake_gemini.enqueue_intent(
            {"kind": "check_order", "locale": "en-IN", "ambiguous": False, "order_name": "#1042"}
        )

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]
            await orch.live(TEST_PHONE_ID, test_store, _text_msg("Where is #1042?"))

            assert len(router.whatsapp_messages) == 1
            sent = router.whatsapp_messages[0]
            assert sent["type"] == "text"
            assert "#1042" in sent["text"]["body"]
            assert "FULFILLED" in sent["text"]["body"]
            assert "Delhivery DLV9988" in sent["text"]["body"]

            # Unowned order -> clarification buttons
            router.whatsapp_messages.clear()
            router.order_find_nodes = [_make_order(name="#1042", phone="+91 90000-00000")]
            fake_gemini.enqueue_intent(
                {"kind": "check_order", "locale": "en-IN", "ambiguous": False, "order_name": "#1042"}
            )
            await orch.live(TEST_PHONE_ID, test_store, _text_msg("Where is #1042?", msg_id="wamid.2"))

            assert len(router.whatsapp_messages) == 1
            clarify = router.whatsapp_messages[0]
            assert clarify["type"] == "interactive"
            assert clarify["interactive"]["action"]["buttons"][0]["reply"]["id"] == "support"

    @pytest.mark.asyncio
    async def test_live_faq_cache_miss_then_cache_hit(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        q_vec = _unit_vec(0)
        other_vec = _unit_vec(1)
        fake_gemini.embedding_vector = q_vec
        fake_repo.faq_result = ("Free shipping on orders above Rs 499.", 0.95, 0.70)
        fake_repo.faq_bucket_result = [
            ("Free shipping on orders above Rs 499.", q_vec),
            ("Express shipping costs Rs 99.", other_vec),
        ]

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]

            # 1) Cache miss -> queries repo.faq & repo.faq_bucket, writes Redis cache, replies
            fake_gemini.enqueue_intent(
                {"kind": "faq", "locale": "en-IN", "ambiguous": False, "topic": "shipping"}
            )
            await orch.live(TEST_PHONE_ID, test_store, _text_msg("What is your shipping policy?"))

            assert len(fake_repo.faq_calls) == 1
            assert len(fake_repo.faq_bucket_calls) == 1
            assert router.whatsapp_messages[-1]["text"]["body"] == "Free shipping on orders above Rs 499."

            cache_key = f"faq:v2:{TEST_STORE_ID}:en-IN:shipping:gemini-embedding-001"
            assert await fake_redis.exists(cache_key) == 1

            # 2) Cache hit -> skips pgvector (repo.faq stays at 1), replies from cached bucket
            fake_gemini.enqueue_intent(
                {"kind": "faq", "locale": "en-IN", "ambiguous": False, "topic": "shipping"}
            )
            await orch.live(
                TEST_PHONE_ID, test_store, _text_msg("Do you offer free shipping?", msg_id="wamid.2")
            )

            assert len(fake_repo.faq_calls) == 1
            assert router.whatsapp_messages[-1]["text"]["body"] == "Free shipping on orders above Rs 499."

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        ("message_text", "faq_result", "expect_embed"),
        [
            ("What is your return policy?", ("Some answer", 0.80, None), True),  # below 0.88
            ("What is your return policy?", ("Some answer", 0.92, 0.90), True),  # margin 0.02 < 0.04
            ("Email me policy at a@b.com", ("Some answer", 0.99, None), False),  # PII email
            ("Call me at 9876543210 about shipping", ("Some answer", 0.99, None), False),  # PII digits
        ],
    )
    async def test_live_faq_low_score_narrow_margin_and_pii_trigger_handoff(
        self,
        test_store: Store,
        fake_redis: FakeRedis,
        fake_repo: FakeRepo,
        fake_gemini: FakeGeminiClient,
        message_text: str,
        faq_result: tuple[str, float, float | None],
        expect_embed: bool,
    ) -> None:
        router = _Router()
        fake_repo.faq_result = faq_result
        fake_repo.faq_bucket_result = []
        fake_gemini.enqueue_intent(
            {"kind": "faq", "locale": "en-IN", "ambiguous": False, "topic": "returns"}
        )

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]
            await orch.live(TEST_PHONE_ID, test_store, _text_msg(message_text))

        assert len(fake_repo.handoffs) == 1
        assert fake_repo.handoffs[0][3] == "no_grounded_faq"
        assert (len(fake_gemini.embed_calls) > 0) is expect_embed
        assert router.whatsapp_messages[-1]["text"]["body"] == COPY["en-IN"][2]

    @pytest.mark.asyncio
    async def test_live_voice_high_confidence_transcribes_and_uploads_tts_audio(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        router.sarvam_asr_payload = {
            "transcript": "Mera order #1042 kahan hai",
            "language_code": "hi-IN",
            "confidence": 0.94,
        }
        router.order_find_nodes = [_make_order(name="#1042", fulfillment_status="FULFILLED")]
        fake_gemini.enqueue_intent(
            {"kind": "check_order", "locale": "hi-IN", "ambiguous": False, "order_name": "#1042"}
        )

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]
            await orch.live(TEST_PHONE_ID, test_store, _audio_msg())

        assert len(router.sarvam_asr_calls) == 1
        assert len(router.sarvam_tts_calls) == 1
        assert len(router.whatsapp_uploads) == 1
        assert router.whatsapp_messages[-1]["type"] == "audio"
        assert router.whatsapp_messages[-1]["audio"] == {"id": "uploaded-media-id-99"}

    @pytest.mark.asyncio
    async def test_live_voice_low_confidence_clarifies_without_calling_llm(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        router.sarvam_asr_payload = {
            "transcript": "order 1042",
            "language_code": "hi-IN",
            "confidence": 0.65,
        }

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]
            await orch.live(TEST_PHONE_ID, test_store, _audio_msg())

        assert fake_gemini.classify_calls == []
        assert router.whatsapp_messages[-1]["type"] == "interactive"
        assert router.whatsapp_messages[-1]["interactive"]["action"]["buttons"][0]["reply"]["id"] == "support"

    @pytest.mark.asyncio
    async def test_live_voice_unknown_confidence_allows_check_order_but_blocks_mutations(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        router.sarvam_asr_payload = {
            "transcript": "Order #1042",
            "language_code": "en-IN",
            "confidence": None,
        }
        router.order_find_nodes = [_make_order(name="#1042", fulfillment_status="FULFILLED")]

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]

            # check_order with verbatim #1042 allowed -> voice reply
            fake_gemini.enqueue_intent(
                {"kind": "check_order", "locale": "en-IN", "ambiguous": False, "order_name": "#1042"}
            )
            await orch.live(TEST_PHONE_ID, test_store, _audio_msg(msg_id="wamid.unk.1"))
            assert router.whatsapp_messages[-1]["type"] == "audio"

            # confirm_cod with confidence=None blocked into clarification buttons
            for mutation_kind in ("confirm_cod", "initiate_return"):
                router.whatsapp_messages.clear()
                router.shopify_calls.clear()
                fake_gemini.enqueue_intent(
                    {"kind": mutation_kind, "locale": "en-IN", "ambiguous": False, "order_name": "#1042"}
                )
                await orch.live(TEST_PHONE_ID, test_store, _audio_msg(msg_id=f"wamid.{mutation_kind}"))
                assert router.shopify_calls == []
                assert router.whatsapp_messages[-1]["type"] == "interactive"
                assert (
                    router.whatsapp_messages[-1]["interactive"]["action"]["buttons"][0]["reply"]["id"]
                    == "support"
                )

    @pytest.mark.asyncio
    async def test_live_ambiguous_clarifies_and_escalate_records_handoff(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]

            fake_gemini.enqueue_intent(
                {"kind": "check_order", "locale": "ta-IN", "ambiguous": True, "order_name": "#1042"}
            )
            await orch.live(TEST_PHONE_ID, test_store, _text_msg("order?", msg_id="wamid.amb"))
            assert router.whatsapp_messages[-1]["type"] == "interactive"
            assert router.whatsapp_messages[-1]["interactive"]["body"]["text"] == COPY["ta-IN"][0]

            fake_gemini.enqueue_intent(
                {"kind": "escalate_to_human", "locale": "bn-IN", "ambiguous": False}
            )
            await orch.live(TEST_PHONE_ID, test_store, _text_msg("talk to manager", msg_id="wamid.esc"))
            assert fake_repo.handoffs[-1] == (UUID(TEST_STORE_ID), "wamid.esc", TEST_SENDER, "no_safe_tool")
            assert router.whatsapp_messages[-1]["text"]["body"] == COPY["bn-IN"][2]

    @pytest.mark.asyncio
    async def test_interactive_button_flows_support_cod_idempotency_failure_and_mismatch(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        router = _Router()
        router.order_by_id = _make_order(order_id="gid://shopify/Order/1042", name="#1042")

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]

            # 1) support button -> handoff
            await orch.live(TEST_PHONE_ID, test_store, _interactive_msg("support", msg_id="wamid.sup"))
            assert fake_repo.handoffs[-1] == (
                UUID(TEST_STORE_ID),
                "wamid.sup",
                TEST_SENDER,
                "customer_requested",
            )

            # 2) apply:<token> valid confirm_cod -> claim -> tagsAdd -> finish -> confirmed
            button_id = await orch.put_action(
                test_store,
                PendingAction(
                    sender=TEST_SENDER,
                    kind="confirm_cod",
                    order_id="gid://shopify/Order/1042",
                    locale="en-IN",
                ),
            )
            await orch.live(TEST_PHONE_ID, test_store, _interactive_msg(button_id, msg_id="wamid.cod1"))
            tags_add_calls = [c for c in router.shopify_calls if "tagsAdd(" in c["query"]]
            assert len(tags_add_calls) == 1
            assert len(fake_repo.finish_calls) == 1
            assert router.whatsapp_messages[-1]["text"]["body"] == COPY["en-IN"][6]

            # 3) Clicking exact same button twice -> idempotent 'done', no second Shopify mutation
            await orch.live(TEST_PHONE_ID, test_store, _interactive_msg(button_id, msg_id="wamid.cod2"))
            tags_add_calls = [c for c in router.shopify_calls if "tagsAdd(" in c["query"]]
            assert len(tags_add_calls) == 1
            assert router.whatsapp_messages[-1]["text"]["body"] == COPY["en-IN"][6]

            # 4) Sender mismatch -> clarification buttons, no Shopify call
            router.shopify_calls.clear()
            await orch.live(
                TEST_PHONE_ID,
                test_store,
                _interactive_msg(button_id, msg_id="wamid.bad", sender="919111111111"),
            )
            assert router.shopify_calls == []
            assert router.whatsapp_messages[-1]["type"] == "interactive"

            # 5) Shopify mutation failure -> leaves claim pending & creates action_needs_reconciliation handoff
            router.order_by_id = _make_order(order_id="gid://shopify/Order/2042", name="#2042")
            router.tags_add_response = {
                "data": {"tagsAdd": {"node": None, "userErrors": [{"message": "locked"}]}}
            }
            fail_btn = await orch.put_action(
                test_store,
                PendingAction(
                    sender=TEST_SENDER,
                    kind="confirm_cod",
                    order_id="gid://shopify/Order/2042",
                    locale="en-IN",
                ),
            )
            prev_finishes = len(fake_repo.finish_calls)
            await orch.live(TEST_PHONE_ID, test_store, _interactive_msg(fail_btn, msg_id="wamid.fail1"))
            assert len(fake_repo.finish_calls) == prev_finishes
            assert fake_repo.handoffs[-1] == (
                UUID(TEST_STORE_ID),
                "wamid.fail1",
                TEST_SENDER,
                "action_needs_reconciliation",
            )
            # Second click sees unfinished claim -> 'review' -> handoff without retrying mutation
            router.shopify_calls.clear()
            await orch.live(TEST_PHONE_ID, test_store, _interactive_msg(fail_btn, msg_id="wamid.fail2"))
            assert not any("tagsAdd(" in c["query"] for c in router.shopify_calls)
            assert fake_repo.handoffs[-1][3] == "action_needs_reconciliation"

    @pytest.mark.asyncio
    async def test_bulk_cod_sends_template_for_eligible_and_skips_ineligible_or_unowned(
        self, test_store: Store, fake_redis: FakeRedis, fake_repo: FakeRepo, fake_gemini: FakeGeminiClient
    ) -> None:
        from app.schemas import BulkCODJob

        router = _Router()
        job = BulkCODJob(
            campaign_id="camp_1", order_name="#1042", recipient=TEST_SENDER, opted_in=True
        )

        async with httpx.AsyncClient(transport=httpx.MockTransport(router.handle)) as http:
            orch = Orchestrator(http, fake_redis, fake_repo, fake_gemini)  # type: ignore[arg-type]

            # Eligible owned order -> sends WhatsApp COD template with quick_reply apply:<token>
            router.order_find_nodes = [_make_order(name="#1042", phone="+91 98765-43210")]
            await orch.bulk(TEST_PHONE_ID, test_store, job)
            assert len(router.whatsapp_messages) == 1
            msg = router.whatsapp_messages[0]
            assert msg["type"] == "template"
            assert msg["template"]["name"] == "cod_verify_v1"
            payload_token = msg["template"]["components"][1]["parameters"][0]["payload"]
            assert payload_token.startswith("apply:")
            redis_key = f"action:{TEST_STORE_ID}:{payload_token.split(':', 1)[1]}"
            assert await fake_redis.exists(redis_key) == 1

            # Ineligible (PAID) order -> skipped
            router.whatsapp_messages.clear()
            router.order_find_nodes = [
                _make_order(name="#1042", phone="+91 98765-43210", financial_status="PAID")
            ]
            await orch.bulk(TEST_PHONE_ID, test_store, job)
            assert router.whatsapp_messages == []

            # Unowned order -> skipped
            router.order_find_nodes = [_make_order(name="#1042", phone="+91 90000-00000")]
            await orch.bulk(TEST_PHONE_ID, test_store, job)
            assert router.whatsapp_messages == []


# ---------------------------------------------------------------------------
# WhatsApp.download() security & validation guards
# ---------------------------------------------------------------------------


class TestWhatsAppDownload:
    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "bad_url",
        [
            "https://evil.example.com/audio.ogg",
            "http://lookaside.fbsbx.com/audio.ogg",
            "https://lookaside.fbsbx.com:8443/audio.ogg",
        ],
    )
    async def test_download_rejects_non_meta_host_ssrf_guard(
        self, test_store: Store, bad_url: str
    ) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"url": bad_url})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)
            with pytest.raises(ValueError, match="unexpected WhatsApp media host"):
                await wa.download("123456")

    @pytest.mark.asyncio
    async def test_download_rejects_unsupported_mime(self, test_store: Store) -> None:
        media_url = "https://lookaside.fbsbx.com/media/1"

        def handler(request: httpx.Request) -> httpx.Response:
            if str(request.url) == media_url:
                return httpx.Response(200, content=b"<html>nope</html>", headers={"Content-Type": "text/html"})
            return httpx.Response(200, json={"url": media_url})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)
            with pytest.raises(ValueError, match="unsupported WhatsApp audio"):
                await wa.download("123456")

    @pytest.mark.asyncio
    async def test_download_rejects_oversized_audio(self, test_store: Store) -> None:
        media_url = "https://lookaside.fbsbx.com/media/big"

        def handler(request: httpx.Request) -> httpx.Response:
            if str(request.url) == media_url:
                return httpx.Response(
                    200,
                    content=b"a" * (MAX_AUDIO + 1),
                    headers={"Content-Type": "audio/ogg"},
                )
            return httpx.Response(200, json={"url": media_url})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)
            with pytest.raises(ValueError, match="exceeds processing limit"):
                await wa.download("123456")

    @pytest.mark.asyncio
    async def test_download_valid_audio_normalizes_octet_stream(self, test_store: Store) -> None:
        media_url = "https://lookaside.fbsbx.com/media/ok"

        def handler(request: httpx.Request) -> httpx.Response:
            if str(request.url) == media_url:
                return httpx.Response(
                    200,
                    content=b"OggS-bytes",
                    headers={"Content-Type": "application/octet-stream"},
                )
            return httpx.Response(200, json={"url": media_url})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            wa = WhatsApp(http, TEST_PHONE_ID, test_store)
            audio, mime = await wa.download("123456")
            assert audio == b"OggS-bytes"
            assert mime == "audio/ogg"
