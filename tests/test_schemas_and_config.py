from __future__ import annotations

import json
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.config import settings, stores
from app.schemas import (
    BulkCODJob,
    CheckOrderIntent,
    ConfirmCODIntent,
    EscalateToHumanIntent,
    FAQIntent,
    InitiateReturnIntent,
    IntentAdapter,
    PendingAction,
    WhatsAppWebhook,
)
from tests.conftest import TEST_PHONE_ID, TEST_SENDER, TEST_STORE_ID


def _wrap_webhook(message: dict, extra_top: dict | None = None) -> dict:
    payload: dict = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "waba-entry-1",  # extra field ignored
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "messaging_product": "whatsapp",  # extra field ignored
                            "metadata": {
                                "phone_number_id": TEST_PHONE_ID,
                                "display_phone_number": "15550001234",  # extra field ignored
                            },
                            "messages": [message],
                        },
                    }
                ],
            }
        ],
    }
    if extra_top:
        payload.update(extra_top)
    return payload


class TestWhatsAppWebhook:
    def test_valid_text_message_and_ignores_extra_envelope_fields(self) -> None:
        raw = _wrap_webhook(
            {
                "id": "wamid.text.1",
                "from": TEST_SENDER,
                "timestamp": "1730000000",  # extra field
                "type": "text",
                "text": {"body": "Where is order #1042?", "preview_url": False},
            },
            extra_top={"meta_extra_envelope": {"nested": True}},
        )
        webhook = WhatsAppWebhook.model_validate(raw)
        msg = webhook.entry[0].changes[0].value.messages[0]
        assert msg.id == "wamid.text.1"
        assert msg.sender == TEST_SENDER
        assert msg.type == "text"
        assert msg.text is not None and msg.text.body == "Where is order #1042?"

    def test_valid_audio_message(self) -> None:
        raw = _wrap_webhook(
            {
                "id": "wamid.audio.1",
                "from": TEST_SENDER,
                "type": "audio",
                "audio": {"id": "998877665544", "mime_type": "audio/ogg", "voice": True},
            }
        )
        webhook = WhatsAppWebhook.model_validate(raw)
        msg = webhook.entry[0].changes[0].value.messages[0]
        assert msg.audio is not None and msg.audio.id == "998877665544"

    def test_valid_interactive_button_reply(self) -> None:
        raw = _wrap_webhook(
            {
                "id": "wamid.int.1",
                "from": TEST_SENDER,
                "type": "interactive",
                "interactive": {
                    "type": "button_reply",
                    "button_reply": {"id": "support", "title": "Talk to support"},
                },
            }
        )
        webhook = WhatsAppWebhook.model_validate(raw)
        msg = webhook.entry[0].changes[0].value.messages[0]
        assert msg.interactive is not None
        assert msg.interactive.button_reply is not None
        assert msg.interactive.button_reply.id == "support"

    def test_valid_template_button(self) -> None:
        raw = _wrap_webhook(
            {
                "id": "wamid.btn.1",
                "from": TEST_SENDER,
                "type": "button",
                "button": {"payload": "apply:" + "a" * 32, "text": "Confirm"},
            }
        )
        webhook = WhatsAppWebhook.model_validate(raw)
        msg = webhook.entry[0].changes[0].value.messages[0]
        assert msg.button is not None and msg.button.payload == "apply:" + "a" * 32

    @pytest.mark.parametrize("msg_type", ["text", "audio", "interactive", "button"])
    def test_missing_body_fails_validation(self, msg_type: str) -> None:
        raw = _wrap_webhook({"id": f"wamid.missing.{msg_type}", "from": TEST_SENDER, "type": msg_type})
        with pytest.raises(ValidationError, match="message body missing"):
            WhatsAppWebhook.model_validate(raw)

    def test_invalid_webhook_object_rejected(self) -> None:
        raw = _wrap_webhook(
            {"id": "wamid.1", "from": TEST_SENDER, "type": "text", "text": {"body": "hi"}}
        )
        raw["object"] = "page"
        with pytest.raises(ValidationError):
            WhatsAppWebhook.model_validate(raw)


