from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import math
import os
import re
import secrets
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from time import time
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse, StreamingResponse
from google.genai import types
from pydantic import (
    AliasChoices,
    BaseModel,
    BeforeValidator,
    Field,
    SecretStr,
    StringConstraints,
    ValidationError,
)
from redis.exceptions import RedisError

from . import telemetry
from .ai_orchestrator import FAQ_BUCKET, PRIVATE_INPUT, rank_faqs
from .config import BULK_QUEUE, DAY, HIGH_QUEUE, Digits, Locale, Store, settings, stores
from .demo_runtime import (
    DEMO_CUSTOMER_PHONE,
    DEMO_DISPLAY_NAME,
    LOCALE_LABELS,
    DemoRuntime,
    create_demo_runtime,
    demo_embed,
    is_demo_mode,
)
from .event_bus import EVENT_BUS, format_sse, publish_event
from .integrations import (
    generate_env_template,
    get_integrations_snapshot,
    get_webhook_diagnostics,
    is_masked_placeholder,
    rows_to_csv,
    save_integration_values,
    test_provider_connection,
    test_webhook_hmac,
)
from .schemas import BulkCODJob, EventId, OrderName, WhatsAppMessage
from .whatsapp import WhatsApp

Topic = Literal["shipping", "returns", "cod", "payments", "general"]
HandoffStatus = Literal["all", "open", "resolved"]
ReconciliationStatus = Literal["pending", "completed", "reconciled", "rejected"]
ExportResource = Literal["orders", "campaigns", "handoffs", "actions", "faqs"]

_SHOP_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9-]*\.myshopify\.com$")
_DIGITS_RE = re.compile(r"^[0-9]{5,30}$")
_EXPORT_RESOURCES: frozenset[str] = frozenset({"orders", "campaigns", "handoffs", "actions", "faqs"})


def _normalize_phone_digits(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    digits = re.sub(r"[^0-9]", "", value)
    if len(digits) == 11 and digits.startswith("0"):
        digits = "91" + digits[1:]
    elif len(digits) == 10:
        digits = "91" + digits
    return digits


PhoneDigits = Annotated[Digits, BeforeValidator(_normalize_phone_digits)]


FAQ_MIN_MARGIN = 0.04
ESTIMATED_RTO_SAVING_PER_COD_INR = 350
SSE_HEARTBEAT_SECONDS = 20.0

router = APIRouter(prefix="/api/admin", tags=["admin"])


# --- Request Schemas ---


class FAQCreateRequest(BaseModel):
    store_id: str | None = None
    locale: Locale
    topic: Topic
    question: str = Field(min_length=1, max_length=4096)
    answer: str = Field(min_length=1, max_length=1024)


class FAQUpdateRequest(BaseModel):
    store_id: str | None = None
    locale: Locale | None = None
    topic: Topic | None = None
    question: str | None = Field(default=None, min_length=1, max_length=4096)
    answer: str | None = Field(default=None, min_length=1, max_length=1024)


class FAQTestMatchRequest(BaseModel):
    store_id: str | None = None
    locale: Locale
    topic: Topic
    query: str = Field(min_length=1, max_length=4096)


class ResolveHandoffRequest(BaseModel):
    store_id: str | None = None
    resolution_note: str = Field(default="", max_length=1024)


class ReconcileActionRequest(BaseModel):
    store_id: str | None = None
    provider_id: str | None = Field(default=None, max_length=255)
    reconciliation_status: ReconciliationStatus = "reconciled"


class CampaignBatchItem(BaseModel):
    order_name: OrderName
    recipient: PhoneDigits
    opted_in: bool


class CampaignBatchRequest(BaseModel):
    store_id: str | None = None
    campaign_id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
    items: list[CampaignBatchItem] = Field(min_length=1, max_length=100)


class SandboxMessageRequest(BaseModel):
    store_id: str | None = None
    sender: PhoneDigits = DEMO_CUSTOMER_PHONE
    text: str = Field(min_length=1, max_length=4096)


class SandboxVoiceRequest(BaseModel):
    store_id: str | None = None
    sender: PhoneDigits = DEMO_CUSTOMER_PHONE
    transcript: str = Field(min_length=1, max_length=4096)
    detected_locale: Locale = Field(
        default="hi-IN",
        validation_alias=AliasChoices("detected_locale", "locale"),
    )
    confidence: float | None = Field(default=0.94, ge=0.0, le=1.0)


class SandboxButtonRequest(BaseModel):
    store_id: str | None = None
    sender: PhoneDigits = DEMO_CUSTOMER_PHONE
    button_id: EventId
    button_title: str = ""


class IntegrationsUpdateRequest(BaseModel):
    store_id: str | None = None
    updates: dict[str, str] = Field(default_factory=dict)
    store_updates: dict[str, str] | None = None
    clear_keys: list[str] | None = None


class IntegrationTestRequest(BaseModel):
    overrides: dict[str, str] | None = None
    store_id: str | None = None


class WebhookSignatureTestRequest(BaseModel):
    payload_text: str
    secret_override: str | None = None
    signature: str | None = None


class StoreUpsertRequest(BaseModel):
    phone_number_id: PhoneDigits = Field(
        validation_alias=AliasChoices("phone_number_id", "phone_id")
    )
    name: str | None = Field(
        default=None,
        validation_alias=AliasChoices("name", "display_name"),
        max_length=120,
    )
    domain: str = Field(
        validation_alias=AliasChoices("domain", "shop_domain"),
        min_length=1,
        max_length=255,
    )
    locale: Locale = "hi-IN"
    cod_template: str | None = Field(default=None, max_length=128)
    cod_template_language: str | None = Field(default=None, max_length=16)
    shopify_token: str | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "shopify_token",
            "shopify_access_token",
            "shopify_admin_token",
        ),
        max_length=512,
    )
    wa_token: str | None = Field(
        default=None,
        validation_alias=AliasChoices("wa_token", "whatsapp_token"),
        max_length=512,
    )
    bulk_api_token: str | None = Field(default=None, max_length=512)


class ConversationReplyRequest(BaseModel):
    store_id: str | None = None
    body: str = Field(min_length=1, max_length=4096)
    locale: Locale = "en-IN"


class OrderActionRequest(BaseModel):
    store_id: str | None = None


class OrderTagsRequest(BaseModel):
    store_id: str | None = None
    add_tags: list[str] = Field(default_factory=list)
    remove_tags: list[str] = Field(default_factory=list)


# --- Auth & Runtime Helpers ---


def _runtime_is_demo(request: Request) -> bool:
    return getattr(request.app.state, "demo", None) is not None or is_demo_mode()


def _expected_admin_tokens() -> list[str]:
    tokens: list[str] = []
    env_token = os.getenv("ADMIN_API_TOKEN", "").strip()
    if env_token:
        tokens.append(env_token)
    cfg = settings()
    cfg_secret = getattr(cfg, "admin_api_token", None)
    if cfg_secret is not None:
        raw = (
            cfg_secret.get_secret_value()
            if hasattr(cfg_secret, "get_secret_value")
            else str(cfg_secret)
        ).strip()
        if raw and raw not in tokens:
            tokens.append(raw)
    return tokens


async def require_admin_auth(
    request: Request,
    authorization: Annotated[str, Header()] = "",
) -> None:
    if _runtime_is_demo(request):
        return
    expected_tokens = _expected_admin_tokens()
    if not expected_tokens:
        raise HTTPException(
            status_code=503,
            detail="ADMIN_API_TOKEN must be configured for production admin API access",
        )
    provided = ""
    if authorization.startswith("Bearer "):
        provided = authorization[7:].strip()
    elif request.url.path.endswith("/stream"):
        query_token = (request.query_params.get("token") or "").strip()
        if query_token:
            provided = query_token
    if not provided:
        raise HTTPException(status_code=401, detail="unauthorized")
    provided_bytes = provided.encode()
    if not any(hmac.compare_digest(provided_bytes, tok.encode()) for tok in expected_tokens):
        raise HTTPException(status_code=401, detail="unauthorized")


