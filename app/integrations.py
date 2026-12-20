from __future__ import annotations

import asyncio
import csv
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import secrets
import socket
import tempfile
from pathlib import Path
from time import perf_counter
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from pydantic import TypeAdapter, ValidationError

from .config import Digits, Store, settings, stores

DEFAULT_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"

MASK_MARKER = "••••"
_DEFAULT_DEMO_WEBHOOK_SECRET = "demo-webhook-secret"
_PROBE_TIMEOUT_S = 4.0
_ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$")
_SHOP_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9-]*\.myshopify\.com$")
_DIGITS_RE = re.compile(r"^[0-9]{5,30}$")
_GRAPH_VERSION_RE = re.compile(r"^v[0-9]+\.0$")
_SHOPIFY_VERSION_RE = re.compile(r"^20[0-9]{2}-(01|04|07|10)$")
_DQ_UNESCAPE_RE = re.compile(r'\\(["\\$])')
_HEADER_NAME_RE = re.compile(r"^[A-Za-z0-9-]+$")
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_BHASHINI_ALLOWED_HOST_SUFFIXES: tuple[str, ...] = (
    "bhashini.gov.in",
    "meity.gov.in",
)
_STORES_ADAPTER: TypeAdapter[dict[str, Store]] = TypeAdapter(dict[Digits, Store])

_PLACEHOLDER_SECRETS: frozenset[str] = frozenset({
    "replace-me",
    "replace-with-a-long-random-value",
    "demo-shopify-token",
    "demo-whatsapp-token",
    "demo-bulk-api-token",
    "demo-secret-key",
    "demo-webhook-secret",
    "your-api-key",
    "changeme",
    "change-me",
})

_PLACEHOLDER_DOMAINS: frozenset[str] = frozenset({
    "shop-name.myshopify.com",
    "kaveri-looms.myshopify.com",
    "pending-store.myshopify.com",
    "your-store.myshopify.com",
})

_PLACEHOLDER_PHONE_IDS: frozenset[str] = frozenset({
    "000000000000000",
    "123456789012345",
    "919876500001",
})

_KEY_ALIASES: dict[str, str] = {
    "META_APP_SECRET": "WHATSAPP_APP_SECRET",
    "META_VERIFY_TOKEN": "WHATSAPP_VERIFY_TOKEN",
    "META_GRAPH_VERSION": "WHATSAPP_GRAPH_VERSION",
    "AXIOM_DATASET": "AXIOM_TRACES_DATASET",
}

_CANONICAL_TO_ALIASES: dict[str, tuple[str, ...]] = {}
for _alias_key, _canonical_key in _KEY_ALIASES.items():
    _CANONICAL_TO_ALIASES[_canonical_key] = (
        *_CANONICAL_TO_ALIASES.get(_canonical_key, ()),
        _alias_key,
    )

_STORE_CONVENIENCE_MAP: dict[str, str] = {
    "SHOPIFY_STORE_DOMAIN": "shop_domain",
    "SHOPIFY_ADMIN_TOKEN": "shopify_token",
    "WHATSAPP_PHONE_NUMBER_ID": "phone_number_id",
    "WHATSAPP_ACCESS_TOKEN": "whatsapp_token",
    "WHATSAPP_COD_TEMPLATE": "cod_template",
}

_SECRET_KEYS: frozenset[str] = frozenset({
    "SHOPIFY_ADMIN_TOKEN",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_APP_SECRET",
    "WHATSAPP_VERIFY_TOKEN",
    "META_APP_SECRET",
    "META_VERIFY_TOKEN",
    "GEMINI_API_KEY",
    "SARVAM_API_KEY",
    "BHASHINI_API_KEY",
    "SUPABASE_POSTGRES_DSN",
    "VALKEY_URL",
    "ADMIN_API_TOKEN",
    "AXIOM_API_TOKEN",
    "shopify_token",
    "whatsapp_token",
    "wa_token",
    "bulk_api_token",
})

ALLOWED_ENV_KEYS: frozenset[str] = frozenset({
    # Shopify
    "SHOPIFY_API_VERSION",
    "SHOPIFY_STORE_DOMAIN",
    "SHOPIFY_ADMIN_TOKEN",
    "STORES_JSON",
    # WhatsApp Cloud API (canonical + Meta aliases)
    "WHATSAPP_GRAPH_VERSION",
    "WHATSAPP_APP_SECRET",
    "WHATSAPP_VERIFY_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_COD_TEMPLATE",
    "META_GRAPH_VERSION",
    "META_APP_SECRET",
    "META_VERIFY_TOKEN",
    # Google Gemini AI
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "GEMINI_EMBEDDING_MODEL",
    "FAQ_MIN_SIMILARITY",
    # Voice (Sarvam AI & Bhashini)
    "ASR_PROVIDER",
    "TTS_PROVIDER",
    "SARVAM_API_KEY",
    "SARVAM_ASR_MODEL",
    "SARVAM_TTS_MODEL",
    "ASR_MIN_CONFIDENCE",
    "BHASHINI_COMPUTE_URL",
    "BHASHINI_AUTH_HEADER",
    "BHASHINI_API_KEY",
    "BHASHINI_ASR_SERVICES",
    "BHASHINI_TTS_SERVICES",
    # Data & Queues
    "SUPABASE_POSTGRES_DSN",
    "VALKEY_URL",
    # Observability & Security
    "ADMIN_API_TOKEN",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "AXIOM_DOMAIN",
    "AXIOM_API_TOKEN",
    "AXIOM_DATASET",
    "AXIOM_TRACES_DATASET",
    "AXIOM_METRICS_DATASET",
})

# DEMO_MODE may be read for snapshots/templates/diagnostics but is never remotely writable.
_READABLE_ENV_KEYS: frozenset[str] = ALLOWED_ENV_KEYS | frozenset({"DEMO_MODE"})

CORE_LIVE_PROVIDERS: tuple[str, ...] = (
    "shopify",
    "whatsapp",
    "gemini",
    "supabase",
    "valkey",
)