class TestIntentAdapter:
    @pytest.mark.parametrize(
        ("payload", "expected_cls"),
        [
            (
                {"kind": "check_order", "locale": "hi-IN", "ambiguous": False, "order_name": "#1042"},
                CheckOrderIntent,
            ),
            (
                {"kind": "confirm_cod", "locale": "ta-IN", "ambiguous": False, "order_name": "BC-1042"},
                ConfirmCODIntent,
            ),
            (
                {"kind": "initiate_return", "locale": "bn-IN", "ambiguous": False, "order_name": "1042"},
                InitiateReturnIntent,
            ),
            (
                {"kind": "escalate_to_human", "locale": "en-IN", "ambiguous": True},
                EscalateToHumanIntent,
            ),
            (
                {"kind": "faq", "locale": "hi-IN", "ambiguous": False, "topic": "shipping"},
                FAQIntent,
            ),
        ],
    )
    def test_discriminates_all_five_intents(self, payload: dict, expected_cls: type) -> None:
        parsed = IntentAdapter.validate_python(payload)
        assert isinstance(parsed, expected_cls)

    def test_rejects_extra_fields(self) -> None:
        with pytest.raises(ValidationError):
            IntentAdapter.validate_python(
                {
                    "kind": "escalate_to_human",
                    "locale": "en-IN",
                    "ambiguous": False,
                    "unexpected": "nope",
                }
            )

    @pytest.mark.parametrize("bad_order", ["", "#", "# 1042", "1042 OR 1=1", "-1042", "A" * 33])
    def test_rejects_invalid_order_names(self, bad_order: str) -> None:
        with pytest.raises(ValidationError):
            IntentAdapter.validate_python(
                {
                    "kind": "check_order",
                    "locale": "en-IN",
                    "ambiguous": False,
                    "order_name": bad_order,
                }
            )

    @pytest.mark.parametrize("bad_locale", ["en-US", "fr-FR", "hi", ""])
    def test_rejects_invalid_locales(self, bad_locale: str) -> None:
        with pytest.raises(ValidationError):
            IntentAdapter.validate_python(
                {
                    "kind": "faq",
                    "locale": bad_locale,
                    "ambiguous": False,
                    "topic": "returns",
                }
            )

    def test_strict_type_validation_rejects_string_bool(self) -> None:
        with pytest.raises(ValidationError):
            IntentAdapter.validate_python(
                {
                    "kind": "escalate_to_human",
                    "locale": "hi-IN",
                    "ambiguous": "false",
                }
            )


class TestPendingAction:
    def test_confirm_cod_without_line_id_succeeds(self) -> None:
        action = PendingAction(
            sender=TEST_SENDER,
            kind="confirm_cod",
            order_id="gid://shopify/Order/12345",
            locale="hi-IN",
        )
        assert action.line_id is None

    def test_confirm_cod_with_line_id_forbidden(self) -> None:
        with pytest.raises(ValidationError, match="return line must accompany return actions only"):
            PendingAction(
                sender=TEST_SENDER,
                kind="confirm_cod",
                order_id="gid://shopify/Order/12345",
                locale="hi-IN",
                line_id="gid://shopify/FulfillmentLineItem/99",
            )

    def test_initiate_return_requires_line_id(self) -> None:
        with pytest.raises(ValidationError, match="return line must accompany return actions only"):
            PendingAction(
                sender=TEST_SENDER,
                kind="initiate_return",
                order_id="gid://shopify/Order/12345",
                locale="ta-IN",
            )

    def test_initiate_return_with_line_id_succeeds(self) -> None:
        action = PendingAction(
            sender=TEST_SENDER,
            kind="initiate_return",
            order_id="gid://shopify/Order/12345",
            locale="ta-IN",
            line_id="gid://shopify/FulfillmentLineItem/99",
        )
        assert action.line_id == "gid://shopify/FulfillmentLineItem/99"

    def test_invalid_order_gid_rejected(self) -> None:
        with pytest.raises(ValidationError):
            PendingAction(
                sender=TEST_SENDER,
                kind="confirm_cod",
                order_id="12345",
                locale="en-IN",
            )


class TestBulkCODJob:
    def test_valid_bulk_job(self) -> None:
        job = BulkCODJob(
            campaign_id="diwali_cod_2026",
            order_name="#1042",
            recipient=TEST_SENDER,
            opted_in=True,
        )
        assert job.opted_in is True

    def test_requires_opted_in_true(self) -> None:
        with pytest.raises(ValidationError, match="recipient opt-in is required"):
            BulkCODJob(
                campaign_id="diwali_cod_2026",
                order_name="#1042",
                recipient=TEST_SENDER,
                opted_in=False,
            )

    @pytest.mark.parametrize(
        "bad_fields",
        [
            {"campaign_id": "bad campaign!"},
            {"campaign_id": ""},
            {"order_name": "invalid order"},
            {"recipient": "+919876543210"},
            {"recipient": "123"},
        ],
    )
    def test_invalid_fields_rejected(self, bad_fields: dict) -> None:
        base = {
            "campaign_id": "camp_1",
            "order_name": "#1042",
            "recipient": TEST_SENDER,
            "opted_in": True,
        }
        base.update(bad_fields)
        with pytest.raises(ValidationError):
            BulkCODJob.model_validate(base)


class TestStoresConfig:
    def test_parses_valid_stores_json(self) -> None:
        configured = stores()
        assert TEST_PHONE_ID in configured
        store = configured[TEST_PHONE_ID]
        assert store.store_id == UUID(TEST_STORE_ID)
        assert store.shop_domain == "test-store.myshopify.com"
        assert store.cod_template == "cod_verify_v1"

    @pytest.mark.parametrize(
        "bad_json",
        [
            "{not valid json",
            json.dumps({"not-digits": {}}),
            json.dumps(
                {
                    TEST_PHONE_ID: {
                        "store_id": TEST_STORE_ID,
                        "shop_domain": "evil.example.com",  # must be *.myshopify.com
                        "shopify_token": "tok",
                        "whatsapp_token": "tok",
                        "bulk_api_token": "tok",
                    }
                }
            ),
        ],
    )
    def test_invalid_stores_json_raises_runtime_error(
        self, monkeypatch: pytest.MonkeyPatch, bad_json: str
    ) -> None:
        settings.cache_clear()
        stores.cache_clear()
        monkeypatch.setenv("STORES_JSON", bad_json)
        with pytest.raises(RuntimeError, match="STORES_JSON"):
            stores()