def _get_demo_runtime(request: Request) -> DemoRuntime | None:
    demo: DemoRuntime | None = getattr(request.app.state, "demo", None)
    if demo is not None:
        return demo
    if is_demo_mode():
        demo = create_demo_runtime()
        request.app.state.demo = demo
        return demo
    return None


def _build_demo_store_map(demo: DemoRuntime) -> dict[str, Store]:
    store_map: dict[str, Store] = {}
    for phone_id, rec in demo.state.extra_stores.items():
        if phone_id == demo.phone_id:
            store_map[phone_id] = demo.store
            continue
        try:
            store_map[phone_id] = Store(
                store_id=UUID(str(rec["store_id"])),
                shop_domain=str(rec["shop_domain"]),
                shopify_token=demo.store.shopify_token,
                whatsapp_token=demo.store.whatsapp_token,
                bulk_api_token=demo.store.bulk_api_token,
                locale=rec.get("locale", "hi-IN"),
                cod_template=rec.get("cod_template"),
                cod_template_language=str(rec.get("cod_template_language") or "hi"),
                cod_gateways=tuple(rec.get("cod_gateways") or ("Cash on Delivery (COD)",)),
            )
        except (ValidationError, ValueError):
            continue
    if not store_map:
        store_map[demo.phone_id] = demo.store
    return store_map


def _get_store_map(request: Request) -> tuple[bool, dict[str, Store], DemoRuntime | None]:
    demo = _get_demo_runtime(request)
    if demo is not None:
        return True, _build_demo_store_map(demo), demo
    try:
        configured = stores()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return False, configured, None


def _resolve_store(store_map: dict[str, Store], store_id: str | None) -> tuple[str, Store]:
    if not store_map:
        raise HTTPException(status_code=404, detail="no stores configured")
    if not store_id:
        return next(iter(store_map.items()))
    for phone_id, store in store_map.items():
        if str(store.store_id) == store_id or phone_id == store_id:
            return phone_id, store
    raise HTTPException(status_code=404, detail="store not found")


def _serialize_store(phone_id: str, store: Store, *, demo: DemoRuntime | None) -> dict[str, Any]:
    if demo is not None and phone_id in demo.state.extra_stores:
        extra = demo.state.extra_stores[phone_id]
        display_name = str(extra.get("display_name") or extra.get("name") or demo.display_name)
    elif demo is not None:
        display_name = demo.display_name
    else:
        display_name = store.shop_domain.split(".")[0].replace("-", " ").title()
    return {
        "store_id": str(store.store_id),
        "id": str(store.store_id),
        "phone_id": phone_id,
        "phone_number_id": phone_id,
        "name": display_name,
        "display_name": display_name,
        "domain": store.shop_domain,
        "shop_domain": store.shop_domain,
        "whatsapp_number": f"+{phone_id}",
        "locale_default": store.locale,
        "locale": store.locale,
        "cod_template": store.cod_template,
        "cod_template_language": store.cod_template_language,
        "cod_gateways": list(store.cod_gateways),
    }


def _safe_active_store_dict(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any] | None:
    try:
        _, store_map, demo = _get_store_map(request)
        if not store_map:
            return None
        phone_id, store = _resolve_store(store_map, store_id)
        return _serialize_store(phone_id, store, demo=demo)
    except HTTPException:
        return None


def _get_deps(request: Request, demo: DemoRuntime | None) -> tuple[Any, Any, Any, Any]:
    if demo is not None:
        return demo.redis, demo.repo, demo.ai, demo.orchestrator
    redis = getattr(request.app.state, "redis", None)
    repo = getattr(request.app.state, "repo", None)
    ai = getattr(request.app.state, "ai", None)
    orchestrator = getattr(request.app.state, "orchestrator", None)
    return redis, repo, ai, orchestrator


def _require_repo(repo: Any) -> Any:
    if repo is None:
        raise HTTPException(status_code=503, detail="repository unavailable")
    return repo


def _faq_cache_key(store_id: UUID, locale: str, topic: str, model: str) -> str:
    return f"faq:v2:{store_id}:{locale}:{topic}:{model}"


async def _get_faq_by_id(repo: Any, store_id: UUID, faq_id: UUID) -> dict[str, Any] | None:
    get_fn = getattr(repo, "get_faq", None)
    if callable(get_fn):
        return await get_fn(store_id, faq_id)
    existing_rows = await repo.list_faqs(store_id)
    return next((r for r in existing_rows if str(r["faq_id"]) == str(faq_id)), None)


async def _embed_text(
    text: str,
    *,
    task_type: Literal["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"],
    demo_mode: bool,
    ai: Any,
    model: str,
) -> list[float]:
    if demo_mode:
        return demo_embed(text)
    if ai is None:
        raise HTTPException(status_code=503, detail="Gemini client unavailable")
    response = await ai.models.embed_content(
        model=model,
        contents=text,
        config=types.EmbedContentConfig(output_dimensionality=768, task_type=task_type),
    )
    vector = response.embeddings[0].values if response.embeddings else None
    if not vector or len(vector) != 768 or not 0 < math.hypot(*vector) < math.inf:
        raise HTTPException(status_code=502, detail="invalid embedding returned by provider")
    return list(vector)


def _get_metrics_snapshot() -> dict[str, Any]:
    snapshot_fn = getattr(telemetry, "metrics_snapshot", None)
    if callable(snapshot_fn):
        return snapshot_fn()
    return {
        "budget_ms": 800,
        "warm_path_targets": [
            {"hop": "webhook_queue", "label": "Webhook + Queue", "target_ms": 30},
            {"hop": "asr", "label": "Sarvam / Bhashini ASR", "target_ms": 220},
            {"hop": "llm_ttft", "label": "Gemini Flash TTFT", "target_ms": 280},
            {"hop": "shopify_api", "label": "Shopify GraphQL", "target_ms": 120},
            {"hop": "tts_first_chunk", "label": "TTS First Chunk", "target_ms": 120},
        ],
        "hops": [],
    }


def _compute_language_breakdown(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    counts: dict[str, int] = {loc: 0 for loc in LOCALE_LABELS}
    total = 0
    for ev in events:
        loc = str(ev.get("locale") or "en-IN")
        counts[loc] = counts.get(loc, 0) + 1
        total += 1
    return [
        {
            "locale": loc,
            "label": LOCALE_LABELS.get(loc, loc),
            "count": counts[loc],
            "share": round(counts[loc] / total, 4) if total else 0.0,
        }
        for loc in ("hi-IN", "ta-IN", "bn-IN", "en-IN")
    ]


async def _queue_stats(redis: Any, *, demo_mode: bool) -> dict[str, dict[str, Any]]:
    if demo_mode and hasattr(redis, "queue_stats"):
        return redis.queue_stats()
    high_depth = 0
    bulk_depth = 0
    status = "healthy"
    if redis is not None:
        try:
            high_depth = int(await redis.zcard(HIGH_QUEUE)) if hasattr(redis, "zcard") else 0
            bulk_depth = int(await redis.zcard(BULK_QUEUE)) if hasattr(redis, "zcard") else 0
        except Exception:  # noqa: BLE001
            status = "degraded"
    else:
        status = "unavailable"
    return {
        HIGH_QUEUE: {
            "depth": high_depth,
            "workers": 32,
            "status": status,
            "oldest_age_ms": 0,
        },
        BULK_QUEUE: {
            "depth": bulk_depth,
            "workers": 2,
            "status": status,
            "oldest_age_ms": 0,
        },
    }


def _load_prod_stores_raw() -> dict[str, dict[str, Any]]:
    raw = settings().stores_json.get_secret_value().strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        str(k): dict(v)
        for k, v in parsed.items()
        if isinstance(v, dict)
    }