INTEGRATION_PROVIDERS: list[dict[str, Any]] = [
    {
        "id": "shopify",
        "name": "Shopify Admin GraphQL",
        "category": "commerce",
        "description": (
            "Real-time Shopify order lookups, COD verification tagging, "
            "and one-tap return initiation via Admin GraphQL."
        ),
        "docs_url": "https://shopify.dev/docs/api/admin-graphql",
        "required_for_live": True,
        "fields": [
            {
                "key": "SHOPIFY_STORE_DOMAIN",
                "store_field": "shop_domain",
                "label": "Shopify Store Domain",
                "secret": False,
                "required": True,
                "default": "",
                "placeholder": "your-store.myshopify.com",
            },
            {
                "key": "SHOPIFY_ADMIN_TOKEN",
                "store_field": "shopify_token",
                "label": "Admin GraphQL Access Token",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "shpat_...",
            },
            {
                "key": "SHOPIFY_API_VERSION",
                "label": "Admin API Version",
                "secret": False,
                "required": False,
                "default": "2026-07",
                "placeholder": "2026-07",
                "options": ["2026-07", "2026-04", "2026-01", "2025-10"],
            },
        ],
    },
    {
        "id": "whatsapp",
        "name": "WhatsApp Cloud API (Meta)",
        "category": "messaging",
        "description": (
            "Official Meta WhatsApp Business Cloud API for HMAC-verified webhooks, "
            "interactive replies, Indic voice notes, and COD utility templates."
        ),
        "docs_url": "https://developers.facebook.com/docs/whatsapp/cloud-api",
        "required_for_live": True,
        "fields": [
            {
                "key": "WHATSAPP_PHONE_NUMBER_ID",
                "store_field": "phone_number_id",
                "label": "WhatsApp Phone Number ID",
                "secret": False,
                "required": True,
                "default": "",
                "placeholder": "123456789012345",
            },
            {
                "key": "WHATSAPP_ACCESS_TOKEN",
                "store_field": "whatsapp_token",
                "label": "Cloud API Access Token",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "EAAG...",
            },
            {
                "key": "WHATSAPP_APP_SECRET",
                "alias": "META_APP_SECRET",
                "label": "Meta App Secret (HMAC)",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "32-char Meta App Secret",
            },
            {
                "key": "WHATSAPP_VERIFY_TOKEN",
                "alias": "META_VERIFY_TOKEN",
                "label": "Webhook Verify Token",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "custom-webhook-verify-token",
            },
            {
                "key": "WHATSAPP_GRAPH_VERSION",
                "alias": "META_GRAPH_VERSION",
                "label": "Meta Graph API Version",
                "secret": False,
                "required": False,
                "default": "v24.0",
                "placeholder": "v24.0",
                "options": ["v24.0", "v23.0", "v22.0"],
            },
            {
                "key": "WHATSAPP_COD_TEMPLATE",
                "store_field": "cod_template",
                "label": "COD Utility Template Name",
                "secret": False,
                "required": False,
                "default": "",
                "placeholder": "cod_confirmation",
            },
        ],
    },
    {
        "id": "gemini",
        "name": "Google Gemini AI",
        "category": "ai",
        "description": (
            "Gemini Flash intent classification, grounded vernacular replies, "
            "and 768-dim multilingual FAQ embeddings."
        ),
        "docs_url": "https://ai.google.dev/gemini-api/docs",
        "required_for_live": True,
        "fields": [
            {
                "key": "GEMINI_API_KEY",
                "label": "Gemini Developer API Key",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "AIza...",
            },
            {
                "key": "GEMINI_MODEL",
                "label": "Reasoning Model",
                "secret": False,
                "required": False,
                "default": "gemini-2.5-flash",
                "placeholder": "gemini-2.5-flash",
                "options": ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
            },
            {
                "key": "GEMINI_EMBEDDING_MODEL",
                "label": "Embedding Model",
                "secret": False,
                "required": False,
                "default": "gemini-embedding-001",
                "placeholder": "gemini-embedding-001",
            },
        ],
    },
    {
        "id": "voice",
        "name": "Sarvam AI & Bhashini Voice",
        "category": "voice",
        "description": (
            "Indic ASR and streaming TTS for Hindi, Tamil, Bengali, and Indian English "
            "WhatsApp voice notes."
        ),
        "docs_url": "https://docs.sarvam.ai",
        "required_for_live": False,
        "fields": [
            {
                "key": "ASR_PROVIDER",
                "label": "ASR Provider",
                "secret": False,
                "required": False,
                "default": "sarvam",
                "placeholder": "sarvam",
                "options": ["sarvam", "bhashini"],
            },
            {
                "key": "TTS_PROVIDER",
                "label": "TTS Provider",
                "secret": False,
                "required": False,
                "default": "sarvam",
                "placeholder": "sarvam",
                "options": ["sarvam", "bhashini"],
            },
            {
                "key": "SARVAM_API_KEY",
                "label": "Sarvam AI API Key",
                "secret": True,
                "required": False,
                "default": "",
                "placeholder": "sk_sarvam_...",
            },
            {
                "key": "BHASHINI_COMPUTE_URL",
                "label": "Bhashini Compute URL",
                "secret": False,
                "required": False,
                "default": "",
                "placeholder": "https://dhruva-api.bhashini.gov.in/services/inference/pipeline",
            },
            {
                "key": "BHASHINI_API_KEY",
                "label": "Bhashini API Key",
                "secret": True,
                "required": False,
                "default": "",
                "placeholder": "bhashini-inference-key",
            },
        ],
    },
    {
        "id": "supabase",
        "name": "Supabase Postgres + pgvector",
        "category": "database",
        "description": (
            "Tenant-isolated PostgreSQL with pgvector HNSW FAQ search, "
            "human handoff queues, and idempotent Shopify action ledgers."
        ),
        "docs_url": "https://supabase.com/docs/guides/database/extensions/pgvector",
        "required_for_live": True,
        "fields": [
            {
                "key": "SUPABASE_POSTGRES_DSN",
                "label": "Supabase Postgres DSN",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "postgresql://user:pass@db.project.supabase.co:5432/postgres?sslmode=require",
            },
        ],
    },
    {
        "id": "valkey",
        "name": "Valkey / Redis Queues",
        "category": "queue",
        "description": (
            "Dual-lane ARQ queues (high_priority_chat & bulk_cod_verification), "
            "webhook deduplication, and FAQ vector caches."
        ),
        "docs_url": "https://valkey.io/documentation/",
        "required_for_live": True,
        "fields": [
            {
                "key": "VALKEY_URL",
                "label": "Valkey / Redis URL",
                "secret": True,
                "required": True,
                "default": "",
                "placeholder": "redis://localhost:6379/0",
            },
        ],
    },
    {
        "id": "observability",
        "name": "OpenTelemetry, Axiom & Security",
        "category": "observability",
        "description": (
            "Production Admin Console Bearer token protection plus OTLP "
            "trace and latency histogram export to OpenTelemetry and Axiom."
        ),
        "docs_url": "https://axiom.co/docs/send-data/opentelemetry",
        "required_for_live": False,
        "fields": [
            {
                "key": "ADMIN_API_TOKEN",
                "label": "Admin API Bearer Token",
                "secret": True,
                "required": False,
                "default": "",
                "placeholder": "min-32-char-random-token",
            },
            {
                "key": "OTEL_EXPORTER_OTLP_ENDPOINT",
                "label": "OTLP Exporter Endpoint",
                "secret": False,
                "required": False,
                "default": "",
                "placeholder": "http://localhost:4318",
            },
            {
                "key": "AXIOM_TRACES_DATASET",
                "alias": "AXIOM_DATASET",
                "label": "Axiom Dataset",
                "secret": False,
                "required": False,
                "default": "",
                "placeholder": "bhashacart-traces",
            },
            {
                "key": "AXIOM_API_TOKEN",
                "label": "Axiom API Token",
                "secret": True,
                "required": False,
                "default": "",
                "placeholder": "xaat-...",
            },
        ],
    },
]

_PROVIDER_BY_ID: dict[str, dict[str, Any]] = {p["id"]: p for p in INTEGRATION_PROVIDERS}

_TIER1_CITIES: frozenset[str] = frozenset({
    "mumbai",
    "delhi",
    "new delhi",
    "bengaluru",
    "bangalore",
    "hyderabad",
    "chennai",
    "kolkata",
    "pune",
    "ahmedabad",
    "gurgaon",
    "gurugram",
    "noida",
    "thane",
    "navi mumbai",
})


# --- Secret Masking & Env Parsing Helpers ---


def mask_secret(value: str | None) -> str:
    if not value:
        return ""
    raw = str(value).strip()
    if not raw:
        return ""
    if len(raw) <= 8:
        return f"{MASK_MARKER}{raw[-2:]}"
    return f"{raw[:4]}{MASK_MARKER}{raw[-4:]}"


def is_masked_placeholder(value: str | None) -> bool:
    return bool(value and MASK_MARKER in str(value))


def _unwrap_secret(value: Any) -> str:
    if value is None:
        return ""
    if hasattr(value, "get_secret_value"):
        return str(value.get_secret_value()).strip()
    return str(value).strip()


def _is_placeholder_secret(value: str | None) -> bool:
    raw = _unwrap_secret(value)
    if not raw or is_masked_placeholder(raw):
        return True
    lowered = raw.lower()
    if lowered in _PLACEHOLDER_SECRETS:
        return True
    return lowered.startswith(("demo-", "replace-"))


def _unquote_env_value(raw: str) -> str:
    text = raw.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in {"'", '"'}:
        inner = text[1:-1]
        if text[0] == '"':
            return _DQ_UNESCAPE_RE.sub(r"\1", inner)
        return inner.replace("'\"'\"'", "'")
    if " #" in text:
        text = text.split(" #", 1)[0].strip()
    return text


def _format_env_value(key: str, value: str) -> str:
    if key == "STORES_JSON" or key.endswith("_SERVICES"):
        escaped = value.replace("'", "'\"'\"'")
        return f"'{escaped}'"
    if value == "":
        return ""
    if "$" in value and "'" not in value:
        return f"'{value}'"
    if any(ch in value for ch in (" ", "\t", "#", '"', "'", "$")):
        escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("$", r"\$")
        return f'"{escaped}"'
    return value


def _read_env_file(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    result: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = _ENV_LINE_RE.match(line)
        if not match:
            continue
        key, raw_val = match.group(1), match.group(2)
        result[key] = _unquote_env_value(raw_val)
    return result


def _effective_env(env_path: Path | None = None) -> dict[str, str]:
    explicit_file = env_path is not None
    target = env_path or DEFAULT_ENV_PATH
    file_vals = _read_env_file(target)
    merged: dict[str, str] = {}
    if explicit_file:
        for key in _READABLE_ENV_KEYS:
            if key in file_vals:
                merged[key] = file_vals[key]
            elif key in os.environ:
                merged[key] = os.environ[key]
    else:
        for key in _READABLE_ENV_KEYS:
            env_val = os.environ.get(key)
            if env_val is not None and env_val != "":
                merged[key] = env_val
            elif key in file_vals:
                merged[key] = file_vals[key]
    return merged


def _get_env_value(
    env: dict[str, str],
    key: str,
    *,
    alias: str | None = None,
    default: str = "",
) -> str:
    val = env.get(key, "").strip()
    if val:
        return val
    if alias:
        alias_val = env.get(alias, "").strip()
        if alias_val:
            return alias_val
    return default


def _parse_stores_json(raw: str) -> dict[str, dict[str, Any]]:
    text = (raw or "").strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        str(phone_id): dict(cfg)
        for phone_id, cfg in parsed.items()
        if isinstance(cfg, dict)
    }


