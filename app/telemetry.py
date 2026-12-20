import math
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from threading import Lock
from time import perf_counter, time
from typing import Any

from opentelemetry import metrics, trace
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.metrics.view import ExplicitBucketHistogramAggregation, View
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from .config import settings

METRIC = "bhashacart.hop.duration"
BUDGET_MS = 800
MAX_SAMPLES_PER_HOP = 500
INGRESS_TIME: ContextVar[float | None] = ContextVar("ingress_time", default=None)
TRACE_EVENTS: ContextVar[list[dict[str, Any]] | None] = ContextVar("trace_events", default=None)

WARM_PATH_TARGETS: list[dict[str, Any]] = [
    {"hop": "webhook_queue", "label": "Webhook + Queue", "target_ms": 30},
    {"hop": "asr", "label": "Sarvam / Bhashini ASR", "target_ms": 220},
    {"hop": "llm_ttft", "label": "Gemini Flash TTFT", "target_ms": 280},
    {"hop": "shopify_api", "label": "Shopify GraphQL", "target_ms": 120},
    {"hop": "tts_first_chunk", "label": "TTS First Chunk", "target_ms": 120},
]
_TARGET_BY_HOP: dict[str, int] = {item["hop"]: int(item["target_ms"]) for item in WARM_PATH_TARGETS}
_TARGET_ORDER: dict[str, int] = {item["hop"]: idx for idx, item in enumerate(WARM_PATH_TARGETS)}

_HISTOGRAM_LOCK = Lock()
_HISTOGRAM_PROVIDER: Any = None
_HISTOGRAM: metrics.Histogram | None = None


def _percentile(sorted_values: list[float], pct: float) -> float:
    if not sorted_values:
        return 0.0
    index = min(len(sorted_values) - 1, max(0, math.ceil((pct / 100.0) * len(sorted_values)) - 1))
    return sorted_values[index]


class MetricsStore:
    def __init__(self, maxlen: int = MAX_SAMPLES_PER_HOP):
        self._maxlen = maxlen
        self._lock = Lock()
        self._samples: dict[str, deque[tuple[float, bool]]] = {}

    def record(self, hop: str, elapsed_ms: float, outcome: str = "ok") -> None:
        is_error = outcome != "ok"
        with self._lock:
            bucket = self._samples.get(hop)
            if bucket is None:
                bucket = deque(maxlen=self._maxlen)
                self._samples[hop] = bucket
            bucket.append((elapsed_ms, is_error))

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            items = [(name, list(samples)) for name, samples in self._samples.items() if samples]
        items.sort(key=lambda item: (_TARGET_ORDER.get(item[0], len(_TARGET_ORDER)), item[0]))
        hops: list[dict[str, Any]] = []
        for name, samples in items:
            values = sorted(duration for duration, _ in samples)
            count = len(values)
            errors = sum(1 for _, is_error in samples if is_error)
            hops.append({
                "hop": name,
                "count": count,
                "errors": errors,
                "p50_ms": round(_percentile(values, 50), 2),
                "p95_ms": round(_percentile(values, 95), 2),
                "avg_ms": round(sum(values) / count, 2),
                "max_ms": round(values[-1], 2),
                "target_ms": _TARGET_BY_HOP.get(name),
            })
        return {
            "budget_ms": BUDGET_MS,
            "warm_path_targets": WARM_PATH_TARGETS,
            "hops": hops,
        }

    def reset(self) -> None:
        with self._lock:
            self._samples.clear()


METRICS_STORE = MetricsStore()


def _get_histogram() -> metrics.Histogram:
    global _HISTOGRAM_PROVIDER, _HISTOGRAM
    provider = metrics.get_meter_provider()
    if _HISTOGRAM is None or _HISTOGRAM_PROVIDER is not provider:
        with _HISTOGRAM_LOCK:
            provider = metrics.get_meter_provider()
            if _HISTOGRAM is None or _HISTOGRAM_PROVIDER is not provider:
                _HISTOGRAM = metrics.get_meter(__name__).create_histogram(METRIC, unit="ms")
                _HISTOGRAM_PROVIDER = provider
    return _HISTOGRAM


def configure(service: str) -> None:
    global _HISTOGRAM_PROVIDER, _HISTOGRAM
    endpoint = settings().otel_exporter_otlp_endpoint.rstrip("/")
    resource = Resource.create({"service.name": service})
    traces = TracerProvider(resource=resource)
    readers = []
    if endpoint:
        traces.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint + "/v1/traces")))
        readers.append(PeriodicExportingMetricReader(
            OTLPMetricExporter(endpoint + "/v1/metrics"), export_interval_millis=10000
        ))
    trace.set_tracer_provider(traces)
    metrics.set_meter_provider(MeterProvider(
        resource=resource,
        metric_readers=readers,
        views=[View(instrument_name=METRIC, aggregation=ExplicitBucketHistogramAggregation(
            boundaries=[5, 10, 20, 30, 50, 80, 120, 160, 220, 280, 400, 600, 800, 1200, 2500, 5000]
        ))],
    ))
    with _HISTOGRAM_LOCK:
        _HISTOGRAM_PROVIDER = None
        _HISTOGRAM = None


def observe(hop: str, elapsed_ms: float, outcome: str = "ok", **dimensions: str) -> None:
    duration = max(0.0, float(elapsed_ms))
    _get_histogram().record(duration, {"hop": hop, "outcome": outcome, **dimensions})
    METRICS_STORE.record(hop, duration, outcome)
    events = TRACE_EVENTS.get()
    if events is not None:
        events.append({"hop": hop, "duration_ms": round(duration, 2), "outcome": outcome})


def metrics_snapshot() -> dict[str, Any]:
    return METRICS_STORE.snapshot()


def reset_metrics() -> None:
    METRICS_STORE.reset()


@contextmanager
def capture_trace() -> Iterator[list[dict[str, Any]]]:
    events: list[dict[str, Any]] = []
    token = TRACE_EVENTS.set(events)
    try:
        yield events
    finally:
        TRACE_EVENTS.reset(token)


@contextmanager
def response_clock(ingress_time: float) -> Iterator[None]:
    token = INGRESS_TIME.set(ingress_time)
    try:
        yield
    finally:
        INGRESS_TIME.reset(token)


def response_ready(kind: str) -> None:
    start = INGRESS_TIME.get()
    if start is not None:
        observe("live_ingress_to_response_ready", (time() - start) * 1000, response_kind=kind)
        INGRESS_TIME.set(None)


@contextmanager
def hop(name: str) -> Iterator[None]:
    start = perf_counter()
    outcome = "ok"
    with trace.get_tracer(__name__).start_as_current_span(
        name, record_exception=False, set_status_on_exception=False
    ) as span:
        try:
            yield
        except BaseException:
            outcome = "error"
            span.set_status(trace.StatusCode.ERROR)
            raise
        finally:
            observe(name, (perf_counter() - start) * 1000, outcome)
