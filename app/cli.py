from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import shutil
import sys
from pathlib import Path
from time import perf_counter
from typing import Any, Literal
from uuid import UUID

import uvicorn
from google import genai
from google.genai import types
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from .config import Locale, settings, stores
from .demo_runtime import (
    DEMO_CUSTOMER_PHONE,
    DEMO_DISPLAY_NAME,
    DEMO_PHONE_ID,
    create_demo_runtime,
    is_demo_mode,
)
from .repository import Repository
from .schemas import WhatsAppMessage

Topic = Literal["shipping", "returns", "cod", "payments", "general"]
BUDGET_MS = 800.0


class SeedFAQEntry(BaseModel):
    locale: Locale
    topic: Topic
    question: str = Field(min_length=1, max_length=4096)
    answer: str = Field(min_length=1, max_length=1024)


SeedFAQList = TypeAdapter(list[SeedFAQEntry])


def _percentile(sorted_values: list[float], pct: float) -> float:
    if not sorted_values:
        return 0.0
    index = min(len(sorted_values) - 1, max(0, math.ceil((pct / 100.0) * len(sorted_values)) - 1))
    return sorted_values[index]


def _print_table(headers: list[str], rows: list[list[str]]) -> None:
    widths = [
        max(len(headers[col]), *(len(row[col]) for row in rows)) if rows else len(headers[col])
        for col in range(len(headers))
    ]
    border = "+-" + "-+-".join("-" * w for w in widths) + "-+"
    header_line = "| " + " | ".join(headers[i].ljust(widths[i]) for i in range(len(headers))) + " |"
    print(border)
    print(header_line)
    print(border)
    for row in rows:
        print("| " + " | ".join(row[i].ljust(widths[i]) for i in range(len(headers))) + " |")
    print(border)


def _cmd_run_demo(args: argparse.Namespace) -> int:
    os.environ["DEMO_MODE"] = "true"
    settings.cache_clear()
    stores.cache_clear()

    base = f"http://{args.host}:{args.port}"
    print("=" * 64)
    print("  BhashaCart AI — Local Demo Mode (Zero External Dependencies)")
    print("=" * 64)
    print(f"  Demo Store  : {DEMO_DISPLAY_NAME} (Phone ID: {DEMO_PHONE_ID})")
    print(f"  Console UI  : {base}/")
    print(f"  Admin API   : {base}/api/admin/overview")
    print(f"  Healthz     : {base}/healthz")
    print(f"  Webhook     : {base}/webhooks/whatsapp")
    print("=" * 64)
    uvicorn.run("app.main:app", host=args.host, port=args.port, reload=args.reload)
    return 0