def _resolve_store_fields(
    env: dict[str, str],
    active_store: dict[str, Any] | None = None,
) -> tuple[dict[str, str], bool]:
    """Return store fields dict and whether they come from a real STORES_JSON config."""
    stores_map = _parse_stores_json(env.get("STORES_JSON", ""))
    selected_phone = ""
    selected_cfg: dict[str, Any] | None = None

    if stores_map:
        wanted_phone = ""
        wanted_store_id = ""
        if active_store:
            wanted_phone = _unwrap_secret(
                active_store.get("phone_number_id") or active_store.get("phone_id")
            )
            wanted_store_id = _unwrap_secret(
                active_store.get("store_id") or active_store.get("id")
            )
        if wanted_phone and wanted_phone in stores_map:
            selected_phone = wanted_phone
            selected_cfg = stores_map[wanted_phone]
        elif wanted_store_id:
            for phone_id, cfg in stores_map.items():
                if str(cfg.get("store_id", "")) == wanted_store_id:
                    selected_phone = phone_id
                    selected_cfg = cfg
                    break
        if selected_cfg is None:
            selected_phone, selected_cfg = next(iter(stores_map.items()))

    if selected_cfg is not None:
        return (
            {
                "phone_number_id": selected_phone,
                "shop_domain": _unwrap_secret(selected_cfg.get("shop_domain")),
                "shopify_token": _unwrap_secret(selected_cfg.get("shopify_token")),
                "whatsapp_token": _unwrap_secret(selected_cfg.get("whatsapp_token")),
                "cod_template": _unwrap_secret(selected_cfg.get("cod_template")),
            },
            True,
        )

    if active_store:
        return (
            {
                "phone_number_id": _unwrap_secret(
                    active_store.get("phone_number_id") or active_store.get("phone_id")
                ),
                "shop_domain": _unwrap_secret(
                    active_store.get("shop_domain") or active_store.get("domain")
                ),
                "shopify_token": _unwrap_secret(active_store.get("shopify_token")),
                "whatsapp_token": _unwrap_secret(
                    active_store.get("whatsapp_token") or active_store.get("wa_token")
                ),
                "cod_template": _unwrap_secret(active_store.get("cod_template")),
            },
            False,
        )

    return (
        {
            "phone_number_id": "",
            "shop_domain": "",
            "shopify_token": "",
            "whatsapp_token": "",
            "cod_template": "",
        },
        False,
    )


def _is_demo_effective(env: dict[str, str]) -> bool:
    raw = env.get("DEMO_MODE", "").strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    try:
        return bool(settings().demo_mode)
    except Exception:  # noqa: BLE001
        return False


def _field_is_configured(
    field: dict[str, Any],
    raw_value: str,
    *,
    from_stores_json: bool,
) -> bool:
    if not raw_value:
        return False
    if field["secret"]:
        return not _is_placeholder_secret(raw_value)
    store_field = field.get("store_field")
    if store_field == "shop_domain":
        lowered = raw_value.lower()
        if lowered in _PLACEHOLDER_DOMAINS and not from_stores_json:
            return False
        if lowered in {
            "shop-name.myshopify.com",
            "pending-store.myshopify.com",
            "your-store.myshopify.com",
        }:
            return False
        return bool(_SHOP_DOMAIN_RE.match(lowered))
    if store_field == "phone_number_id":
        if raw_value in _PLACEHOLDER_PHONE_IDS and not from_stores_json:
            return False
        if raw_value in {"000000000000000", "123456789012345"}:
            return False
        return bool(_DIGITS_RE.match(raw_value))
    return True


def _compute_provider_status(
    provider_id: str,
    fields_out: list[dict[str, Any]],
    env: dict[str, str],
) -> str:
    by_key = {f["key"]: f for f in fields_out}

    if provider_id == "voice":
        asr = _get_env_value(env, "ASR_PROVIDER", default="sarvam").lower()
        tts = _get_env_value(env, "TTS_PROVIDER", default="sarvam").lower()
        active_providers = {asr, tts}
        sarvam_ok = by_key["SARVAM_API_KEY"]["configured"]
        bhashini_ok = (
            by_key["BHASHINI_COMPUTE_URL"]["configured"]
            and by_key["BHASHINI_API_KEY"]["configured"]
        )
        needed_ok = True
        if "sarvam" in active_providers and not sarvam_ok:
            needed_ok = False
        if "bhashini" in active_providers and not bhashini_ok:
            needed_ok = False
        if needed_ok and (sarvam_ok or bhashini_ok):
            return "configured"
        if (
            sarvam_ok
            or by_key["BHASHINI_COMPUTE_URL"]["configured"]
            or by_key["BHASHINI_API_KEY"]["configured"]
        ):
            return "partial"
        return "not_configured"

    if provider_id == "observability":
        admin_ok = by_key["ADMIN_API_TOKEN"]["configured"]
        otel_ok = by_key["OTEL_EXPORTER_OTLP_ENDPOINT"]["configured"]
        axiom_ok = (
            by_key["AXIOM_TRACES_DATASET"]["configured"]
            and by_key["AXIOM_API_TOKEN"]["configured"]
        )
        any_set = (
            admin_ok
            or otel_ok
            or by_key["AXIOM_TRACES_DATASET"]["configured"]
            or by_key["AXIOM_API_TOKEN"]["configured"]
        )
        if admin_ok and (otel_ok or axiom_ok):
            return "configured"
        if any_set:
            return "partial"
        return "not_configured"

    required_fields = [f for f in fields_out if f["required"]]
    if required_fields and all(f["configured"] for f in required_fields):
        return "configured"
    if any(
        f["configured"]
        for f in fields_out
        if f["required"] or f["secret"] or f.get("store_field")
    ):
        return "partial"
    return "not_configured"


# --- A. Integrations Snapshot ---


def get_integrations_snapshot(
    env_path: Path | None = None,
    active_store: dict[str, Any] | None = None,
) -> dict[str, Any]:
    env = _effective_env(env_path)
    store_fields, from_stores_json = _resolve_store_fields(env, active_store)
    demo_mode = _is_demo_effective(env)

    providers_out: list[dict[str, Any]] = []
    status_by_id: dict[str, str] = {}

    for provider in INTEGRATION_PROVIDERS:
        fields_out: list[dict[str, Any]] = []
        for field in provider["fields"]:
            store_field = field.get("store_field")
            if store_field:
                raw_val = store_fields.get(store_field, "")
                if not raw_val:
                    raw_val = _get_env_value(env, field["key"], alias=field.get("alias"))
            else:
                raw_val = _get_env_value(
                    env,
                    field["key"],
                    alias=field.get("alias"),
                    default="",
                )

            configured = _field_is_configured(
                field,
                raw_val,
                from_stores_json=from_stores_json,
            )

            if field["secret"]:
                # NEVER return raw secret values!
                value_preview = mask_secret(raw_val) if configured else ""
            else:
                value_preview = raw_val or field.get("default", "")

            field_payload: dict[str, Any] = {
                "key": field["key"],
                "label": field["label"],
                "secret": bool(field["secret"]),
                "required": bool(field["required"]),
                "configured": configured,
                "value_preview": value_preview,
                "placeholder": field.get("placeholder", ""),
            }
            if "options" in field:
                field_payload["options"] = list(field["options"])
            if store_field:
                field_payload["store_field"] = store_field
            fields_out.append(field_payload)

        status = _compute_provider_status(provider["id"], fields_out, env)
        status_by_id[provider["id"]] = status
        providers_out.append({
            "id": provider["id"],
            "name": provider["name"],
            "category": provider["category"],
            "description": provider["description"],
            "docs_url": provider["docs_url"],
            "required_for_live": bool(provider["required_for_live"]),
            "status": status,
            "fields": fields_out,
        })

    configured_count = sum(1 for p in providers_out if p["status"] == "configured")
    total_count = len(providers_out)
    completion_pct = round((configured_count / total_count) * 100) if total_count else 0
    go_live_ready = all(status_by_id.get(pid) == "configured" for pid in CORE_LIVE_PROVIDERS)

    admin_token = _get_env_value(env, "ADMIN_API_TOKEN")
    admin_token_ready = bool(admin_token and not _is_placeholder_secret(admin_token))

    checklist: list[dict[str, Any]] = [
        {
            "id": "shopify_store",
            "title": "Connect Shopify Admin GraphQL",
            "description": (
                "Add your .myshopify.com domain and Admin API access token "
                "for live orders, COD tagging, and returns."
            ),
            "done": status_by_id.get("shopify") == "configured",
            "provider": "shopify",
        },
        {
            "id": "whatsapp_cloud",
            "title": "Configure WhatsApp Cloud API & Webhook",
            "description": (
                "Set Phone Number ID, Cloud API access token, Meta App Secret (HMAC), "
                "and Webhook Verify Token."
            ),
            "done": status_by_id.get("whatsapp") == "configured",
            "provider": "whatsapp",
        },
        {
            "id": "gemini_ai",
            "title": "Enable Google Gemini AI",
            "description": (
                "Add GEMINI_API_KEY for vernacular intent classification, "
                "grounded replies, and FAQ embeddings."
            ),
            "done": status_by_id.get("gemini") == "configured",
            "provider": "gemini",
        },
        {
            "id": "voice_pipeline",
            "title": "Activate Indic Voice (Sarvam / Bhashini)",
            "description": (
                "Configure Sarvam AI or Bhashini API credentials for Hindi, Tamil, "
                "Bengali, and Indian English voice notes."
            ),
            "done": status_by_id.get("voice") == "configured",
            "provider": "voice",
        },
        {
            "id": "data_queues",
            "title": "Connect Supabase pgvector & Valkey Queues",
            "description": (
                "Provide SUPABASE_POSTGRES_DSN and VALKEY_URL for durable tenant "
                "storage and dual-lane ARQ queues."
            ),
            "done": (
                status_by_id.get("supabase") == "configured"
                and status_by_id.get("valkey") == "configured"
            ),
            "provider": "supabase",
        },
        {
            "id": "live_security",
            "title": "Harden Admin Auth & Switch to Live Mode",
            "description": (
                "Configure ADMIN_API_TOKEN, enable OTLP/Axiom telemetry, "
                "and set DEMO_MODE=false for production."
            ),
            "done": bool(admin_token_ready and not demo_mode),
            "provider": "observability",
        },
    ]

    return {
        "mode": "demo" if demo_mode else "live",
        "go_live_ready": go_live_ready,
        "configured_count": configured_count,
        "total_count": total_count,
        "completion_pct": completion_pct,
        "checklist": checklist,
        "providers": providers_out,
    }


