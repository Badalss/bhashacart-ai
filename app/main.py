import hashlib
import hmac
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path as FilePath
from time import time
from typing import Annotated

import httpx
from arq.connections import ArqRedis, create_pool
from fastapi import FastAPI, Header, HTTPException, Path, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from psycopg_pool import AsyncConnectionPool
from pydantic import ValidationError
from redis.exceptions import RedisError
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .admin_api import router as admin_router
from .ai_orchestrator import Orchestrator
from .config import BULK_QUEUE, DAY, HIGH_QUEUE, Digits, settings, stores
from .demo_runtime import create_demo_runtime, is_demo_mode
from .repository import Repository
from .schemas import BulkCODJob, WhatsAppWebhook
from .telemetry import configure, hop

LOG = logging.getLogger(__name__)
MAX_WEBHOOK_BYTES = 512 * 1024
PROPAGATOR = TraceContextTextMapPropagator()
STATIC_DIR = FilePath(__file__).resolve().parent / "static"
DEV_CORS_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
]
FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<rect width="64" height="64" rx="14" fill="#4F46E5"/>'
    '<text x="32" y="45" text-anchor="middle" fill="#FFFFFF" '
    'font-family="Noto Sans Devanagari, Segoe UI, sans-serif" '
    'font-size="38" font-weight="700">भ</text>'
    "</svg>"
)
SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
    (
        b"content-security-policy",
        (
            b"default-src 'self'; script-src 'self'; "
            b"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            b"font-src 'self' https://fonts.gstatic.com data:; "
            b"img-src 'self' data: https:; connect-src 'self'; "
            b"frame-ancestors 'none'; base-uri 'self'"
        ),
    ),
)


class CacheControlMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        cache_value: bytes | None = None
        if path.startswith("/assets/"):
            cache_value = b"public, max-age=31536000, immutable"
        elif path == "/":
            cache_value = b"no-cache"

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                if cache_value is not None:
                    status = message.get("status", 200)
                    if path == "/" or status == 200:
                        headers = [(k, v) for k, v in headers if k.lower() != b"cache-control"]
                        headers.append((b"cache-control", cache_value))
                existing = {k.lower() for k, _ in headers}
                for hdr_key, hdr_val in SECURITY_HEADERS:
                    if hdr_key not in existing:
                        headers.append((hdr_key, hdr_val))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    if is_demo_mode():
        demo = create_demo_runtime()
        app.state.demo = demo
        app.state.redis = demo.redis
        app.state.repo = demo.repo
        app.state.ai = demo.ai
        app.state.http = demo.http
        app.state.orchestrator = demo.orchestrator
        app.state.pool = None
        try:
            yield
        finally:
            await demo.aclose()
        return

    cfg = settings()
    try:
        stores()
    except RuntimeError as exc:
        LOG.warning("STORES_JSON invalid on startup (%s)", type(exc).__name__)

    app.state.demo = None
    app.state.redis = None
    app.state.pool = None
    app.state.repo = None
    app.state.ai = None
    app.state.http = None
    app.state.orchestrator = None

    try:
        app.state.redis = await create_pool(cfg.redis_settings())
    except (RedisError, OSError) as exc:
        LOG.warning(
            "Valkey/Redis unavailable on startup (%s); queue features degraded",
            type(exc).__name__,
        )

    dsn = cfg.supabase_postgres_dsn.get_secret_value().strip()
    if dsn:
        pool = AsyncConnectionPool(dsn, min_size=1, max_size=8, open=False)
        try:
            await pool.open(wait=True, timeout=10)
            app.state.pool = pool
            app.state.repo = Repository(pool)
        except Exception as exc:  # noqa: BLE001 — allow API & Integrations Studio to boot before DB is reachable
            LOG.warning("Postgres pool unavailable on startup (%s)", type(exc).__name__)
            with suppress(Exception):
                await pool.close()

    app.state.http = httpx.AsyncClient(
        timeout=httpx.Timeout(5, connect=2),
        follow_redirects=False,
        limits=httpx.Limits(max_connections=48, max_keepalive_connections=24),
    )

    gemini_key = cfg.gemini_api_key.get_secret_value().strip()
    if gemini_key:
        app.state.ai = genai.Client(
            api_key=gemini_key,
            http_options=types.HttpOptions(timeout=5000),
        ).aio
        if app.state.repo is not None and app.state.redis is not None:
            app.state.orchestrator = Orchestrator(
                app.state.http,
                app.state.redis,
                app.state.repo,
                app.state.ai,
            )

    try:
        yield
    finally:
        if app.state.http is not None:
            await app.state.http.aclose()
        if app.state.ai is not None:
            await app.state.ai.aclose()
        if app.state.pool is not None:
            await app.state.pool.close()
        if app.state.redis is not None:
            await app.state.redis.aclose()