def _cmd_verify_config(_args: argparse.Namespace) -> int:
    settings.cache_clear()
    stores.cache_clear()
    demo = is_demo_mode()

    try:
        cfg = settings()
    except ValidationError as exc:
        print(f"Configuration validation failed:\n{exc}", file=sys.stderr)
        return 1

    store_error: str | None = None
    configured_stores: dict[str, Any] = {}
    try:
        configured_stores = stores()
    except RuntimeError as exc:
        store_error = str(exc)

    rows: list[list[str]] = []
    failures = 0

    def add_check(name: str, ok: bool, detail: str, *, required: bool = True) -> None:
        nonlocal failures
        if ok:
            status = "OK"
        elif demo or not required:
            status = "WARN"
        else:
            status = "FAIL"
            failures += 1
        rows.append([name, status, detail])

    add_check("DEMO_MODE", True, "enabled" if demo else "disabled", required=False)
    add_check("GEMINI_MODEL", bool(cfg.gemini_model), cfg.gemini_model)
    add_check("GEMINI_EMBEDDING_MODEL", bool(cfg.gemini_embedding_model), cfg.gemini_embedding_model)
    add_check(
        "GEMINI_API_KEY",
        bool(cfg.gemini_api_key.get_secret_value()),
        "configured" if cfg.gemini_api_key.get_secret_value() else "missing",
    )
    add_check("ASR_PROVIDER", cfg.asr_provider in {"sarvam", "bhashini"}, cfg.asr_provider)
    add_check("TTS_PROVIDER", cfg.tts_provider in {"sarvam", "bhashini"}, cfg.tts_provider)

    if cfg.asr_provider == "sarvam" or cfg.tts_provider == "sarvam":
        has_sarvam = bool(cfg.sarvam_api_key.get_secret_value())
        add_check(
            "SARVAM_API_KEY",
            has_sarvam,
            "configured" if has_sarvam else "missing",
            required=True,
        )
    if cfg.asr_provider == "bhashini" or cfg.tts_provider == "bhashini":
        add_check(
            "BHASHINI_COMPUTE_URL",
            bool(cfg.bhashini_compute_url),
            cfg.bhashini_compute_url or "missing",
            required=True,
        )
        has_bhashini_key = bool(cfg.bhashini_api_key.get_secret_value())
        add_check(
            "BHASHINI_API_KEY",
            has_bhashini_key,
            "configured" if has_bhashini_key else "missing",
            required=True,
        )
        if cfg.asr_provider == "bhashini":
            asr_services = cfg.bhashini_asr_services
            add_check(
                "BHASHINI_ASR_SERVICES",
                bool(asr_services),
                f"{len(asr_services)} locale(s): {', '.join(sorted(asr_services))}" if asr_services else "missing",
                required=True,
            )
        if cfg.tts_provider == "bhashini":
            tts_services = cfg.bhashini_tts_services
            add_check(
                "BHASHINI_TTS_SERVICES",
                bool(tts_services),
                f"{len(tts_services)} locale(s): {', '.join(sorted(tts_services))}" if tts_services else "missing",
                required=True,
            )
        ffmpeg_path = shutil.which("ffmpeg")
        add_check(
            "FFMPEG_BINARY",
            bool(ffmpeg_path),
            ffmpeg_path or "ffmpeg not found on PATH",
            required=True,
        )

    if store_error:
        add_check("STORES_JSON", False, store_error, required=True)
    else:
        count = len(configured_stores)
        domains = ", ".join(s.shop_domain for s in configured_stores.values()) or "none"
        add_check("STORES_JSON", count > 0, f"{count} store(s): {domains}", required=True)

    add_check(
        "WHATSAPP_APP_SECRET",
        bool(cfg.whatsapp_app_secret.get_secret_value()),
        "configured" if cfg.whatsapp_app_secret.get_secret_value() else "missing",
    )
    add_check(
        "WHATSAPP_VERIFY_TOKEN",
        bool(cfg.whatsapp_verify_token.get_secret_value()),
        "configured" if cfg.whatsapp_verify_token.get_secret_value() else "missing",
    )
    add_check(
        "SUPABASE_POSTGRES_DSN",
        bool(cfg.supabase_postgres_dsn.get_secret_value()),
        "configured" if cfg.supabase_postgres_dsn.get_secret_value() else "missing",
    )
    add_check(
        "VALKEY_URL",
        bool(cfg.valkey_url.get_secret_value()),
        cfg.valkey_url.get_secret_value(),
    )
    has_admin_token = bool(cfg.admin_api_token.get_secret_value())
    add_check(
        "ADMIN_API_TOKEN",
        has_admin_token,
        "configured" if has_admin_token else "missing (admin console unprotected)",
        required=True,
    )
    add_check(
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        True,
        cfg.otel_exporter_otlp_endpoint or "disabled (in-process metrics only)",
        required=False,
    )

    prod_keys: list[str] = []
    if demo:
        if cfg.gemini_api_key.get_secret_value():
            prod_keys.append("GEMINI_API_KEY")
        if cfg.sarvam_api_key.get_secret_value():
            prod_keys.append("SARVAM_API_KEY")
        if cfg.bhashini_api_key.get_secret_value():
            prod_keys.append("BHASHINI_API_KEY")
        if cfg.whatsapp_app_secret.get_secret_value():
            prod_keys.append("WHATSAPP_APP_SECRET")
        if cfg.supabase_postgres_dsn.get_secret_value():
            prod_keys.append("SUPABASE_POSTGRES_DSN")
        if configured_stores:
            prod_keys.append("STORES_JSON")
        if prod_keys:
            add_check(
                "DEMO_MODE_GUARD",
                False,
                f"DEMO_MODE=true alongside production key(s): {', '.join(prod_keys)}",
                required=False,
            )

    _print_table(["CHECK", "STATUS", "VALUE"], rows)
    if demo and prod_keys:
        print(
            f"\nWARNING: DEMO_MODE=true is enabled alongside configured production key(s) "
            f"({', '.join(prod_keys)}). Unset DEMO_MODE before deploying to production."
        )
    if failures:
        print(
            f"\nConfig verification failed with {failures} missing/invalid required setting(s). "
            "Set DEMO_MODE=true for zero-dependency local testing.",
            file=sys.stderr,
        )
        return 1
    print("\nConfiguration verified successfully.")
    return 0