# --- B. Safe .env Writer & Hot-Reload ---


def _normalize_shop_domain(value: str) -> str:
    cleaned = value.strip().lower()
    for prefix in ("https://", "http://"):
        cleaned = cleaned.removeprefix(prefix)
    return cleaned.split("/", 1)[0].strip()


def _normalize_digits(value: str) -> str:
    return re.sub(r"[^0-9]", "", value.strip())


def _validate_value_chars(key: str, value: str) -> None:
    if any(ch in value for ch in ("\r", "\n", "\x00")):
        raise ValueError(f"Invalid control character in value for {key}")


def _apply_store_updates(
    existing_raw_json: str,
    store_changes: dict[str, str],
    *,
    clear_keys: set[str],
    target_store_id: str | None = None,
    target_phone_id: str | None = None,
) -> str:
    stores_map = _parse_stores_json(existing_raw_json)
    updated_phone = store_changes.get("phone_number_id", "")
    wanted_phone = _normalize_digits(target_phone_id or "")
    wanted_store_id = (target_store_id or "").strip()
    existing_phone = ""
    current_cfg: dict[str, Any] = {}

    if wanted_phone and wanted_phone in stores_map:
        existing_phone = wanted_phone
        current_cfg = dict(stores_map[wanted_phone])
    elif wanted_store_id:
        for phone_id, cfg in stores_map.items():
            if str(cfg.get("store_id", "")).strip() == wanted_store_id:
                existing_phone = phone_id
                current_cfg = dict(cfg)
                break
        if not existing_phone and stores_map and not wanted_phone and not updated_phone:
            raise ValueError(f"Target store not found: {wanted_store_id}")
    elif not wanted_phone and not wanted_store_id:
        if updated_phone and updated_phone in stores_map:
            existing_phone = updated_phone
            current_cfg = dict(stores_map[updated_phone])
        elif stores_map:
            existing_phone, first_cfg = next(iter(stores_map.items()))
            current_cfg = dict(first_cfg)

    new_phone = updated_phone or existing_phone or wanted_phone or "000000000000000"
    if not _DIGITS_RE.match(new_phone):
        raise ValueError("WhatsApp Phone Number ID must be 5-30 digits")

    current_cfg.setdefault("store_id", str(uuid4()))
    current_cfg.setdefault("shop_domain", "pending-store.myshopify.com")
    current_cfg.setdefault("shopify_token", "")
    current_cfg.setdefault("whatsapp_token", "")
    current_cfg.setdefault("bulk_api_token", secrets.token_urlsafe(24))
    current_cfg.setdefault("locale", "hi-IN")
    current_cfg.setdefault("cod_template", None)
    current_cfg.setdefault("cod_template_language", "hi")
    current_cfg.setdefault("cod_gateways", ["Cash on Delivery (COD)"])

    if "shop_domain" in store_changes:
        domain = _normalize_shop_domain(store_changes["shop_domain"])
        if domain:
            if not _SHOP_DOMAIN_RE.match(domain):
                raise ValueError(
                    "Shopify store domain must match '<shop-name>.myshopify.com'"
                )
            current_cfg["shop_domain"] = domain

    if "shopify_token" in store_changes:
        tok = store_changes["shopify_token"]
        if tok or "SHOPIFY_ADMIN_TOKEN" in clear_keys or "shopify_token" in clear_keys:
            current_cfg["shopify_token"] = tok

    if "whatsapp_token" in store_changes:
        tok = store_changes["whatsapp_token"]
        if (
            tok
            or "WHATSAPP_ACCESS_TOKEN" in clear_keys
            or "whatsapp_token" in clear_keys
            or "wa_token" in clear_keys
        ):
            current_cfg["whatsapp_token"] = tok

    if "bulk_api_token" in store_changes:
        tok = store_changes["bulk_api_token"]
        if tok:
            current_cfg["bulk_api_token"] = tok

    if "cod_template" in store_changes:
        tpl = store_changes["cod_template"].strip()
        current_cfg["cod_template"] = tpl or None

    if "cod_template_language" in store_changes and store_changes["cod_template_language"].strip():
        current_cfg["cod_template_language"] = store_changes["cod_template_language"].strip()

    if "locale" in store_changes and store_changes["locale"] in {
        "hi-IN",
        "ta-IN",
        "bn-IN",
        "en-IN",
    }:
        current_cfg["locale"] = store_changes["locale"]

    if existing_phone and existing_phone != new_phone:
        stores_map.pop(existing_phone, None)
    stores_map[new_phone] = current_cfg
    return json.dumps(stores_map, separators=(",", ":"))


def _write_env_atomic(
    target: Path,
    changes: dict[str, str],
    *,
    drop_keys: set[str] | None = None,
) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    existing_lines = (
        target.read_text(encoding="utf-8", errors="replace").splitlines()
        if target.is_file()
        else []
    )

    remaining = dict(changes)
    drop_set = (drop_keys or set()) - set(changes.keys())
    output_lines: list[str] = []
    seen_updated: set[str] = set()

    for line in existing_lines:
        match = _ENV_LINE_RE.match(line)
        if match:
            key = match.group(1)
            if key in drop_set:
                continue
            if key in remaining:
                formatted = _format_env_value(key, remaining.pop(key))
                output_lines.append(f"{key}={formatted}")
                seen_updated.add(key)
                continue
            if key in seen_updated:
                continue
        output_lines.append(line)

    if remaining:
        if output_lines and output_lines[-1].strip() != "":
            output_lines.append("")
        for key, value in remaining.items():
            output_lines.append(f"{key}={_format_env_value(key, value)}")

    rendered = "\n".join(output_lines) + "\n"
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=str(target.parent),
            prefix=".env.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = tmp.name
            tmp.write(rendered)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp_path, target)
    except BaseException:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        raise


def save_integration_values(
    updates: dict[str, str],
    *,
    env_path: Path | None = None,
    store_updates: dict[str, str] | None = None,
    clear_keys: set[str] | list[str] | None = None,
    target_store_id: str | None = None,
    target_phone_id: str | None = None,
) -> dict[str, Any]:
    target = env_path or DEFAULT_ENV_PATH
    clear_set = set(clear_keys or ())
    env_changes: dict[str, str] = {}
    store_changes: dict[str, str] = {}
    drop_keys: set[str] = set()

    for raw_key, raw_value in (updates or {}).items():
        if raw_key not in ALLOWED_ENV_KEYS:
            raise ValueError(f"Disallowed or unknown integration key: {raw_key}")
        value = "" if raw_value is None else str(raw_value).strip()
        _validate_value_chars(raw_key, value)

        is_secret = raw_key in _SECRET_KEYS
        if is_secret:
            if is_masked_placeholder(value):
                continue
            if value == "" and raw_key not in clear_set:
                continue

        if raw_key in _STORE_CONVENIENCE_MAP:
            store_field = _STORE_CONVENIENCE_MAP[raw_key]
            if store_field == "phone_number_id":
                value = _normalize_digits(value)
                if not value and raw_key not in clear_set:
                    continue
            store_changes[store_field] = value
            continue

        canonical_key = _KEY_ALIASES.get(raw_key, raw_key)
        if canonical_key == "STORES_JSON":
            try:
                _STORES_ADAPTER.validate_json(value)
            except ValidationError:
                raise ValueError("Invalid STORES_JSON structure") from None
        env_changes[canonical_key] = value
        for alias_key in _CANONICAL_TO_ALIASES.get(canonical_key, ()):
            drop_keys.add(alias_key)

    if store_updates:
        store_alias_map = {
            "domain": "shop_domain",
            "shop_domain": "shop_domain",
            "shopify_token": "shopify_token",
            "phone_number_id": "phone_number_id",
            "phone_id": "phone_number_id",
            "wa_token": "whatsapp_token",
            "whatsapp_token": "whatsapp_token",
            "cod_template": "cod_template",
            "cod_template_language": "cod_template_language",
            "locale": "locale",
            "bulk_api_token": "bulk_api_token",
        }
        for raw_key, raw_value in store_updates.items():
            if raw_key not in store_alias_map:
                raise ValueError(f"Disallowed or unknown store field: {raw_key}")
            value = "" if raw_value is None else str(raw_value).strip()
            _validate_value_chars(raw_key, value)
            if raw_key in _SECRET_KEYS:
                if is_masked_placeholder(value):
                    continue
                if value == "" and raw_key not in clear_set:
                    continue
            canonical_field = store_alias_map[raw_key]
            if canonical_field == "phone_number_id":
                value = _normalize_digits(value)
                if not value:
                    continue
            store_changes[canonical_field] = value

    if store_changes:
        current_env = _effective_env(env_path)
        base_stores_json = env_changes.get("STORES_JSON", current_env.get("STORES_JSON", "{}"))
        env_changes["STORES_JSON"] = _apply_store_updates(
            base_stores_json,
            store_changes,
            clear_keys=clear_set,
            target_store_id=target_store_id,
            target_phone_id=target_phone_id,
        )

    if env_changes:
        _write_env_atomic(target, env_changes, drop_keys=drop_keys)
        for alias_key in drop_keys:
            os.environ.pop(alias_key, None)
        for key, value in env_changes.items():
            os.environ[key] = value
        settings.cache_clear()
        stores.cache_clear()

    return {
        "updated_keys": sorted(env_changes.keys()),
        "env_file": str(target),
        "reloaded": True,
    }