configure("bhashacart-api")
app = FastAPI(title="BhashaCart AI", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(CacheControlMiddleware)
# Exclude health probes, Meta GET verification (secret query param), and admin SSE/export
# endpoints (which may carry query tokens) so credentials are never exported in OTLP traces.
FastAPIInstrumentor.instrument_app(
    app,
    excluded_urls=r"healthz,readyz,/webhooks/whatsapp,/api/admin/stream,/api/admin/export",
)
app.include_router(admin_router)


@app.get("/healthz")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/readyz")
async def ready(request: Request) -> dict[str, str]:
    redis = getattr(request.app.state, "redis", None)
    if redis is None:
        raise HTTPException(status_code=503, detail="queue unavailable")
    try:
        await redis.ping()
    except RedisError:
        raise HTTPException(status_code=503, detail="queue unavailable") from None
    return {"status": "ready"}


def valid_secret(provided: str, expected: str) -> bool:
    return bool(expected) and hmac.compare_digest(provided.encode(), expected.encode())


@app.get("/webhooks/whatsapp", response_class=PlainTextResponse)
async def verify(
    mode: Annotated[str, Query(alias="hub.mode")],
    token: Annotated[str, Query(alias="hub.verify_token")],
    challenge: Annotated[str, Query(alias="hub.challenge", pattern=r"^[\x21-\x3b\x3d\x3f-\x7e]{1,256}$")],
) -> str:
    if mode != "subscribe" or not valid_secret(token, settings().whatsapp_verify_token.get_secret_value()):
        raise HTTPException(status_code=403, detail="verification refused")
    return challenge


async def enqueue(
    redis: ArqRedis,
    queue: str,
    job: str,
    key: str,
    phone_id: str,
    payload: str,
    received_at: float,
) -> None:
    if await redis.exists(key):
        return
    trace_headers: dict[str, str] = {}
    PROPAGATOR.inject(trace_headers)
    job_id = hashlib.sha256(key.encode()).hexdigest()
    # ARQ atomically reserves its deterministic job ID and adds the queue entry.
    # Write the longer-lived marker only after a job exists so an enqueue failure
    # can be retried without leaving a marker for work that was never queued.
    await redis.enqueue_job(
        job, phone_id, payload, received_at, trace_headers,
        _job_id=job_id, _queue_name=queue, _expires=DAY,
    )
    await redis.set(key, "1", nx=True, ex=DAY)


@app.post("/webhooks/whatsapp")
async def receive(
    request: Request,
    signature: Annotated[str, Header(alias="X-Hub-Signature-256")] = "",
) -> Response:
    received_at = time()
    with hop("webhook_queue"):
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_WEBHOOK_BYTES:
                raise HTTPException(status_code=413, detail="webhook too large")
            raw.extend(chunk)
        secret = settings().whatsapp_app_secret.get_secret_value()
        expected = "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
        if not secret or not valid_secret(signature, expected):
            raise HTTPException(status_code=401, detail="invalid webhook signature")
        try:
            webhook = WhatsAppWebhook.model_validate_json(raw)
        except ValidationError:
            raise HTTPException(status_code=400, detail="invalid webhook payload") from None

        redis: ArqRedis | None = getattr(request.app.state, "redis", None)
        if redis is None:
            raise HTTPException(status_code=503, detail="queue unavailable")
        configured_stores = stores()
        try:
            for entry in webhook.entry:
                for change in entry.changes:
                    metadata = change.value.metadata
                    if change.field != "messages" or not metadata:
                        continue
                    if metadata.phone_number_id not in configured_stores:
                        LOG.warning("Ignoring webhook for unconfigured phone_number_id")
                        continue
                    phone_id = metadata.phone_number_id
                    for message in change.value.messages:
                        if message.type in {"text", "audio", "interactive", "button"}:
                            await enqueue(
                                redis, HIGH_QUEUE, "process_live",
                                f"wa:dedup:{phone_id}:{message.id}", phone_id,
                                message.model_dump_json(by_alias=True), received_at,
                            )
        except RedisError:
            raise HTTPException(status_code=503, detail="queue unavailable") from None
    return Response(status_code=200)


@app.post("/internal/cod/{phone_id}", status_code=202)
async def schedule_cod(
    request: Request,
    phone_id: Annotated[Digits, Path()],
    job: BulkCODJob,
    authorization: Annotated[str, Header()] = "",
) -> dict[str, str]:
    store = stores().get(phone_id)
    token = store.bulk_api_token.get_secret_value() if store else ""
    if not store or not token or not valid_secret(authorization, f"Bearer {token}"):
        raise HTTPException(status_code=401, detail="verification refused")
    if not store.cod_template:
        raise HTTPException(status_code=409, detail="COD template not configured")
    redis: ArqRedis | None = getattr(request.app.state, "redis", None)
    if redis is None:
        raise HTTPException(status_code=503, detail="queue unavailable")
    order = job.order_name.lstrip("#").casefold()
    try:
        await enqueue(
            redis, BULK_QUEUE, "process_bulk",
            f"cod:dedup:{phone_id}:{job.campaign_id}:{order}", phone_id, job.model_dump_json(), time(),
        )
    except RedisError:
        raise HTTPException(status_code=503, detail="queue unavailable") from None
    return {"status": "accepted"}


if (STATIC_DIR / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")


@app.get("/favicon.ico", include_in_schema=False)
async def favicon() -> Response:
    return Response(
        content=FAVICON_SVG,
        media_type="image/svg+xml",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/", include_in_schema=False)
async def console_index() -> Response:
    index = STATIC_DIR / "index.html"
    if index.is_file():
        return FileResponse(index)
    return PlainTextResponse("BhashaCart AI API is running. Build frontend/ to serve the Merchant Console.")