async def _seed_faqs_async(file_path: Path, store_id: UUID, dry_run: bool) -> int:
    if not file_path.is_file():
        print(f"FAQ file not found: {file_path}", file=sys.stderr)
        return 1

    try:
        raw = json.loads(file_path.read_text(encoding="utf-8"))
        entries = SeedFAQList.validate_python(raw)
    except (json.JSONDecodeError, ValidationError) as exc:
        print(f"Invalid FAQ JSON payload:\n{exc}", file=sys.stderr)
        return 1

    if not entries:
        print("No FAQ entries found in file.")
        return 0

    if dry_run:
        rows = [
            [str(idx), item.locale, item.topic, item.question[:48]]
            for idx, item in enumerate(entries, start=1)
        ]
        _print_table(["#", "LOCALE", "TOPIC", "QUESTION"], rows)
        print(f"\nDry run complete: {len(entries)} FAQ(s) validated for store {store_id}.")
        return 0

    cfg = settings()
    api_key = cfg.gemini_api_key.get_secret_value()
    dsn = cfg.supabase_postgres_dsn.get_secret_value()
    if not api_key or not dsn:
        print(
            "GEMINI_API_KEY and SUPABASE_POSTGRES_DSN are required to seed FAQs "
            "(or pass --dry-run to validate only).",
            file=sys.stderr,
        )
        return 1

    ai = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=10000)).aio
    pool = AsyncConnectionPool(conninfo=dsn, min_size=1, max_size=4, timeout=5, open=False)
    inserted = 0
    try:
        await pool.open(wait=True, timeout=10)
        repo = Repository(pool)
        for item in entries:
            response = await ai.models.embed_content(
                model=cfg.gemini_embedding_model,
                contents=item.question,
                config=types.EmbedContentConfig(
                    output_dimensionality=768,
                    task_type="RETRIEVAL_DOCUMENT",
                ),
            )
            vector = response.embeddings[0].values if response.embeddings else None
            if not vector or len(vector) != 768:
                raise RuntimeError("Gemini returned an invalid 768-dim embedding")
            await repo.create_faq(
                store_id,
                item.locale,
                item.topic,
                item.question,
                item.answer,
                cfg.gemini_embedding_model,
                list(vector),
            )
            inserted += 1
    finally:
        await ai.aclose()
        await pool.close()

    print(
        f"Seeded {inserted} FAQ(s) into public.faqs for store {store_id} "
        f"(model={cfg.gemini_embedding_model})."
    )
    return 0


def _cmd_seed_faqs(args: argparse.Namespace) -> int:
    try:
        store_id = UUID(args.store_id)
    except ValueError:
        print(f"Invalid --store-id UUID: {args.store_id}", file=sys.stderr)
        return 1
    return asyncio.run(_seed_faqs_async(Path(args.file), store_id, args.dry_run))