def generate_env_template(env_path: Path | None = None) -> str:
    env = _effective_env(env_path)
    lines: list[str] = [
        "# BhashaCart AI — Environment Configuration Template",
        "# Secrets are intentionally omitted/masked; fill in live credentials before deployment.",
        "",
    ]

    for provider in INTEGRATION_PROVIDERS:
        lines.append(f"# --- {provider['name']} ---")
        for field in provider["fields"]:
            if field.get("store_field"):
                continue
            key = field["key"]
            raw_val = _get_env_value(
                env,
                key,
                alias=field.get("alias"),
                default=field.get("default", ""),
            )
            if field["secret"]:
                if raw_val and not _is_placeholder_secret(raw_val):
                    lines.append(f"# {key} is currently configured ({mask_secret(raw_val)})")
                lines.append(f"{key}=")
            else:
                lines.append(f"{key}={_format_env_value(key, raw_val)}")
        if provider["id"] == "shopify":
            lines.append("# Per-store credentials keyed by Meta WhatsApp Phone Number ID:")
            lines.append(
                '# STORES_JSON=\'{"123456789012345":{"store_id":"00000000-0000-4000-8000-000000000001",'
                '"shop_domain":"your-store.myshopify.com","shopify_token":"shpat_...",'
                '"whatsapp_token":"EAAG...","bulk_api_token":"replace-with-random-secret",'
                '"locale":"hi-IN","cod_template":"cod_confirmation","cod_template_language":"hi",'
                '"cod_gateways":["Cash on Delivery (COD)"]}}\''
            )
            lines.append("STORES_JSON='{}'")
        lines.append("")

    demo_val = "true" if _is_demo_effective(env) else "false"
    lines.append("# --- Runtime Mode ---")
    lines.append(f"DEMO_MODE={demo_val}")
    lines.append("")
    return "\n".join(lines)


# --- C. Live Per-Provider Connection Tester ---


def _clean_override(overrides: dict[str, str] | None, *keys: str) -> str:
    if not overrides:
        return ""
    for key in keys:
        val = overrides.get(key)
        if val is None:
            continue
        text = str(val).strip()
        if text and not is_masked_placeholder(text):
            return text
    return ""


def _probe_result(
    provider_id: str,
    *,
    ok: bool,
    mode: str,
    started: float,
    summary: str,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "provider": provider_id,
        "ok": ok,
        "mode": mode,
        "latency_ms": round((perf_counter() - started) * 1000, 2),
        "summary": summary,
        "details": details or {},
    }


def _safe_error_label(exc: BaseException) -> str:
    return type(exc).__name__


_NAT64_WKP_NETWORK = ipaddress.IPv6Network("64:ff9b::/96")


def _normalize_ip(
    raw_ip: str,
) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    cleaned = raw_ip.strip().split("%", 1)[0]
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return addr.ipv4_mapped
        if addr in _NAT64_WKP_NETWORK:
            return ipaddress.IPv4Address(int(addr) & 0xFFFFFFFF)
    return addr


def _is_disallowed_ip(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address,
    *,
    block_private_ips: bool,
) -> bool:
    if addr.is_link_local or addr.is_multicast or addr.is_unspecified:
        return True
    if block_private_ips and (addr.is_private or addr.is_loopback or addr.is_reserved):
        return True
    return False


def _validate_probe_url(
    url: str,
    *,
    allow_http: bool = False,
    allowed_host_suffixes: tuple[str, ...] | None = None,
    block_private_ips: bool = True,
) -> tuple[bool, str]:
    raw = (url or "").strip()
    if not raw or any(ch in raw for ch in ("\r", "\n", "\x00", " ", "\t")):
        return False, "URL is empty or contains invalid characters."

    parsed = urlsplit(raw)
    scheme = (parsed.scheme or "").lower()
    allowed_schemes = {"https", "http"} if allow_http else {"https"}
    if scheme not in allowed_schemes:
        expected = "http:// or https://" if allow_http else "https://"
        return False, f"URL scheme '{parsed.scheme}' is disallowed (expected {expected})."

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        return False, "URL must include a valid hostname."

    if parsed.username is not None or parsed.password is not None:
        return False, "URL must not include embedded credentials."

    try:
        port = parsed.port
    except ValueError:
        return False, "URL contains an invalid port."

    if allowed_host_suffixes is not None:
        suffixes = tuple(
            suf.strip().lower().lstrip(".")
            for suf in allowed_host_suffixes
            if suf.strip()
        )
        if not any(hostname == suf or hostname.endswith(f".{suf}") for suf in suffixes):
            return (
                False,
                f"Host '{hostname}' is not in the allowed host list ({', '.join(suffixes)}).",
            )

    literal_ip = _normalize_ip(hostname)
    if literal_ip is not None:
        if _is_disallowed_ip(literal_ip, block_private_ips=block_private_ips):
            return False, f"Target IP '{hostname}' is blocked by SSRF policy."
        return True, ""

    if block_private_ips and (hostname == "localhost" or hostname.endswith(".localhost")):
        return False, f"Host '{hostname}' is blocked by SSRF policy."

    try:
        infos = socket.getaddrinfo(
            hostname,
            port or (443 if scheme == "https" else 80),
            type=socket.SOCK_STREAM,
        )
    except OSError:
        return True, ""

    for info in infos:
        resolved_ip = _normalize_ip(str(info[4][0]))
        if resolved_ip is not None and _is_disallowed_ip(
            resolved_ip, block_private_ips=block_private_ips
        ):
            return False, f"Host '{hostname}' resolved to a blocked IP address."

    return True, ""


def _validate_service_dsn(
    dsn: str,
    *,
    allowed_schemes: set[str],
    label: str,
) -> tuple[bool, str, str, int | None]:
    raw = (dsn or "").strip()
    if not raw or any(ch in raw for ch in ("\r", "\n", "\x00")):
        return False, f"Invalid {label}: empty or contains control characters.", "", None
    parsed = urlsplit(raw)
    scheme = (parsed.scheme or "").lower()
    if scheme not in allowed_schemes:
        expected = " / ".join(sorted(f"{s}://" for s in allowed_schemes))
        return (
            False,
            f"Invalid {label}: scheme '{parsed.scheme}' disallowed (expected {expected}).",
            "",
            None,
        )
    hostname = (parsed.hostname or "").strip()
    if not hostname:
        return False, f"Invalid {label}: hostname is required.", "", None
    try:
        port = parsed.port
    except ValueError:
        return False, f"Invalid {label}: invalid port.", "", None
    literal_ip = _normalize_ip(hostname)
    if literal_ip is not None and _is_disallowed_ip(literal_ip, block_private_ips=False):
        return (
            False,
            f"Invalid {label}: link-local or metadata IP addresses are blocked.",
            "",
            None,
        )
    return True, "", hostname, port