# --- 0. Console Bootstrap & Real-Time SSE Stream ---


@router.get("/bootstrap", dependencies=[Depends(require_admin_auth)])
async def get_bootstrap(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo = _get_demo_runtime(request)
    demo_mode = demo is not None or is_demo_mode()
    redis, _, _, _ = _get_deps(request, demo)
    results = await asyncio.gather(
        get_overview(request, store_id=store_id),
        get_stores(request),
        get_metrics(request),
        list_faqs(request, store_id=store_id),
        list_handoffs(request, store_id=store_id, status="all"),
        list_actions(request, store_id=store_id),
        list_campaigns(request, store_id=store_id),
        return_exceptions=True,
    )
    for item in results:
        if isinstance(item, BaseException) and not isinstance(item, Exception):
            raise item

    overview_res, stores_res, metrics_res, faqs_res, handoffs_res, actions_res, campaigns_res = results
    partial_errors: list[str] = []

    def _record_error(slice_name: str, exc: Exception) -> None:
        if isinstance(exc, HTTPException):
            partial_errors.append(f"{slice_name}: {exc.detail}")
        else:
            partial_errors.append(f"{slice_name}: {type(exc).__name__}")

    cfg = settings()
    if isinstance(metrics_res, Exception):
        _record_error("metrics", metrics_res)
        metrics: dict[str, Any] = _get_metrics_snapshot()
    else:
        metrics = metrics_res

    if isinstance(stores_res, Exception):
        _record_error("stores", stores_res)
        stores_data: dict[str, Any] = {
            "demo_mode": demo_mode,
            "stores": [],
            "readiness": {
                "valkey": "unavailable",
                "postgres": "unavailable",
                "gemini_model": cfg.gemini_model,
                "gemini_embedding_model": cfg.gemini_embedding_model,
                "asr_provider": cfg.asr_provider,
                "tts_provider": cfg.tts_provider,
                "otel_exporter": cfg.otel_exporter_otlp_endpoint or "disabled",
            },
        }
    else:
        stores_data = stores_res

    resolved_active_store = _safe_active_store_dict(request, store_id)
    if isinstance(overview_res, Exception):
        _record_error("overview", overview_res)
        fallback_store = resolved_active_store or {
            "store_id": "",
            "id": "",
            "phone_id": "",
            "phone_number_id": "",
            "name": "Unconfigured Store",
            "display_name": "Unconfigured Store",
            "domain": "",
            "shop_domain": "",
            "whatsapp_number": "",
            "locale_default": "hi-IN",
            "locale": "hi-IN",
            "cod_template": None,
            "cod_template_language": "hi",
            "cod_gateways": ["Cash on Delivery (COD)"],
        }
        overview: dict[str, Any] = {
            "demo_mode": demo_mode,
            "store": fallback_store,
            "kpis": {
                "cod_confirmed_count": 0,
                "cod_sent_count": 0,
                "cod_confirmation_rate": 0.0,
                "estimated_rto_saved_inr": 0,
                "open_handoffs": 0,
                "pending_reconciliations": 0,
                "faq_count": 0,
                "warm_p95_ms": 0.0,
                "budget_ms": int(metrics.get("budget_ms", 800)),
            },
            "queues": await _queue_stats(redis, demo_mode=demo_mode),
            "language_breakdown": _compute_language_breakdown([]),
            "recent_events": [],
        }
    else:
        overview = overview_res

    if isinstance(faqs_res, Exception):
        _record_error("faqs", faqs_res)
        faqs: list[dict[str, Any]] = []
    else:
        faqs = faqs_res["faqs"]

    if isinstance(handoffs_res, Exception):
        _record_error("handoffs", handoffs_res)
        handoffs: list[dict[str, Any]] = []
    else:
        handoffs = handoffs_res["handoffs"]

    if isinstance(actions_res, Exception):
        _record_error("actions", actions_res)
        actions: list[dict[str, Any]] = []
    else:
        actions = actions_res["actions"]

    if isinstance(campaigns_res, Exception):
        _record_error("campaigns", campaigns_res)
        campaigns: list[dict[str, Any]] = []
    else:
        campaigns = campaigns_res["campaigns"]

    orders = demo.serialize_orders() if demo is not None else []
    conversations = demo.list_conversations() if demo is not None else []
    active_store = (
        overview.get("store")
        if isinstance(overview, dict)
        and isinstance(overview.get("store"), dict)
        and overview["store"].get("store_id")
        else resolved_active_store
    )
    integrations = get_integrations_snapshot(active_store=active_store)
    payload: dict[str, Any] = {
        "overview": overview,
        "stores": stores_data,
        "metrics": metrics,
        "faqs": faqs,
        "handoffs": handoffs,
        "actions": actions,
        "campaigns": campaigns,
        "orders": orders,
        "conversations": conversations,
        "integrations": integrations,
    }
    if partial_errors:
        payload["partial_errors"] = partial_errors
    return payload


@router.get("/stream", dependencies=[Depends(require_admin_auth)])
async def stream_events(
    request: Request,
    store_id: str | None = None,
) -> StreamingResponse:
    demo_mode = _runtime_is_demo(request)

    async def _event_stream() -> AsyncIterator[str]:
        connected_event = {
            "id": "0",
            "type": "connected",
            "store_id": store_id,
            "ts": datetime.now(UTC).isoformat(),
            "data": {"demo_mode": demo_mode},
        }
        yield format_sse(connected_event)

        subscription = EVENT_BUS.subscribe(store_id)
        pending: asyncio.Task[dict[str, Any]] | None = None
        try:
            while True:
                if await request.is_disconnected():
                    break
                if pending is None:
                    pending = asyncio.create_task(anext(subscription))
                done, _ = await asyncio.wait({pending}, timeout=SSE_HEARTBEAT_SECONDS)
                if done:
                    event = pending.result()
                    pending = None
                    yield format_sse(event)
                else:
                    if await request.is_disconnected():
                        break
                    yield ": heartbeat\n\n"
        except (asyncio.CancelledError, StopAsyncIteration):
            pass
        finally:
            if pending is not None and not pending.done():
                pending.cancel()
                with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                    await pending
            await subscription.aclose()

    return StreamingResponse(
        _event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# --- 1. Overview ---


@router.get("/overview", dependencies=[Depends(require_admin_auth)])
async def get_overview(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    phone_id, store = _resolve_store(store_map, store_id)
    redis, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)

    has_lang_fn = hasattr(repo, "language_breakdown")
    tasks: list[Any] = [
        repo.list_faqs(store.store_id),
        repo.list_handoffs(store.store_id, status="open"),
        repo.list_actions(store.store_id),
        repo.list_campaigns(store.store_id),
        repo.list_recent_events(store.store_id, limit=25),
        _queue_stats(redis, demo_mode=demo_mode),
    ]
    if has_lang_fn:
        tasks.append(repo.language_breakdown(store.store_id))

    gathered = await asyncio.gather(*tasks)
    faqs, open_handoffs, actions, campaigns, recent_events, queues = gathered[:6]
    lang_breakdown = gathered[6] if has_lang_fn else _compute_language_breakdown(recent_events)

    cod_sent = sum(int(c.get("sent", 0)) for c in campaigns)
    cod_confirmed_from_campaigns = sum(int(c.get("confirmed", 0)) for c in campaigns)
    cod_confirmed_from_actions = sum(
        1
        for a in actions
        if a.get("kind") == "confirm_cod"
        and a.get("reconciliation_status") in {"completed", "reconciled"}
    )
    cod_confirmed = max(cod_confirmed_from_campaigns, cod_confirmed_from_actions)
    cod_sent_total = max(cod_sent, cod_confirmed)
    confirmation_rate = round(cod_confirmed / cod_sent_total, 4) if cod_sent_total else 0.0

    pending_reconciliations = sum(
        1 for a in actions if a.get("reconciliation_status") == "pending"
    )

    metrics_snap = _get_metrics_snapshot()
    warm_p95_ms = 0.0
    for hop_entry in metrics_snap.get("hops", []):
        if hop_entry.get("hop") == "live_ingress_to_response_ready":
            warm_p95_ms = float(hop_entry.get("p95_ms") or 0.0)
            break
    if warm_p95_ms == 0.0 and recent_events:
        latencies = sorted(float(ev.get("latency_ms") or 0.0) for ev in recent_events)
        idx = min(len(latencies) - 1, max(0, math.ceil(0.95 * len(latencies)) - 1))
        warm_p95_ms = round(latencies[idx], 2)

    return {
        "demo_mode": demo_mode,
        "store": _serialize_store(phone_id, store, demo=demo),
        "kpis": {
            "cod_confirmed_count": cod_confirmed,
            "cod_sent_count": cod_sent_total,
            "cod_confirmation_rate": confirmation_rate,
            "estimated_rto_saved_inr": cod_confirmed * ESTIMATED_RTO_SAVING_PER_COD_INR,
            "open_handoffs": len(open_handoffs),
            "pending_reconciliations": pending_reconciliations,
            "faq_count": len(faqs),
            "warm_p95_ms": warm_p95_ms,
            "budget_ms": int(metrics_snap.get("budget_ms", 800)),
        },
        "queues": queues,
        "language_breakdown": lang_breakdown,
        "recent_events": recent_events,
    }


# --- 2. Stores & Readiness ---


@router.get("/stores", dependencies=[Depends(require_admin_auth)])
async def get_stores(request: Request) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    redis, repo, _, _ = _get_deps(request, demo)
    cfg = settings()

    if demo_mode:
        valkey_status = "demo"
        postgres_status = "demo"
        serialized_stores = demo.list_demo_stores() if demo is not None else []
    else:
        valkey_status = "unavailable"
        if redis is not None:
            try:
                await redis.ping()
                valkey_status = "ok"
            except Exception:  # noqa: BLE001
                valkey_status = "unavailable"
        postgres_status = "ok" if repo is not None else "unavailable"
        serialized_stores = [
            _serialize_store(phone_id, store, demo=None)
            for phone_id, store in store_map.items()
        ]

    return {
        "demo_mode": demo_mode,
        "stores": serialized_stores,
        "readiness": {
            "valkey": valkey_status,
            "postgres": postgres_status,
            "gemini_model": cfg.gemini_model,
            "gemini_embedding_model": cfg.gemini_embedding_model,
            "asr_provider": cfg.asr_provider,
            "tts_provider": cfg.tts_provider,
            "otel_exporter": cfg.otel_exporter_otlp_endpoint or "disabled",
        },
    }


@router.post("/stores", dependencies=[Depends(require_admin_auth)])
async def upsert_store(
    request: Request,
    body: StoreUpsertRequest,
) -> dict[str, Any]:
    domain = (
        body.domain.strip()
        .lower()
        .removeprefix("https://")
        .removeprefix("http://")
        .split("/")[0]
    )
    if not _SHOP_DOMAIN_RE.match(domain):
        raise HTTPException(
            status_code=400,
            detail="Shopify store domain must match '<shop-name>.myshopify.com'",
        )

    demo = _get_demo_runtime(request)
    if demo is not None:
        payload: dict[str, Any] = {
            "phone_number_id": body.phone_number_id,
            "shop_domain": domain,
            "locale": body.locale,
        }
        if body.name is not None:
            payload["name"] = body.name.strip()
        if body.cod_template is not None:
            payload["cod_template"] = body.cod_template.strip() or None
        if body.cod_template_language is not None:
            payload["cod_template_language"] = body.cod_template_language.strip()
        try:
            saved_store = demo.upsert_demo_store(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        all_stores = demo.list_demo_stores()
        publish_event(
            "store_updated",
            {"action": "upserted", "store_id": str(saved_store["store_id"])},
            store_id=str(saved_store["store_id"]),
        )
        return {"store": saved_store, "stores": all_stores}

    stores_map = _load_prod_stores_raw()
    phone_id = body.phone_number_id
    existing = dict(stores_map.get(phone_id, {}))

    shopify_token = str(existing.get("shopify_token", ""))
    if body.shopify_token is not None and not is_masked_placeholder(body.shopify_token):
        shopify_token = body.shopify_token.strip()

    wa_token = str(existing.get("whatsapp_token", ""))
    if body.wa_token is not None and not is_masked_placeholder(body.wa_token):
        wa_token = body.wa_token.strip()

    bulk_api_token = str(existing.get("bulk_api_token") or secrets.token_urlsafe(24))
    if body.bulk_api_token is not None and not is_masked_placeholder(body.bulk_api_token):
        cleaned_bulk = body.bulk_api_token.strip()
        if cleaned_bulk:
            bulk_api_token = cleaned_bulk

    cod_template = (
        (body.cod_template.strip() or None)
        if body.cod_template is not None
        else existing.get("cod_template")
    )
    cod_template_language = (
        body.cod_template_language.strip()
        if body.cod_template_language and body.cod_template_language.strip()
        else str(existing.get("cod_template_language") or body.locale.split("-")[0])
    )

    record = {
        "store_id": str(existing.get("store_id") or uuid4()),
        "shop_domain": domain,
        "shopify_token": shopify_token,
        "whatsapp_token": wa_token,
        "bulk_api_token": bulk_api_token,
        "locale": body.locale,
        "cod_template": cod_template,
        "cod_template_language": cod_template_language,
        "cod_gateways": list(existing.get("cod_gateways") or ["Cash on Delivery (COD)"]),
    }

    try:
        Store.model_validate(
            {
                **record,
                "shopify_token": SecretStr(record["shopify_token"]),
                "whatsapp_token": SecretStr(record["whatsapp_token"]),
                "bulk_api_token": SecretStr(record["bulk_api_token"]),
            }
        )
    except ValidationError as exc:
        raise HTTPException(
            status_code=422, detail=exc.errors(include_context=False)
        ) from None

    stores_map[phone_id] = record
    try:
        save_integration_values(
            {"STORES_JSON": json.dumps(stores_map, separators=(",", ":"))}
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except OSError:
        raise HTTPException(
            status_code=503,
            detail="Configuration file is read-only in this deployment environment",
        ) from None

    configured = stores()
    all_stores = [_serialize_store(pid, st, demo=None) for pid, st in configured.items()]
    saved_store = _serialize_store(phone_id, configured[phone_id], demo=None)
    if body.name and body.name.strip():
        custom_name = body.name.strip()
        saved_store["name"] = custom_name
        saved_store["display_name"] = custom_name
        for entry in all_stores:
            if (
                entry.get("phone_number_id") == phone_id
                or entry.get("store_id") == saved_store["store_id"]
            ):
                entry["name"] = custom_name
                entry["display_name"] = custom_name

    publish_event(
        "store_updated",
        {"action": "upserted", "store_id": str(saved_store["store_id"])},
        store_id=str(saved_store["store_id"]),
    )
    return {"store": saved_store, "stores": all_stores}


@router.delete("/stores/{phone_number_id}", dependencies=[Depends(require_admin_auth)])
async def delete_store(
    request: Request,
    phone_number_id: str,
) -> dict[str, Any]:
    key = re.sub(r"[^0-9]", "", phone_number_id) or phone_number_id.strip()
    demo = _get_demo_runtime(request)
    if demo is not None:
        try:
            deleted = demo.delete_demo_store(key)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        if not deleted:
            raise HTTPException(status_code=404, detail="store not found")
        publish_event("store_updated", {"action": "deleted"})
        return {
            "deleted": True,
            "phone_number_id": key,
            "stores": demo.list_demo_stores(),
        }

    stores_map = _load_prod_stores_raw()
    if key not in stores_map:
        raise HTTPException(status_code=404, detail="store not found")
    if len(stores_map) <= 1:
        raise HTTPException(status_code=400, detail="Cannot delete the last active store")

    stores_map.pop(key)
    try:
        save_integration_values(
            {"STORES_JSON": json.dumps(stores_map, separators=(",", ":"))}
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except OSError:
        raise HTTPException(
            status_code=503,
            detail="Configuration file is read-only in this deployment environment",
        ) from None

    configured = stores()
    remaining = [_serialize_store(pid, st, demo=None) for pid, st in configured.items()]
    publish_event("store_updated", {"action": "deleted"})
    return {
        "deleted": True,
        "phone_number_id": key,
        "stores": remaining,
    }


# --- 3. Live Latency Telemetry ---


@router.get("/metrics", dependencies=[Depends(require_admin_auth)])
async def get_metrics(request: Request) -> dict[str, Any]:
    _get_demo_runtime(request)
    return _get_metrics_snapshot()


# --- 4. FAQ Knowledge Base & Match Tester ---


@router.get("/faqs", dependencies=[Depends(require_admin_auth)])
async def list_faqs(
    request: Request,
    store_id: str | None = None,
    locale: Locale | None = None,
    topic: Topic | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    redis, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    model = settings().gemini_embedding_model

    rows = await repo.list_faqs(store.store_id, locale=locale, topic=topic)
    cache_probe: dict[tuple[str, str], bool] = {}
    enriched: list[dict[str, Any]] = []
    for row in rows:
        loc = str(row["locale"])
        top = str(row["topic"])
        pair = (loc, top)
        if pair not in cache_probe:
            key = _faq_cache_key(store.store_id, loc, top, str(row.get("embedding_model") or model))
            if redis is not None:
                try:
                    cache_probe[pair] = bool(await redis.exists(key))
                except RedisError:
                    cache_probe[pair] = False
            else:
                cache_probe[pair] = False
        enriched.append(
            {
                "store_id": str(store.store_id),
                **row,
                "cached": cache_probe[pair],
            }
        )
    return {"faqs": enriched, "demo_mode": demo_mode}


@router.post("/faqs", status_code=201, dependencies=[Depends(require_admin_auth)])
async def create_faq(
    request: Request,
    body: FAQCreateRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    redis, repo, ai, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    model = settings().gemini_embedding_model

    vector = await _embed_text(
        body.question,
        task_type="RETRIEVAL_DOCUMENT",
        demo_mode=demo_mode,
        ai=ai,
        model=model,
    )
    created = await repo.create_faq(
        store.store_id,
        body.locale,
        body.topic,
        body.question.strip(),
        body.answer.strip(),
        model,
        vector,
    )
    if redis is not None:
        await redis.delete(_faq_cache_key(store.store_id, body.locale, body.topic, model))
    publish_event(
        "faq_updated",
        {
            "action": "created",
            "faq_id": str(created["faq_id"]),
            "locale": body.locale,
            "topic": body.topic,
        },
        store_id=str(store.store_id),
    )
    return {"store_id": str(store.store_id), **created, "cached": False}


@router.put("/faqs/{faq_id}", dependencies=[Depends(require_admin_auth)])
async def update_faq(
    request: Request,
    faq_id: str,
    body: FAQUpdateRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    redis, repo, ai, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    model = settings().gemini_embedding_model

    try:
        parsed_id = UUID(faq_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid faq_id") from None

    existing = await _get_faq_by_id(repo, store.store_id, parsed_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="FAQ not found")

    new_locale = body.locale or existing["locale"]
    new_topic = body.topic or existing["topic"]
    new_question = body.question.strip() if body.question is not None else existing["question"]
    new_answer = body.answer.strip() if body.answer is not None else existing["answer"]

    vector = await _embed_text(
        new_question,
        task_type="RETRIEVAL_DOCUMENT",
        demo_mode=demo_mode,
        ai=ai,
        model=model,
    )
    updated = await repo.update_faq(
        store.store_id,
        parsed_id,
        new_locale,
        new_topic,
        new_question,
        new_answer,
        model,
        vector,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="FAQ not found")

    if redis is not None:
        keys = {
            _faq_cache_key(store.store_id, str(existing["locale"]), str(existing["topic"]), model),
            _faq_cache_key(store.store_id, str(new_locale), str(new_topic), model),
        }
        await redis.delete(*keys)
    publish_event(
        "faq_updated",
        {
            "action": "updated",
            "faq_id": str(parsed_id),
            "locale": str(new_locale),
            "topic": str(new_topic),
        },
        store_id=str(store.store_id),
    )
    return {"store_id": str(store.store_id), **updated, "cached": False}


@router.delete("/faqs/{faq_id}", dependencies=[Depends(require_admin_auth)])
async def delete_faq(
    request: Request,
    faq_id: str,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    redis, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    model = settings().gemini_embedding_model

    try:
        parsed_id = UUID(faq_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid faq_id") from None

    existing = await _get_faq_by_id(repo, store.store_id, parsed_id)
    deleted = await repo.delete_faq(store.store_id, parsed_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="FAQ not found")

    if redis is not None and existing is not None:
        await redis.delete(
            _faq_cache_key(store.store_id, str(existing["locale"]), str(existing["topic"]), model)
        )
    publish_event(
        "faq_updated",
        {"action": "deleted", "faq_id": str(parsed_id)},
        store_id=str(store.store_id),
    )
    return {"deleted": True, "faq_id": str(parsed_id)}


@router.post("/faqs/test-match", dependencies=[Depends(require_admin_auth)])
async def test_faq_match(
    request: Request,
    body: FAQTestMatchRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    redis, repo, ai, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    cfg = settings()
    model = cfg.gemini_embedding_model
    threshold = cfg.faq_min_similarity

    if PRIVATE_INPUT.search(body.query):
        return {
            "matched": False,
            "answer": None,
            "score": 0.0,
            "runner_up_score": None,
            "threshold": threshold,
            "min_margin": FAQ_MIN_MARGIN,
            "cache_hit": False,
            "rejected_reason": "private_input_blocked",
        }

    key = _faq_cache_key(store.store_id, body.locale, body.topic, model)
    raw = await redis.get(key) if redis is not None else None
    bucket = None
    if raw is not None:
        try:
            bucket = FAQ_BUCKET.validate_json(raw)
        except ValidationError:
            raw, bucket = None, None
    cache_hit = bucket is not None

    if bucket == []:
        return {
            "matched": False,
            "answer": None,
            "score": 0.0,
            "runner_up_score": None,
            "threshold": threshold,
            "min_margin": FAQ_MIN_MARGIN,
            "cache_hit": True,
            "rejected_reason": "no_faqs_in_bucket",
        }

    vector = await _embed_text(
        body.query,
        task_type="RETRIEVAL_QUERY",
        demo_mode=demo_mode,
        ai=ai,
        model=model,
    )

    if bucket is not None:
        match = rank_faqs(bucket, vector)
    else:
        match = await repo.faq(store.store_id, body.locale, body.topic, vector, model)
        if redis is not None and raw is None:
            fetched_bucket = await repo.faq_bucket(store.store_id, body.locale, body.topic, model)
            await redis.set(key, FAQ_BUCKET.dump_json(fetched_bucket), ex=300, nx=True)

    if not match:
        return {
            "matched": False,
            "answer": None,
            "score": 0.0,
            "runner_up_score": None,
            "threshold": threshold,
            "min_margin": FAQ_MIN_MARGIN,
            "cache_hit": cache_hit,
            "rejected_reason": "no_faqs_in_bucket",
        }

    answer, score, runner_up = match
    score_rounded = round(float(score), 4) if math.isfinite(score) else 0.0
    runner_up_rounded = (
        round(float(runner_up), 4)
        if runner_up is not None and math.isfinite(runner_up)
        else None
    )

    if not math.isfinite(score) or score < threshold:
        return {
            "matched": False,
            "answer": None,
            "score": score_rounded,
            "runner_up_score": runner_up_rounded,
            "threshold": threshold,
            "min_margin": FAQ_MIN_MARGIN,
            "cache_hit": cache_hit,
            "rejected_reason": "below_similarity_threshold",
        }

    if runner_up is not None and (not math.isfinite(runner_up) or score - runner_up < FAQ_MIN_MARGIN):
        return {
            "matched": False,
            "answer": None,
            "score": score_rounded,
            "runner_up_score": runner_up_rounded,
            "threshold": threshold,
            "min_margin": FAQ_MIN_MARGIN,
            "cache_hit": cache_hit,
            "rejected_reason": "insufficient_margin",
        }

    return {
        "matched": True,
        "answer": answer,
        "score": score_rounded,
        "runner_up_score": runner_up_rounded,
        "threshold": threshold,
        "min_margin": FAQ_MIN_MARGIN,
        "cache_hit": cache_hit,
        "rejected_reason": None,
    }


# --- 5. Handoffs ---


@router.get("/handoffs", dependencies=[Depends(require_admin_auth)])
async def list_handoffs(
    request: Request,
    store_id: str | None = None,
    status: Annotated[HandoffStatus, Query()] = "all",
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    _, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    rows = await repo.list_handoffs(store.store_id, status=status)
    return {
        "handoffs": [{"store_id": str(store.store_id), **row} for row in rows],
    }


@router.post("/handoffs/{event_id}/resolve", dependencies=[Depends(require_admin_auth)])
async def resolve_handoff(
    request: Request,
    event_id: str,
    body: ResolveHandoffRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    _, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    resolved = await repo.resolve_handoff(store.store_id, event_id, body.resolution_note.strip())
    if resolved is None:
        raise HTTPException(status_code=404, detail="handoff not found")
    publish_event(
        "handoff_resolved",
        {"event_id": event_id, "status": "resolved"},
        store_id=str(store.store_id),
    )
    return {"store_id": str(store.store_id), **resolved}


# --- 6. Shopify Actions & Reconciliation ---


@router.get("/actions", dependencies=[Depends(require_admin_auth)])
async def list_actions(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    _, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    rows = await repo.list_actions(store.store_id)
    return {
        "actions": [{"store_id": str(store.store_id), **row} for row in rows],
    }


@router.post("/actions/{token}/reconcile", dependencies=[Depends(require_admin_auth)])
async def reconcile_action(
    request: Request,
    token: str,
    body: ReconcileActionRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    _, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    provider_id = body.provider_id.strip() if body.provider_id else None
    try:
        updated = await repo.reconcile_action(
            store.store_id,
            token,
            provider_id,
            body.reconciliation_status,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="action not found")
    publish_event(
        "action_reconciled",
        {"token": token, "reconciliation_status": body.reconciliation_status},
        store_id=str(store.store_id),
    )
    return {"store_id": str(store.store_id), **updated}


# --- 7. Bulk COD Campaigns ---


@router.get("/campaigns", dependencies=[Depends(require_admin_auth)])
async def list_campaigns(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    _, repo, _, _ = _get_deps(request, demo)
    repo = _require_repo(repo)
    rows = await repo.list_campaigns(store.store_id)
    normalized: list[dict[str, Any]] = []
    for row in rows:
        normalized.append(
            {
                "store_id": str(store.store_id),
                "total": row.get("total", row.get("total_items", 0)),
                "items": row.get("items", []),
                **row,
            }
        )
    return {"campaigns": normalized}


@router.post("/campaigns/batch", dependencies=[Depends(require_admin_auth)])
async def launch_campaign_batch(
    request: Request,
    body: CampaignBatchRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    demo_mode, store_map, demo = _get_store_map(request)
    phone_id, store = _resolve_store(store_map, body.store_id or store_id)
    redis, repo, _, orchestrator = _get_deps(request, demo)
    repo = _require_repo(repo)

    if not store.cod_template:
        raise HTTPException(status_code=409, detail="COD template not configured for store")

    validated_jobs: list[BulkCODJob] = []
    for item in body.items:
        try:
            validated_jobs.append(
                BulkCODJob(
                    campaign_id=body.campaign_id,
                    order_name=item.order_name,
                    recipient=item.recipient,
                    opted_in=item.opted_in,
                )
            )
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors(include_context=False)) from None

    results: list[dict[str, Any]] = []
    for job in validated_jobs:
        order_key = job.order_name.lstrip("#").casefold()
        dedup_key = f"cod:dedup:{phone_id}:{job.campaign_id}:{order_key}"
        try:
            already_exists = bool(redis is not None and await redis.exists(dedup_key))
        except RedisError:
            raise HTTPException(status_code=503, detail="queue unavailable") from None

        if already_exists:
            await repo.record_campaign_item(
                store.store_id, job.campaign_id, job.order_name, job.recipient, job.opted_in, "skipped"
            )
            results.append({"order_name": job.order_name, "recipient": job.recipient, "status": "skipped"})
            continue

        if demo_mode and demo is not None and orchestrator is not None:
            before_count = len(demo.state.all_outbound)
            await orchestrator.bulk(phone_id, store, job)
            sent_template = len(demo.state.all_outbound) > before_count
            status = "sent" if sent_template else "skipped"
            if sent_template and redis is not None:
                try:
                    await redis.set(dedup_key, "1", nx=True, ex=DAY)
                except RedisError:
                    raise HTTPException(status_code=503, detail="queue unavailable") from None
            await repo.record_campaign_item(
                store.store_id, job.campaign_id, job.order_name, job.recipient, job.opted_in, status
            )
            results.append({"order_name": job.order_name, "recipient": job.recipient, "status": status})
        else:
            if redis is None:
                raise HTTPException(status_code=503, detail="queue unavailable")
            job_id = hashlib.sha256(dedup_key.encode()).hexdigest()
            try:
                await redis.enqueue_job(
                    "process_bulk",
                    phone_id,
                    job.model_dump_json(),
                    time(),
                    {},
                    _job_id=job_id,
                    _queue_name=BULK_QUEUE,
                    _expires=DAY,
                )
                await redis.set(dedup_key, "1", nx=True, ex=DAY)
            except RedisError:
                raise HTTPException(status_code=503, detail="queue unavailable") from None
            await repo.record_campaign_item(
                store.store_id, job.campaign_id, job.order_name, job.recipient, job.opted_in, "queued"
            )
            results.append({"order_name": job.order_name, "recipient": job.recipient, "status": "queued"})

    campaigns = await repo.list_campaigns(store.store_id)
    summary = next((c for c in campaigns if c["campaign_id"] == body.campaign_id), None)
    publish_event(
        "campaign_dispatched",
        {"campaign_id": body.campaign_id, "processed": len(results)},
        store_id=str(store.store_id),
    )
    return {
        "campaign_id": body.campaign_id,
        "store_id": str(store.store_id),
        "processed": len(results),
        "results": results,
        "campaign": summary,
    }


# --- 8. Interactive WhatsApp Sandbox ---


def _require_demo_sandbox(request: Request) -> DemoRuntime:
    demo = _get_demo_runtime(request)
    if demo is None:
        raise HTTPException(
            status_code=409,
            detail="Sandbox endpoints require DEMO_MODE=true",
        )
    return demo


@router.get("/sandbox/orders", dependencies=[Depends(require_admin_auth)])
async def get_sandbox_orders(request: Request) -> dict[str, Any]:
    demo = _require_demo_sandbox(request)
    return {"orders": demo.serialize_orders(), "store_name": DEMO_DISPLAY_NAME}


@router.post("/sandbox/message", dependencies=[Depends(require_admin_auth)])
async def sandbox_message(
    request: Request,
    body: SandboxMessageRequest,
) -> dict[str, Any]:
    demo = _require_demo_sandbox(request)
    event_id = f"wamid.sandbox.txt.{uuid4().hex[:12]}"
    message = WhatsAppMessage.model_validate(
        {
            "id": event_id,
            "from": body.sender,
            "type": "text",
            "text": {"body": body.text},
        }
    )
    result = await demo.run_sandbox_turn(message)
    publish_event(
        "sandbox_turn",
        {
            "event_id": result["event_id"],
            "channel": "text",
            "detected_locale": result["trace"]["detected_locale"],
            "total_ms": result["trace"]["total_ms"],
        },
        store_id=str(demo.store.store_id),
    )
    return result


@router.post("/sandbox/voice", dependencies=[Depends(require_admin_auth)])
async def sandbox_voice(
    request: Request,
    body: SandboxVoiceRequest,
) -> dict[str, Any]:
    demo = _require_demo_sandbox(request)
    event_id = f"wamid.sandbox.aud.{uuid4().hex[:12]}"
    media_id = str(91000000 + int(uuid4().hex[:6], 16) % 900000)
    message = WhatsAppMessage.model_validate(
        {
            "id": event_id,
            "from": body.sender,
            "type": "audio",
            "audio": {"id": media_id},
        }
    )
    result = await demo.run_sandbox_turn(
        message,
        asr_override={
            "transcript": body.transcript,
            "language_code": body.detected_locale,
            "confidence": body.confidence,
        },
    )
    publish_event(
        "sandbox_turn",
        {
            "event_id": result["event_id"],
            "channel": "voice",
            "detected_locale": result["trace"]["detected_locale"],
            "total_ms": result["trace"]["total_ms"],
        },
        store_id=str(demo.store.store_id),
    )
    return result


@router.post("/sandbox/button", dependencies=[Depends(require_admin_auth)])
async def sandbox_button(
    request: Request,
    body: SandboxButtonRequest,
) -> dict[str, Any]:
    demo = _require_demo_sandbox(request)
    event_id = f"wamid.sandbox.btn.{uuid4().hex[:12]}"
    message = WhatsAppMessage.model_validate(
        {
            "id": event_id,
            "from": body.sender,
            "type": "interactive",
            "interactive": {
                "type": "button_reply",
                "button_reply": {"id": body.button_id},
            },
        }
    )
    result = await demo.run_sandbox_turn(message)
    publish_event(
        "sandbox_turn",
        {
            "event_id": result["event_id"],
            "channel": "button",
            "detected_locale": result["trace"]["detected_locale"],
            "total_ms": result["trace"]["total_ms"],
        },
        store_id=str(demo.store.store_id),
    )
    return result


@router.post("/sandbox/reset", dependencies=[Depends(require_admin_auth)])
async def sandbox_reset(request: Request) -> dict[str, Any]:
    demo = _require_demo_sandbox(request)
    orders = demo.reset_sandbox()
    publish_event(
        "sandbox_reset",
        {"orders_count": len(orders)},
        store_id=str(demo.store.store_id),
    )
    return {"reset": True, "orders": orders}


# --- 9. Integrations Studio & Webhook Diagnostics ---


@router.get("/integrations", dependencies=[Depends(require_admin_auth)])
async def get_integrations(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    active_store = _safe_active_store_dict(request, store_id)
    return get_integrations_snapshot(active_store=active_store)


@router.put("/integrations", dependencies=[Depends(require_admin_auth)])
async def update_integrations(
    request: Request,
    body: IntegrationsUpdateRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    effective_store_id = body.store_id or store_id
    target_store_id: str | None = None
    target_phone_id: str | None = None
    selected_store = _safe_active_store_dict(request, effective_store_id)
    if selected_store is not None:
        target_store_id = str(selected_store.get("store_id") or "") or None
        target_phone_id = str(selected_store.get("phone_id") or "") or None

    try:
        result = save_integration_values(
            body.updates,
            store_updates=body.store_updates,
            clear_keys=body.clear_keys,
            target_store_id=target_store_id,
            target_phone_id=target_phone_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except OSError:
        raise HTTPException(
            status_code=503,
            detail="Configuration file is read-only in this deployment environment",
        ) from None

    active_store = _safe_active_store_dict(request, effective_store_id)
    if active_store is None and target_store_id is not None:
        active_store = _safe_active_store_dict(request, target_store_id)
    if active_store is None:
        active_store = _safe_active_store_dict(request)

    publish_event(
        "integration_updated",
        {"updated_keys": result["updated_keys"]},
        store_id=(
            str(active_store["store_id"])
            if active_store and active_store.get("store_id")
            else None
        ),
    )
    return {
        **result,
        "snapshot": get_integrations_snapshot(active_store=active_store),
    }


@router.get("/integrations/env-template", dependencies=[Depends(require_admin_auth)])
async def get_integrations_env_template() -> PlainTextResponse:
    return PlainTextResponse(
        generate_env_template(),
        media_type="text/plain; charset=utf-8",
    )


@router.post("/integrations/{provider_id}/test", dependencies=[Depends(require_admin_auth)])
async def test_integration(
    request: Request,
    provider_id: str,
    body: IntegrationTestRequest | None = None,
    store_id: str | None = None,
) -> dict[str, Any]:
    overrides = body.overrides if body is not None else None
    effective_store_id = (body.store_id if body is not None else None) or store_id
    active_store = _safe_active_store_dict(request, effective_store_id)
    return await test_provider_connection(
        provider_id,
        overrides=overrides,
        active_store=active_store,
        demo_mode=_runtime_is_demo(request),
    )


@router.get("/webhooks/diagnostics", dependencies=[Depends(require_admin_auth)])
async def webhooks_diagnostics(
    request: Request,
    store_id: str | None = None,
) -> dict[str, Any]:
    base_url = str(request.base_url).rstrip("/")
    active_store = _safe_active_store_dict(request, store_id)
    return get_webhook_diagnostics(base_url, active_store=active_store)


@router.post("/webhooks/test-signature", dependencies=[Depends(require_admin_auth)])
async def webhooks_test_signature(
    body: WebhookSignatureTestRequest,
) -> dict[str, Any]:
    return test_webhook_hmac(
        body.payload_text,
        secret_override=body.secret_override,
        signature=body.signature,
    )


# --- 10. Conversations Inbox ---


@router.get("/conversations", dependencies=[Depends(require_admin_auth)])
async def list_conversations(
    request: Request,
    store_id: str | None = None,
    search: str | None = None,
    locale: str | None = None,
    status: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    if demo is not None:
        conversations = demo.list_conversations(search=search, locale=locale, status=status)
    else:
        conversations = []
    return {
        "store_id": str(store.store_id),
        "conversations": conversations,
    }


@router.post("/conversations/{sender}/reply", dependencies=[Depends(require_admin_auth)])
async def reply_conversation(
    request: Request,
    sender: str,
    body: ConversationReplyRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    sender_digits = str(_normalize_phone_digits(sender))
    if not _DIGITS_RE.match(sender_digits):
        raise HTTPException(status_code=400, detail="invalid sender phone number")

    _, store_map, demo = _get_store_map(request)
    phone_id, store = _resolve_store(store_map, body.store_id or store_id)
    text = body.body.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Reply body cannot be empty")

    if demo is not None:
        try:
            result = demo.send_agent_reply(sender_digits, text, locale=body.locale)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        publish_event(
            "conversation_updated",
            {"action": "agent_reply", "locale": body.locale},
            store_id=str(store.store_id),
        )
        return {"thread": result["thread"], "message": result["message"]}

    app_http: httpx.AsyncClient | None = getattr(request.app.state, "http", None)
    try:
        if app_http is not None:
            await WhatsApp(app_http, phone_id, store).send(sender_digits, "text", {"body": text})
        else:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(5, connect=2),
                follow_redirects=False,
            ) as tmp_http:
                await WhatsApp(tmp_http, phone_id, store).send(sender_digits, "text", {"body": text})
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="WhatsApp send failed") from None

    now = datetime.now(UTC).isoformat()
    msg = {
        "id": f"wamid.agent.{uuid4().hex[:12]}",
        "direction": "agent",
        "channel": "text",
        "locale": body.locale,
        "body": text,
        "transcript": None,
        "intent": "agent_reply",
        "latency_ms": None,
        "created_at": now,
    }
    thread = {
        "sender": sender_digits,
        "customer_name": f"Customer +{sender_digits[-4:]}",
        "locale": body.locale,
        "status": "resolved",
        "last_intent": "agent_reply",
        "order_names": [],
        "unread_count": 0,
        "updated_at": now,
        "messages": [msg],
    }
    publish_event(
        "conversation_updated",
        {"action": "agent_reply", "locale": body.locale},
        store_id=str(store.store_id),
    )
    return {"thread": thread, "message": msg}


# --- 11. Orders & RTO Risk Console ---


@router.get("/orders", dependencies=[Depends(require_admin_auth)])
async def list_orders(
    request: Request,
    store_id: str | None = None,
    search: str | None = None,
    risk: str | None = None,
    cod_only: bool = False,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, store_id)
    orders = demo.serialize_orders() if demo is not None else []

    risk_filter = (risk or "").strip().lower()
    needle = (search or "").strip().casefold()

    filtered: list[dict[str, Any]] = []
    for order in orders:
        if cod_only and not order.get("cod_eligible"):
            continue
        if (
            risk_filter
            and risk_filter != "all"
            and str(order.get("rto_risk_level", "")).lower() != risk_filter
        ):
            continue
        if needle:
            tracking = order.get("tracking") or {}
            haystack = " ".join(
                [
                    str(order.get("name", "")),
                    str(order.get("phone", "")),
                    str(order.get("city", "")),
                    str(order.get("shipping_city", "")),
                    str(order.get("displayFinancialStatus", "")),
                    str(order.get("displayFulfillmentStatus", "")),
                    " ".join(str(t) for t in order.get("tags", [])),
                    " ".join(str(i.get("title") or i.get("name") or "") for i in order.get("items", [])),
                    str(tracking.get("number", "")),
                    str(tracking.get("company", "")),
                ]
            ).casefold()
            if needle not in haystack:
                continue
        filtered.append(order)

    summary = {
        "total": len(filtered),
        "cod_pending": sum(1 for o in filtered if o.get("cod_eligible")),
        "high_risk": sum(1 for o in filtered if o.get("rto_risk_level") == "high"),
        "confirmed": sum(
            1 for o in filtered if "bhashacart-cod-confirmed" in (o.get("tags") or [])
        ),
    }
    return {
        "store_id": str(store.store_id),
        "orders": filtered,
        "summary": summary,
    }


@router.post("/orders/{order_name}/confirm-cod", dependencies=[Depends(require_admin_auth)])
async def confirm_order_cod(
    request: Request,
    order_name: str,
    body: OrderActionRequest | None = None,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    effective_store_id = (body.store_id if body is not None else None) or store_id
    _, store = _resolve_store(store_map, effective_store_id)
    if demo is None:
        raise HTTPException(
            status_code=503,
            detail="Live order confirmation requires connected Shopify Admin store",
        )
    try:
        order = demo.manual_confirm_cod(order_name)
    except KeyError:
        raise HTTPException(status_code=404, detail="order not found") from None

    publish_event(
        "order_updated",
        {"action": "confirm_cod", "order_name": order["name"]},
        store_id=str(store.store_id),
    )
    return {"order": order}


@router.post("/orders/{order_name}/tags", dependencies=[Depends(require_admin_auth)])
async def update_order_tags(
    request: Request,
    order_name: str,
    body: OrderTagsRequest,
    store_id: str | None = None,
) -> dict[str, Any]:
    _, store_map, demo = _get_store_map(request)
    _, store = _resolve_store(store_map, body.store_id or store_id)
    if demo is None:
        raise HTTPException(
            status_code=503,
            detail="Live order tagging requires connected Shopify Admin store",
        )
    try:
        order = demo.update_order_tags(
            order_name,
            add_tags=body.add_tags,
            remove_tags=body.remove_tags,
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="order not found") from None

    publish_event(
        "order_updated",
        {
            "action": "tags_updated",
            "order_name": order["name"],
            "tags_count": len(order.get("tags", [])),
        },
        store_id=str(store.store_id),
    )
    return {"order": order}


# --- 12. CSV Export ---


@router.get("/export/{resource}", dependencies=[Depends(require_admin_auth)])
async def export_csv(
    request: Request,
    resource: str,
    store_id: str | None = None,
) -> Response:
    if resource not in _EXPORT_RESOURCES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported export resource: {resource}",
        )

    demo = _get_demo_runtime(request)
    if resource == "orders":
        headers = [
            "name",
            "phone",
            "city",
            "total_inr",
            "displayFinancialStatus",
            "displayFulfillmentStatus",
            "cod_eligible",
            "rto_risk_score",
            "rto_risk_level",
            "recommended_action",
            "tags",
            "created_at",
        ]
        rows = demo.serialize_orders() if demo is not None else []
    elif resource == "campaigns":
        headers = [
            "campaign_id",
            "store_id",
            "total_items",
            "queued",
            "sent",
            "confirmed",
            "skipped",
            "created_at",
        ]
        rows = (await list_campaigns(request, store_id=store_id))["campaigns"]
    elif resource == "handoffs":
        headers = [
            "event_id",
            "store_id",
            "sender",
            "reason",
            "status",
            "created_at",
            "resolved_at",
            "resolution_note",
        ]
        rows = (await list_handoffs(request, store_id=store_id, status="all"))["handoffs"]
    elif resource == "actions":
        headers = [
            "token",
            "store_id",
            "kind",
            "order_id",
            "line_id",
            "provider_id",
            "reconciliation_status",
            "created_at",
            "completed_at",
        ]
        rows = (await list_actions(request, store_id=store_id))["actions"]
    else:  # faqs
        headers = [
            "faq_id",
            "store_id",
            "locale",
            "topic",
            "question",
            "answer",
            "embedding_model",
            "cached",
        ]
        rows = (await list_faqs(request, store_id=store_id))["faqs"]

    csv_text = rows_to_csv(headers, rows)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="bhashacart-{resource}.csv"',
        },
    )