async def _benchmark_async(iterations: int) -> int:
    os.environ["DEMO_MODE"] = "true"
    rt = create_demo_runtime()
    model = settings().gemini_embedding_model
    faq_key = f"faq:v2:{rt.store.store_id}:hi-IN:shipping:{model}"

    timings: dict[str, list[float]] = {
        "text_order_track": [],
        "voice_order_track": [],
        "faq_cache_miss": [],
        "faq_cache_hit": [],
        "cod_confirm_flow": [],
    }

    try:
        for i in range(iterations):
            # 1. Text order tracking
            t0 = perf_counter()
            await rt.run_sandbox_turn(
                WhatsAppMessage.model_validate(
                    {
                        "id": f"wamid.bench.trk.{i}",
                        "from": DEMO_CUSTOMER_PHONE,
                        "type": "text",
                        "text": {"body": "mera order #1042 kahan hai?"},
                    }
                )
            )
            timings["text_order_track"].append((perf_counter() - t0) * 1000.0)

            # 2. Voice note tracking (ASR -> Gemini -> Shopify -> TTS)
            t0 = perf_counter()
            await rt.run_sandbox_turn(
                WhatsAppMessage.model_validate(
                    {
                        "id": f"wamid.bench.voc.{i}",
                        "from": DEMO_CUSTOMER_PHONE,
                        "type": "audio",
                        "audio": {"id": f"92000{i}"},
                    }
                ),
                asr_override={
                    "transcript": "என் ஆர்டர் #1042 எங்கே?",
                    "language_code": "ta-IN",
                    "confidence": 0.95,
                },
            )
            timings["voice_order_track"].append((perf_counter() - t0) * 1000.0)

            # 3. FAQ cache miss (force cold bucket)
            await rt.redis.delete(faq_key)
            t0 = perf_counter()
            await rt.run_sandbox_turn(
                WhatsAppMessage.model_validate(
                    {
                        "id": f"wamid.bench.fmiss.{i}",
                        "from": DEMO_CUSTOMER_PHONE,
                        "type": "text",
                        "text": {"body": "shipping me kitne din lagte hain?"},
                    }
                )
            )
            timings["faq_cache_miss"].append((perf_counter() - t0) * 1000.0)

            # 4. FAQ cache hit (warm Valkey bucket)
            t0 = perf_counter()
            await rt.run_sandbox_turn(
                WhatsAppMessage.model_validate(
                    {
                        "id": f"wamid.bench.fhit.{i}",
                        "from": DEMO_CUSTOMER_PHONE,
                        "type": "text",
                        "text": {"body": "shipping me kitne din lagte hain?"},
                    }
                )
            )
            timings["faq_cache_hit"].append((perf_counter() - t0) * 1000.0)

            # 5. Two-step COD confirmation flow (prompt + interactive button tap)
            order_1043 = rt.state.orders["gid://shopify/Order/5001043"]
            order_1043["tags"] = []
            for key in list(rt.repo._actions):
                if rt.repo._actions[key]["order_id"] == "gid://shopify/Order/5001043":
                    rt.repo._actions.pop(key, None)

            t0 = perf_counter()
            prompt_res = await rt.run_sandbox_turn(
                WhatsAppMessage.model_validate(
                    {
                        "id": f"wamid.bench.codp.{i}",
                        "from": DEMO_CUSTOMER_PHONE,
                        "type": "text",
                        "text": {"body": "confirm COD for #1043"},
                    }
                )
            )
            buttons = (prompt_res["outbound"][0].get("buttons") or []) if prompt_res["outbound"] else []
            if buttons:
                await rt.run_sandbox_turn(
                    WhatsAppMessage.model_validate(
                        {
                            "id": f"wamid.bench.codt.{i}",
                            "from": DEMO_CUSTOMER_PHONE,
                            "type": "interactive",
                            "interactive": {
                                "type": "button_reply",
                                "button_reply": {"id": buttons[0]["id"]},
                            },
                        }
                    )
                )
            timings["cod_confirm_flow"].append((perf_counter() - t0) * 1000.0)
    finally:
        await rt.aclose()

    rows: list[list[str]] = []
    all_samples: list[float] = []
    for scenario, values in timings.items():
        ordered = sorted(values)
        all_samples.extend(ordered)
        p50 = _percentile(ordered, 50)
        p95 = _percentile(ordered, 95)
        avg = sum(ordered) / len(ordered)
        mx = ordered[-1]
        status = "PASS" if p95 <= BUDGET_MS else "FAIL"
        rows.append(
            [
                scenario,
                str(len(ordered)),
                f"{p50:.2f} ms",
                f"{p95:.2f} ms",
                f"{avg:.2f} ms",
                f"{mx:.2f} ms",
                status,
            ]
        )

    all_sorted = sorted(all_samples)
    overall_p50 = _percentile(all_sorted, 50)
    overall_p95 = _percentile(all_sorted, 95)
    overall_pass = overall_p95 <= BUDGET_MS

    print(
        f"BhashaCart AI Warm-Path Benchmark "
        f"(iterations={iterations}, budget={BUDGET_MS:.0f} ms)"
    )
    _print_table(
        ["SCENARIO", "RUNS", "P50", "P95", "AVG", "MAX", "BUDGET"],
        rows,
    )
    print(
        f"\nOverall Warm Path: P50={overall_p50:.2f} ms | P95={overall_p95:.2f} ms | "
        f"Budget={BUDGET_MS:.0f} ms -> {'PASS' if overall_pass else 'FAIL'}"
    )
    return 0 if overall_pass else 1


def _cmd_benchmark(args: argparse.Namespace) -> int:
    if args.iterations < 1:
        print("--iterations must be >= 1", file=sys.stderr)
        return 1
    return asyncio.run(_benchmark_async(args.iterations))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bhashacart",
        description="BhashaCart AI merchant operations, local demo runner, and benchmark CLI.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    run_demo = sub.add_parser("run-demo", help="Launch BhashaCart AI locally in Demo Mode.")
    run_demo.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    run_demo.add_argument("--port", type=int, default=8000, help="Bind port (default: 8000)")
    run_demo.add_argument("--reload", action="store_true", help="Enable uvicorn auto-reload")
    run_demo.set_defaults(func=_cmd_run_demo)

    verify = sub.add_parser("verify-config", help="Validate environment settings and store config.")
    verify.set_defaults(func=_cmd_verify_config)

    seed = sub.add_parser("seed-faqs", help="Embed and insert merchant FAQs into Postgres.")
    seed.add_argument("--file", required=True, help="Path to JSON array of {locale, topic, question, answer}")
    seed.add_argument("--store-id", required=True, help="Target tenant store UUID")
    seed.add_argument("--dry-run", action="store_true", help="Validate JSON without calling Gemini/DB")
    seed.set_defaults(func=_cmd_seed_faqs)

    bench = sub.add_parser("benchmark", help="Benchmark warm-path latencies through DemoRuntime.")
    bench.add_argument("--iterations", type=int, default=20, help="Iterations per scenario (default: 20)")
    bench.set_defaults(func=_cmd_benchmark)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