async def test_provider_connection(
    provider_id: str,
    *,
    overrides: dict[str, str] | None = None,
    active_store: dict[str, Any] | None = None,
    demo_mode: bool = False,
) -> dict[str, Any]:
    started = perf_counter()
    if provider_id not in _PROVIDER_BY_ID:
        return _probe_result(
            provider_id,
            ok=False,
            mode="not_configured",
            started=started,
            summary=f"Unknown integration provider '{provider_id}'.",
        )

    env = _effective_env()
    store_fields, from_stores_json = _resolve_store_fields(env, active_store)
    effective_demo = demo_mode or _is_demo_effective(env)

    if provider_id == "shopify":
        domain = _normalize_shop_domain(
            _clean_override(overrides, "SHOPIFY_STORE_DOMAIN", "shop_domain", "domain")
            or store_fields["shop_domain"]
        )
        token = (
            _clean_override(overrides, "SHOPIFY_ADMIN_TOKEN", "shopify_token")
            or store_fields["shopify_token"]
        )
        api_version = _clean_override(overrides, "SHOPIFY_API_VERSION") or _get_env_value(
            env, "SHOPIFY_API_VERSION", default="2026-07"
        )
        domain_real = bool(
            domain
            and _SHOP_DOMAIN_RE.match(domain)
            and (domain not in _PLACEHOLDER_DOMAINS or from_stores_json)
        )
        token_real = bool(token and not _is_placeholder_secret(token))

        if not (domain_real and token_real):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "Demo Shopify GraphQL shim is active. Add a real .myshopify.com "
                        "domain and Admin token to run a live probe."
                    ),
                    details={"api_version": api_version, "store_domain": domain or "demo"},
                )
            missing = []
            if not domain_real:
                missing.append("SHOPIFY_STORE_DOMAIN")
            if not token_real:
                missing.append("SHOPIFY_ADMIN_TOKEN")
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary=f"Missing Shopify credentials: {', '.join(missing)}.",
                details={"missing": missing},
            )

        if not _SHOPIFY_VERSION_RE.match(api_version):
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=(
                    f"Invalid Shopify API version '{api_version}' "
                    "(expected YYYY-01/04/07/10)."
                ),
            )

        url = f"https://{domain}/admin/api/{api_version}/graphql.json"
        try:
            async with httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_S, follow_redirects=False
            ) as client:
                resp = await client.post(
                    url,
                    json={"query": "{ shop { name myshopifyDomain } }"},
                    headers={"X-Shopify-Access-Token": token},
                )
            if resp.status_code in {401, 403}:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Shopify rejected Admin API token (HTTP {resp.status_code}).",
                    details={"status_code": resp.status_code, "domain": domain},
                )
            resp.raise_for_status()
            payload = resp.json()
            shop = (payload.get("data") or {}).get("shop")
            if payload.get("errors") or not isinstance(shop, dict):
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary="Shopify GraphQL returned errors during shop query.",
                    details={"domain": domain, "api_version": api_version},
                )
            return _probe_result(
                provider_id,
                ok=True,
                mode="live_probe",
                started=started,
                summary=(
                    f"Connected to {shop.get('name', domain)} "
                    f"({shop.get('myshopifyDomain', domain)})."
                ),
                details={
                    "shop_name": shop.get("name", ""),
                    "domain": shop.get("myshopifyDomain", domain),
                    "api_version": api_version,
                },
            )
        except httpx.HTTPError as exc:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Shopify GraphQL probe failed ({_safe_error_label(exc)}).",
                details={"domain": domain, "error": _safe_error_label(exc)},
            )

    if provider_id == "whatsapp":
        phone_id = _normalize_digits(
            _clean_override(overrides, "WHATSAPP_PHONE_NUMBER_ID", "phone_number_id", "phone_id")
            or store_fields["phone_number_id"]
        )
        wa_token = (
            _clean_override(overrides, "WHATSAPP_ACCESS_TOKEN", "whatsapp_token", "wa_token")
            or store_fields["whatsapp_token"]
        )
        graph_version = _clean_override(
            overrides, "WHATSAPP_GRAPH_VERSION", "META_GRAPH_VERSION"
        ) or _get_env_value(
            env, "WHATSAPP_GRAPH_VERSION", alias="META_GRAPH_VERSION", default="v24.0"
        )
        phone_real = bool(
            phone_id
            and _DIGITS_RE.match(phone_id)
            and (phone_id not in _PLACEHOLDER_PHONE_IDS or from_stores_json)
        )
        token_real = bool(wa_token and not _is_placeholder_secret(wa_token))

        if not (phone_real and token_real):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "Demo WhatsApp Cloud API shim is active. Add Phone Number ID "
                        "and Cloud API token to probe Meta Graph API."
                    ),
                    details={"graph_version": graph_version},
                )
            missing = []
            if not phone_real:
                missing.append("WHATSAPP_PHONE_NUMBER_ID")
            if not token_real:
                missing.append("WHATSAPP_ACCESS_TOKEN")
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary=f"Missing WhatsApp Cloud API credentials: {', '.join(missing)}.",
                details={"missing": missing},
            )

        if not _GRAPH_VERSION_RE.match(graph_version):
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Invalid Meta Graph version '{graph_version}' (expected vXX.0).",
            )

        url = (
            f"https://graph.facebook.com/{graph_version}/{phone_id}"
            "?fields=display_phone_number,verified_name"
        )
        try:
            async with httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_S, follow_redirects=False
            ) as client:
                resp = await client.get(url, headers={"Authorization": f"Bearer {wa_token}"})
            if resp.status_code in {401, 403}:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Meta Graph API rejected WhatsApp token (HTTP {resp.status_code}).",
                    details={"status_code": resp.status_code, "graph_version": graph_version},
                )
            resp.raise_for_status()
            data = resp.json()
            display = data.get("display_phone_number", phone_id)
            verified = data.get("verified_name", "Verified Business")
            return _probe_result(
                provider_id,
                ok=True,
                mode="live_probe",
                started=started,
                summary=f"Connected to WhatsApp number {display} ({verified}).",
                details={
                    "display_phone_number": display,
                    "verified_name": verified,
                    "graph_version": graph_version,
                },
            )
        except httpx.HTTPError as exc:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Meta Graph API probe failed ({_safe_error_label(exc)}).",
                details={"graph_version": graph_version, "error": _safe_error_label(exc)},
            )

    if provider_id == "gemini":
        api_key = _clean_override(overrides, "GEMINI_API_KEY") or _get_env_value(
            env, "GEMINI_API_KEY"
        )
        model = _clean_override(overrides, "GEMINI_MODEL") or _get_env_value(
            env, "GEMINI_MODEL", default="gemini-2.5-flash"
        )
        embed_model = _clean_override(overrides, "GEMINI_EMBEDDING_MODEL") or _get_env_value(
            env, "GEMINI_EMBEDDING_MODEL", default="gemini-embedding-001"
        )
        if not api_key or _is_placeholder_secret(api_key):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "Demo vernacular intent & 768-dim embedding engine is active. "
                        "Add GEMINI_API_KEY for live Gemini inference."
                    ),
                    details={"model": model, "embedding_model": embed_model},
                )
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary="GEMINI_API_KEY is not configured.",
                details={"missing": ["GEMINI_API_KEY"]},
            )

        try:
            async with httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_S, follow_redirects=False
            ) as client:
                resp = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
                    headers={"x-goog-api-key": api_key},
                )
            if resp.status_code in {400, 401, 403}:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Google Gemini rejected API key (HTTP {resp.status_code}).",
                    details={"status_code": resp.status_code},
                )
            resp.raise_for_status()
            models = resp.json().get("models") or []
            return _probe_result(
                provider_id,
                ok=True,
                mode="live_probe",
                started=started,
                summary=f"Google Gemini API verified (model: {model}).",
                details={
                    "model": model,
                    "embedding_model": embed_model,
                    "models_sample_count": len(models),
                },
            )
        except httpx.HTTPError as exc:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Google Gemini probe failed ({_safe_error_label(exc)}).",
                details={"error": _safe_error_label(exc)},
            )

    if provider_id == "voice":
        asr_provider = (
            _clean_override(overrides, "ASR_PROVIDER")
            or _get_env_value(env, "ASR_PROVIDER", default="sarvam")
        ).lower()
        tts_provider = (
            _clean_override(overrides, "TTS_PROVIDER")
            or _get_env_value(env, "TTS_PROVIDER", default="sarvam")
        ).lower()
        sarvam_key = _clean_override(overrides, "SARVAM_API_KEY") or _get_env_value(
            env, "SARVAM_API_KEY"
        )
        bhashini_url = _clean_override(overrides, "BHASHINI_COMPUTE_URL") or _get_env_value(
            env, "BHASHINI_COMPUTE_URL"
        )
        bhashini_key = _clean_override(overrides, "BHASHINI_API_KEY") or _get_env_value(
            env, "BHASHINI_API_KEY"
        )
        bhashini_header = _get_env_value(env, "BHASHINI_AUTH_HEADER", default="Authorization")

        sarvam_real = bool(sarvam_key and not _is_placeholder_secret(sarvam_key))
        bhashini_real = bool(
            bhashini_url and bhashini_key and not _is_placeholder_secret(bhashini_key)
        )

        if not (sarvam_real or bhashini_real):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "Demo Indic ASR/TTS voice shim is active. Add SARVAM_API_KEY "
                        "or Bhashini credentials to probe live voice APIs."
                    ),
                    details={"asr_provider": asr_provider, "tts_provider": tts_provider},
                )
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary="Neither Sarvam AI nor Bhashini credentials are configured.",
                details={"missing": ["SARVAM_API_KEY"]},
            )

        prefer_bhashini = (asr_provider == "bhashini" and bhashini_real) or (
            not sarvam_real and bhashini_real
        )
        if prefer_bhashini:
            url_ok, url_err = _validate_probe_url(
                bhashini_url,
                allow_http=False,
                allowed_host_suffixes=_BHASHINI_ALLOWED_HOST_SUFFIXES,
                block_private_ips=True,
            )
            if not url_ok:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Invalid BHASHINI_COMPUTE_URL: {url_err}",
                    details={"engine": "bhashini", "error": "invalid_probe_url"},
                )
            if not _HEADER_NAME_RE.match(bhashini_header):
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary="Invalid BHASHINI_AUTH_HEADER name.",
                    details={"engine": "bhashini", "error": "invalid_auth_header"},
                )
            parsed = urlsplit(bhashini_url)
            try:
                async with httpx.AsyncClient(
                    timeout=_PROBE_TIMEOUT_S, follow_redirects=False
                ) as client:
                    resp = await client.head(
                        bhashini_url,
                        headers={bhashini_header: bhashini_key},
                    )
                if resp.status_code in {401, 403}:
                    return _probe_result(
                        provider_id,
                        ok=False,
                        mode="live_probe",
                        started=started,
                        summary=f"Bhashini rejected API credentials (HTTP {resp.status_code}).",
                        details={"engine": "bhashini", "status_code": resp.status_code},
                    )
                if resp.status_code >= 500:
                    return _probe_result(
                        provider_id,
                        ok=False,
                        mode="live_probe",
                        started=started,
                        summary=f"Bhashini compute endpoint returned HTTP {resp.status_code}.",
                        details={"engine": "bhashini", "status_code": resp.status_code},
                    )
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="live_probe",
                    started=started,
                    summary=(
                        f"Bhashini compute endpoint reachable at {parsed.hostname} "
                        f"(HTTP {resp.status_code})."
                    ),
                    details={
                        "engine": "bhashini",
                        "host": parsed.hostname,
                        "status_code": resp.status_code,
                    },
                )
            except httpx.HTTPError as exc:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Bhashini reachability probe failed ({_safe_error_label(exc)}).",
                    details={"engine": "bhashini", "error": _safe_error_label(exc)},
                )

        try:
            async with httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_S, follow_redirects=False
            ) as client:
                resp = await client.get(
                    "https://api.sarvam.ai/",
                    headers={"api-subscription-key": sarvam_key},
                )
            if resp.status_code in {401, 403}:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Sarvam AI rejected API key (HTTP {resp.status_code}).",
                    details={"engine": "sarvam", "status_code": resp.status_code},
                )
            if resp.status_code >= 500:
                return _probe_result(
                    provider_id,
                    ok=False,
                    mode="live_probe",
                    started=started,
                    summary=f"Sarvam AI returned server error (HTTP {resp.status_code}).",
                    details={"engine": "sarvam", "status_code": resp.status_code},
                )
            return _probe_result(
                provider_id,
                ok=True,
                mode="live_probe",
                started=started,
                summary=f"Sarvam AI endpoint reachable (HTTP {resp.status_code}).",
                details={
                    "engine": "sarvam",
                    "status_code": resp.status_code,
                    "asr_provider": asr_provider,
                    "tts_provider": tts_provider,
                },
            )
        except httpx.HTTPError as exc:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Sarvam AI probe failed ({_safe_error_label(exc)}).",
                details={"engine": "sarvam", "error": _safe_error_label(exc)},
            )

    if provider_id == "supabase":
        dsn = _clean_override(overrides, "SUPABASE_POSTGRES_DSN") or _get_env_value(
            env, "SUPABASE_POSTGRES_DSN"
        )
        if not dsn or _is_placeholder_secret(dsn):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "In-memory demo repository is active. Add SUPABASE_POSTGRES_DSN "
                        "to probe live PostgreSQL + pgvector."
                    ),
                    details={"engine": "in-memory-demo"},
                )
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary="SUPABASE_POSTGRES_DSN is not configured.",
                details={"missing": ["SUPABASE_POSTGRES_DSN"]},
            )

        dsn_ok, dsn_err, safe_host, _ = _validate_service_dsn(
            dsn,
            allowed_schemes={"postgresql", "postgres"},
            label="SUPABASE_POSTGRES_DSN",
        )
        if not dsn_ok:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=dsn_err,
                details={"error": "invalid_dsn"},
            )
        parsed = urlsplit(dsn)
        safe_db = parsed.path.lstrip("/") or "postgres"
        try:
            import psycopg

            async def _probe_pg() -> Any:
                conn = await psycopg.AsyncConnection.connect(dsn, connect_timeout=4)
                async with conn, conn.cursor() as cur:
                    await cur.execute("SELECT 1")
                    return await cur.fetchone()

            row = await asyncio.wait_for(_probe_pg(), timeout=_PROBE_TIMEOUT_S + 0.5)
            return _probe_result(
                provider_id,
                ok=bool(row and row[0] == 1),
                mode="live_probe",
                started=started,
                summary=f"Connected to PostgreSQL at {safe_host}/{safe_db} (SELECT 1 ok).",
                details={"host": safe_host, "database": safe_db},
            )
        except Exception as exc:  # noqa: BLE001
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Supabase PostgreSQL probe failed ({_safe_error_label(exc)}).",
                details={"host": safe_host, "error": _safe_error_label(exc)},
            )

    if provider_id == "valkey":
        url = _clean_override(overrides, "VALKEY_URL") or _get_env_value(env, "VALKEY_URL")
        if not url or _is_placeholder_secret(url):
            if effective_demo:
                return _probe_result(
                    provider_id,
                    ok=True,
                    mode="demo_simulated",
                    started=started,
                    summary=(
                        "In-memory demo ARQ queue shim is active. Add VALKEY_URL "
                        "to probe a live Valkey/Redis server."
                    ),
                    details={"engine": "in-memory-demo"},
                )
            return _probe_result(
                provider_id,
                ok=False,
                mode="not_configured",
                started=started,
                summary="VALKEY_URL is not configured.",
                details={"missing": ["VALKEY_URL"]},
            )

        url_ok, url_err, safe_host, parsed_port = _validate_service_dsn(
            url,
            allowed_schemes={"redis", "rediss"},
            label="VALKEY_URL",
        )
        if not url_ok:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=url_err,
                details={"error": "invalid_url"},
            )
        safe_port = parsed_port or 6379
        try:
            import redis.asyncio as aioredis

            client = aioredis.from_url(url, socket_connect_timeout=3, socket_timeout=3)
            try:
                pong = await asyncio.wait_for(client.ping(), timeout=_PROBE_TIMEOUT_S)
            finally:
                await client.aclose()
            return _probe_result(
                provider_id,
                ok=bool(pong),
                mode="live_probe",
                started=started,
                summary=f"Valkey / Redis PING succeeded at {safe_host}:{safe_port}.",
                details={"host": safe_host, "port": safe_port},
            )
        except Exception as exc:  # noqa: BLE001
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Valkey / Redis probe failed ({_safe_error_label(exc)}).",
                details={"host": safe_host, "port": safe_port, "error": _safe_error_label(exc)},
            )

    # provider_id == "observability"
    admin_token = _clean_override(overrides, "ADMIN_API_TOKEN") or _get_env_value(
        env, "ADMIN_API_TOKEN"
    )
    otel_endpoint = _clean_override(overrides, "OTEL_EXPORTER_OTLP_ENDPOINT") or _get_env_value(
        env, "OTEL_EXPORTER_OTLP_ENDPOINT"
    )
    axiom_dataset = _clean_override(
        overrides, "AXIOM_TRACES_DATASET", "AXIOM_DATASET"
    ) or _get_env_value(env, "AXIOM_TRACES_DATASET", alias="AXIOM_DATASET")

    token_set = bool(admin_token and not _is_placeholder_secret(admin_token))
    token_strong = token_set and len(admin_token) >= 16

    if otel_endpoint:
        url_ok, url_err = _validate_probe_url(
            otel_endpoint,
            allow_http=True,
            allowed_host_suffixes=None,
            block_private_ips=False,
        )
        if not url_ok:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"Invalid OTEL_EXPORTER_OTLP_ENDPOINT: {url_err}",
                details={"error": "invalid_probe_url"},
            )
        parsed = urlsplit(otel_endpoint)
        try:
            async with httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_S, follow_redirects=False
            ) as client:
                resp = await client.get(otel_endpoint)
            reachable = resp.status_code < 500
            return _probe_result(
                provider_id,
                ok=reachable,
                mode="live_probe",
                started=started,
                summary=(
                    f"OTLP endpoint {parsed.hostname} reachable (HTTP {resp.status_code})."
                    if reachable
                    else f"OTLP endpoint returned HTTP {resp.status_code}."
                ),
                details={
                    "otlp_host": parsed.hostname,
                    "status_code": resp.status_code,
                    "admin_token_strong": token_strong,
                    "axiom_dataset": axiom_dataset,
                },
            )
        except httpx.HTTPError as exc:
            return _probe_result(
                provider_id,
                ok=False,
                mode="live_probe",
                started=started,
                summary=f"OTLP endpoint probe failed ({_safe_error_label(exc)}).",
                details={"otlp_host": parsed.hostname, "error": _safe_error_label(exc)},
            )

    if token_set:
        return _probe_result(
            provider_id,
            ok=token_strong,
            mode="live_probe",
            started=started,
            summary=(
                f"ADMIN_API_TOKEN strength verified ({len(admin_token)} chars)."
                if token_strong
                else f"ADMIN_API_TOKEN is weak ({len(admin_token)} chars; require >= 16 chars)."
            ),
            details={"token_length": len(admin_token), "strong": token_strong},
        )

    if effective_demo:
        return _probe_result(
            provider_id,
            ok=True,
            mode="demo_simulated",
            started=started,
            summary=(
                "Local in-process OpenTelemetry histograms are active. Configure "
                "ADMIN_API_TOKEN and OTLP/Axiom for production."
            ),
            details={"admin_token_strong": False},
        )

    return _probe_result(
        provider_id,
        ok=False,
        mode="not_configured",
        started=started,
        summary="Configure ADMIN_API_TOKEN (>= 16 chars) or OTEL_EXPORTER_OTLP_ENDPOINT.",
        details={"missing": ["ADMIN_API_TOKEN", "OTEL_EXPORTER_OTLP_ENDPOINT"]},
    )


# --- D. Meta Webhook Diagnostics & HMAC Self-Tester ---


def get_webhook_diagnostics(
    base_url: str,
    active_store: dict[str, Any] | None = None,
) -> dict[str, Any]:
    env = _effective_env()
    store_fields, _ = _resolve_store_fields(env, active_store)
    clean_base = (base_url or "http://localhost:8000").rstrip("/")
    callback_url = f"{clean_base}/webhooks/whatsapp"
    verify_endpoint = (
        f"{callback_url}?hub.mode=subscribe"
        "&hub.verify_token=<WHATSAPP_VERIFY_TOKEN>&hub.challenge=123456"
    )

    verify_token = _get_env_value(env, "WHATSAPP_VERIFY_TOKEN", alias="META_VERIFY_TOKEN")
    app_secret = _get_env_value(env, "WHATSAPP_APP_SECRET", alias="META_APP_SECRET")
    graph_version = _get_env_value(
        env, "WHATSAPP_GRAPH_VERSION", alias="META_GRAPH_VERSION", default="v24.0"
    )

    verify_configured = bool(verify_token and not _is_placeholder_secret(verify_token))
    secret_configured = bool(app_secret and not _is_placeholder_secret(app_secret))

    return {
        "callback_url": callback_url,
        "verify_endpoint": verify_endpoint,
        "graph_version": graph_version,
        "verify_token_configured": verify_configured,
        "verify_token_preview": mask_secret(verify_token) if verify_configured else "",
        "app_secret_configured": secret_configured,
        "app_secret_preview": mask_secret(app_secret) if secret_configured else "",
        "subscribed_fields": ["messages"],
        "phone_number_id": store_fields["phone_number_id"],
        "hmac_header": "X-Hub-Signature-256",
        "steps": [
            "Open Meta App Dashboard -> WhatsApp -> Configuration -> Webhook.",
            f"Set Callback URL to {callback_url} (HTTPS required in production).",
            "Enter your WHATSAPP_VERIFY_TOKEN and click 'Verify and save'.",
            "Subscribe to the 'messages' field under Webhook fields.",
            (
                "Save your Meta App Secret in WHATSAPP_APP_SECRET so every POST "
                "verifies X-Hub-Signature-256."
            ),
        ],
    }


def _sign_webhook_payload(secret: str, raw: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def _verify_webhook_signature(secret: str, raw: bytes, provided_signature: str) -> bool:
    if not secret or not provided_signature:
        return False
    expected = _sign_webhook_payload(secret, raw)
    return hmac.compare_digest(
        expected.encode("utf-8"),
        provided_signature.strip().encode("utf-8"),
    )


def test_webhook_hmac(
    payload_text: str,
    secret_override: str | None = None,
    signature: str | None = None,
) -> dict[str, Any]:
    env = _effective_env()
    using_configured_secret = False

    if secret_override and not is_masked_placeholder(secret_override):
        secret = secret_override.strip()
    else:
        configured = _get_env_value(env, "WHATSAPP_APP_SECRET", alias="META_APP_SECRET")
        if configured and not _is_placeholder_secret(configured):
            secret = configured
            using_configured_secret = True
        else:
            secret = _DEFAULT_DEMO_WEBHOOK_SECRET

    raw = (payload_text or "").encode("utf-8")
    expected = _sign_webhook_payload(secret, raw)
    digest = expected.removeprefix("sha256=")
    signature_preview = f"sha256={digest[:10]}{MASK_MARKER}{digest[-6:]}"

    provided = (signature or "").strip()
    if provided:
        mode = "signature_verification"
        verified = bool(secret) and hmac.compare_digest(
            expected.encode("utf-8"),
            provided.encode("utf-8"),
        )
    else:
        mode = "self_test"
        verified = bool(secret) and _verify_webhook_signature(secret, raw, expected)

    return {
        "ok": verified,
        "mode": mode,
        "signature_preview": signature_preview,
        "payload_bytes": len(raw),
        "verified": verified,
        "using_configured_secret": using_configured_secret,
        "algorithm": "HMAC-SHA256",
        "header": "X-Hub-Signature-256",
    }


# --- E. Deterministic RTO Risk Scorer ---


def _parse_amount(value: Any) -> float:
    if value is None or value == "":
        return 0.0
    if isinstance(value, (int, float)):
        return max(0.0, float(value))
    cleaned = re.sub(r"[^0-9.]", "", str(value))
    try:
        return max(0.0, float(cleaned)) if cleaned else 0.0
    except ValueError:
        return 0.0


def _parse_tags(raw_tags: Any) -> set[str]:
    if not raw_tags:
        return set()
    if isinstance(raw_tags, str):
        return {part.strip().lower() for part in raw_tags.split(",") if part.strip()}
    return {str(tag).strip().lower() for tag in raw_tags if str(tag).strip()}


def _parse_gateways(order: dict[str, Any]) -> list[str]:
    raw = order.get("paymentGatewayNames") or order.get("payment_gateway") or []
    if isinstance(raw, str):
        return [raw.strip()] if raw.strip() else []
    return [str(g).strip() for g in raw if str(g).strip()]


def score_order_rto_risk(order: dict[str, Any]) -> dict[str, Any]:
    tags = _parse_tags(order.get("tags"))
    gateways = _parse_gateways(order)
    gateway_blob = " ".join(gateways).lower()

    financial_status = (
        str(order.get("financial_status") or order.get("displayFinancialStatus") or "")
        .strip()
        .upper()
    )
    fulfillment_status = (
        str(order.get("fulfillment_status") or order.get("displayFulfillmentStatus") or "")
        .strip()
        .upper()
    )
    cancelled = bool(order.get("cancelled_at") or order.get("cancelledAt") or "cancelled" in tags)

    is_cod = (
        "cod" in gateway_blob
        or "cash on delivery" in gateway_blob
        or (financial_status in {"PENDING", "AUTHORIZED"} and "prepaid" not in gateway_blob)
    )
    is_prepaid = financial_status in {"PAID", "PARTIALLY_REFUNDED", "REFUNDED"} and not is_cod
    is_cod_confirmed = bool(
        tags & {"bhashacart-cod-confirmed", "cod-confirmed", "cod_confirmed"}
    )
    is_fulfilled = fulfillment_status in {"FULFILLED", "DELIVERED"}

    amount = _parse_amount(
        order.get("total_price")
        if order.get("total_price") is not None
        else order.get("total_inr")
    )

    items = order.get("line_items") or order.get("items") or []
    item_count = 0
    if isinstance(items, list):
        for item in items:
            if isinstance(item, dict):
                try:
                    qty = int(item.get("quantity", 1))
                except (TypeError, ValueError):
                    qty = 1
                item_count += max(1, qty)
            else:
                item_count += 1

    raw_city = str(
        order.get("shipping_city")
        or order.get("city")
        or (order.get("shippingAddress") or {}).get("city")
        or ""
    ).strip()
    city_lower = raw_city.lower()

    raw_phone = str(order.get("customer_phone") or order.get("phone") or "").strip()
    phone_digits = re.sub(r"[^0-9]", "", raw_phone)

    factors: list[str] = []

    if cancelled:
        return {
            "rto_risk_score": 10,
            "rto_risk_level": "low",
            "rto_risk_factors": ["Order cancelled"],
            "recommended_action": "safe",
        }

    score = 18

    if is_cod and not is_cod_confirmed:
        score += 40
        factors.append("Unconfirmed COD order")
    elif is_cod and is_cod_confirmed:
        score -= 4
        factors.append("WhatsApp COD confirmed")
    elif is_prepaid:
        score -= 12
        factors.append("Prepaid order")

    if is_cod and amount >= 5000:
        score += 22
        factors.append("Very high-value COD (≥ ₹5,000)")
    elif is_cod and amount >= 3000:
        score += 15
        factors.append("High-value COD (≥ ₹3,000)")
    elif is_cod and amount >= 1500:
        score += 8
        factors.append("Mid-value COD (≥ ₹1,500)")
    elif not is_cod and amount >= 5000:
        score += 5
        factors.append("High-value prepaid order (≥ ₹5,000)")

    if item_count >= 3:
        score += 12
        factors.append(f"Multi-item basket ({item_count} units)")
    elif item_count == 2:
        score += 5
        factors.append("Multi-item basket (2 units)")

    if is_cod and city_lower and city_lower not in _TIER1_CITIES:
        score += 10
        factors.append(f"Tier-2/3 COD corridor ({raw_city})")
    elif city_lower in _TIER1_CITIES:
        score -= 4
        factors.append(f"Metro delivery hub ({raw_city})")

    if not phone_digits or len(phone_digits) < 10:
        score += 15
        factors.append("Missing or incomplete customer phone")

    if is_fulfilled:
        score -= 20
        factors.append("Already fulfilled")
    elif fulfillment_status == "IN_PROGRESS":
        score -= 8
        factors.append("Fulfillment in progress")

    if any(("rto" in t or "high-risk" in t or "ndr" in t) for t in tags):
        score += 18
        factors.append("Prior RTO / NDR risk tag")
    if any(("vip" in t or "repeat" in t) for t in tags):
        score -= 10
        factors.append("Repeat / VIP customer")

    score = max(0, min(100, round(score)))
    if score >= 65:
        level = "high"
    elif score >= 35:
        level = "medium"
    else:
        level = "low"

    if is_fulfilled:
        recommended_action = "safe" if score < 65 else "monitor"
    elif is_cod and not is_cod_confirmed:
        if score >= 65:
            recommended_action = "confirm_cod"
        elif score >= 35:
            recommended_action = "follow_up"
        else:
            recommended_action = "monitor"
    else:
        if score >= 65:
            recommended_action = "follow_up"
        elif score >= 35:
            recommended_action = "monitor"
        else:
            recommended_action = "safe"

    return {
        "rto_risk_score": score,
        "rto_risk_level": level,
        "rto_risk_factors": factors,
        "recommended_action": recommended_action,
    }


# --- F. Safe CSV Exporter ---


def _sanitize_csv_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (list, tuple)):
        text = "; ".join(str(item) for item in value)
    elif isinstance(value, dict):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = str(value)

    if text and (text[0] in _FORMULA_PREFIXES or text.lstrip(" ")[0:1] in _FORMULA_PREFIXES):
        return "'" + text
    return text


def rows_to_csv(headers: list[str], rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([_sanitize_csv_cell(h) for h in headers])
    for row in rows:
        writer.writerow([_sanitize_csv_cell(row.get(h, "")) for h in headers])
    return "\ufeff" + buf.getvalue()
