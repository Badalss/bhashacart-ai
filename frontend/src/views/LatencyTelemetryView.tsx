import { useMemo } from "react";
import {
  Activity,
  ArrowRight,
  Cpu,
  Database,
  Gauge,
  KeyRound,
  MessageSquare,
  Mic,
  Radio,
  RefreshCw,
  Server,
  ShoppingBag,
  Zap,
} from "lucide-react";
import { SkeletonCard } from "../components/Skeleton";
import { useConsoleStore, useUIStore } from "../store";
import type { IntegrationProvider, NavTab, WarmPathTarget } from "../types";
import { formatMs, formatNumberIN } from "../utils/format";

export interface LatencyTelemetryViewProps {
  onRefresh?: () => void;
  onNavigate?: (tab: NavTab) => void;
}

const DEFAULT_WARM_TARGETS: WarmPathTarget[] = [
  { hop: "webhook_queue", label: "Webhook Queue", target_ms: 30 },
  { hop: "asr", label: "Sarvam ASR", target_ms: 220 },
  { hop: "llm_ttft", label: "Gemini TTFT", target_ms: 280 },
  { hop: "shopify_api", label: "Shopify GraphQL", target_ms: 120 },
  { hop: "tts_first_chunk", label: "TTS First Chunk", target_ms: 120 },
];

const HOP_COLORS = [
  "bg-slate-600",
  "bg-orange-500",
  "bg-indigo-600",
  "bg-emerald-500",
  "bg-cyan-500",
  "bg-violet-500",
];

function getProviderIcon(providerId: string) {
  switch (providerId) {
    case "shopify":
      return ShoppingBag;
    case "whatsapp":
      return MessageSquare;
    case "gemini":
      return Cpu;
    case "voice":
      return Mic;
    case "supabase":
      return Database;
    case "valkey":
      return Server;
    case "observability":
      return Radio;
    default:
      return KeyRound;
  }
}

function summarizeProviderStatus(provider: IntegrationProvider): {
  badge: string;
  tone: "configured" | "partial" | "missing";
  detail: string;
  configuredFields: number;
  totalFields: number;
} {
  const fields = provider.fields ?? [];
  const configuredFields = fields.filter((f) => f.configured).length;
  const totalFields = fields.length;

  const normalized = (provider.status || "").toLowerCase();
  const tone: "configured" | "partial" | "missing" =
    normalized === "configured"
      ? "configured"
      : normalized === "partial"
        ? "partial"
        : "missing";

  const badge =
    tone === "configured"
      ? "Configured"
      : tone === "partial"
        ? "Partial"
        : "Not Configured";

  const previews = fields
    .filter((f) => f.configured && f.value_preview)
    .map((f) => `${f.label}: ${f.value_preview}`);

  const detail =
    previews.length > 0
      ? previews.slice(0, 2).join(" · ")
      : tone === "missing"
        ? "Not configured — add credentials in Integrations"
        : `${configuredFields}/${totalFields} required fields configured`;

  return { badge, tone, detail, configuredFields, totalFields };
}

export function LatencyTelemetryView({
  onRefresh,
  onNavigate,
}: LatencyTelemetryViewProps = {}) {
  const { metrics, integrations, demoMode, refreshAll } = useConsoleStore();
  const { syncing, setDeepLink } = useUIStore();

  const navigateToIntegrations = (providerId?: string) => {
    if (providerId) {
      setDeepLink({
        tab: "integrations",
        kind: "provider",
        id: providerId,
      });
    }
    if (onNavigate) {
      onNavigate("integrations");
    } else {
      window.location.hash = "#integrations";
    }
  };

  const budgetMs = metrics?.budget_ms || 800;
  const targets =
    metrics?.warm_path_targets && metrics.warm_path_targets.length > 0
      ? metrics.warm_path_targets
      : DEFAULT_WARM_TARGETS;
  const hops = metrics?.hops ?? [];

  const hopMap = useMemo(() => {
    const m = new Map<string, (typeof hops)[number]>();
    for (const h of hops) m.set(h.hop, h);
    return m;
  }, [hops]);

  const targetSum = useMemo(
    () => targets.reduce((acc, t) => acc + (t.target_ms || 0), 0),
    [targets]
  );

  const measuredP50Sum = useMemo(
    () =>
      targets.reduce((acc, t) => acc + (hopMap.get(t.hop)?.p50_ms ?? 0), 0),
    [targets, hopMap]
  );

  const measuredP95Sum = useMemo(
    () =>
      targets.reduce((acc, t) => acc + (hopMap.get(t.hop)?.p95_ms ?? 0), 0),
    [targets, hopMap]
  );

  const handleRefresh = async () => {
    await refreshAll(true);
    onRefresh?.();
  };

  const providers = integrations?.providers ?? [];

  const barScale = Math.max(budgetMs, targetSum, measuredP95Sum, 800);
  const slaMarkerPct = Math.min(99.5, (budgetMs / barScale) * 100);

  const budgetRows = [
    {
      id: "design",
      title: "Design Allocation",
      total: targetSum,
      segments: targets.map((t) => ({
        hop: t.hop,
        label: t.label,
        ms: t.target_ms,
      })),
    },
    {
      id: "p50",
      title: "Live Measured P50",
      total: measuredP50Sum,
      segments: targets.map((t) => ({
        hop: t.hop,
        label: t.label,
        ms: hopMap.get(t.hop)?.p50_ms ?? 0,
      })),
    },
    {
      id: "p95",
      title: "Live Measured P95",
      total: measuredP95Sum,
      segments: targets.map((t) => ({
        hop: t.hop,
        label: t.label,
        ms: hopMap.get(t.hop)?.p95_ms ?? 0,
      })),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              <Zap className="h-3 w-3" />
              OpenTelemetry Sub-{budgetMs}ms Warm-Path SLA
            </span>
          </div>
          <h1 className="mt-1.5 text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
            Latency Budget &amp; Infrastructure Telemetry
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Real-time percentile breakdown across webhook ingestion, ASR, Gemini
            TTFT, Shopify GraphQL, and streaming TTS hops.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleRefresh()}
          disabled={syncing}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-all hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-slate-500 ${
              syncing ? "animate-spin text-indigo-600" : ""
            }`}
          />
          Refresh Telemetry
        </button>
      </section>

      {/* Sub-800ms Warm-Path Budget Hero Card */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Gauge className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                Sub-{budgetMs}ms Warm-Path Budget Comparison
              </h2>
            </div>
            <p className="text-xs text-slate-500">
              Design allocation ({targetSum} ms / {budgetMs} ms) compared
              directly against live measured P50 and P95 hop sums.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-indigo-700 tabular-nums">
              Design: {targetSum} ms
            </span>
            <span
              className={`rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums ${
                measuredP50Sum <= budgetMs
                  ? "border-emerald-200/80 bg-emerald-50 text-emerald-700"
                  : "border-amber-200/80 bg-amber-50 text-amber-800"
              }`}
            >
              P50: {Math.round(measuredP50Sum)} ms
            </span>
            <span
              className={`rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums ${
                measuredP95Sum <= budgetMs
                  ? "border-emerald-200/80 bg-emerald-50 text-emerald-700"
                  : "border-red-200/80 bg-red-50 text-red-700"
              }`}
            >
              P95: {Math.round(measuredP95Sum)} ms
            </span>
          </div>
        </div>

        {/* 3 Proportional Stacked Horizontal Bars */}
        <div className="mt-6 space-y-4">
          {budgetRows.map((row) => {
            const within = row.total <= budgetMs;
            return (
              <div key={row.id} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    {row.title}
                  </span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      within ? "text-emerald-700" : "text-red-600"
                    }`}
                  >
                    {formatMs(row.total, 0)} / {budgetMs} ms
                  </span>
                </div>
                <div className="relative h-7 w-full overflow-hidden rounded-xl bg-slate-100">
                  <div className="flex h-full">
                    {row.segments.map((seg, idx) => {
                      const widthPct = (seg.ms / barScale) * 100;
                      if (widthPct <= 0) return null;
                      return (
                        <div
                          key={seg.hop}
                          className={`${
                            HOP_COLORS[idx % HOP_COLORS.length]
                          } flex h-full items-center justify-center overflow-hidden border-r border-white/40 px-1 font-mono text-[10px] font-semibold text-white transition-all duration-300 last:border-r-0`}
                          style={{ width: `${widthPct}%` }}
                          title={`${seg.label} (${seg.hop}): ${seg.ms.toFixed(1)} ms`}
                        >
                          {widthPct > 8.5 ? `${Math.round(seg.ms)}ms` : ""}
                        </div>
                      );
                    })}
                  </div>
                  {/* 800ms SLA vertical line */}
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-red-500/80"
                    style={{ left: `${slaMarkerPct}%` }}
                    title={`${budgetMs}ms SLA ceiling`}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Color-Coded Hop Legend */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            {targets.map((t, idx) => (
              <div
                key={t.hop}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-2.5 py-1.5 text-xs"
              >
                <span
                  className={`h-2.5 w-2.5 rounded-sm ${
                    HOP_COLORS[idx % HOP_COLORS.length]
                  }`}
                />
                <span className="font-medium text-slate-800">{t.label}</span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {t.target_ms <= 30 ? `<${t.target_ms}ms` : `~${t.target_ms}ms`}
                </span>
              </div>
            ))}
          </div>

          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-red-600">
            <span className="h-3 w-0.5 rounded-full bg-red-500" />
            {budgetMs} ms SLA Ceiling
          </span>
        </div>
      </section>

      {/* Per-Hop Telemetry Table */}
      <section className="surface-section overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-indigo-600" />
            <h2 className="text-sm font-semibold tracking-tight text-slate-900">
              Per-Hop Telemetry
            </h2>
          </div>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 tabular-nums">
            {hops.length} instrumented spans
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="px-5 py-3">Hop / Span</th>
                <th className="px-4 py-3">P95 Profile</th>
                <th className="px-3 py-3 text-right">Samples</th>
                <th className="px-3 py-3 text-right">Error Rate</th>
                <th className="px-3 py-3 text-right">P50</th>
                <th className="px-3 py-3 text-right">P95</th>
                <th className="px-3 py-3 text-right">Avg</th>
                <th className="px-3 py-3 text-right">Max</th>
                <th className="px-5 py-3 text-right">Target SLA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {hops.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-5 py-10 text-center text-xs text-slate-500"
                  >
                    No span metrics recorded yet. Run scenarios in the WhatsApp
                    Sandbox to populate live OTel percentiles.
                  </td>
                </tr>
              ) : (
                hops.map((h) => {
                  const target =
                    h.target_ms ??
                    targets.find((t) => t.hop === h.hop)?.target_ms ??
                    null;
                  const ceiling = target ?? budgetMs;
                  const within = h.p95_ms <= ceiling;
                  const errRate =
                    h.count > 0 ? (h.errors / h.count) * 100 : 0;
                  const barPct = Math.min(
                    100,
                    Math.max(4, (h.p95_ms / Math.max(ceiling, 1)) * 100)
                  );

                  return (
                    <tr
                      key={h.hop}
                      className="transition-colors hover:bg-slate-50/80"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-mono font-semibold text-slate-900">
                          {h.hop}
                        </div>
                        {target && (
                          <div className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                            target ≤ {target} ms
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-2 w-28 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${
                              h.errors > 0
                                ? "bg-red-500"
                                : within
                                  ? "bg-emerald-500"
                                  : "bg-amber-500"
                            }`}
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-slate-600 tabular-nums">
                        {formatNumberIN(h.count)}
                      </td>
                      <td className="px-3 py-3.5 text-right">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
                            h.errors > 0
                              ? "border-red-200 bg-red-50 text-red-700"
                              : "border-emerald-200/70 bg-emerald-50/70 text-emerald-700"
                          }`}
                        >
                          {errRate.toFixed(1)}%
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-slate-700 tabular-nums">
                        {formatMs(h.p50_ms, 1)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatMs(h.p95_ms, 1)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-slate-500 tabular-nums">
                        {formatMs(h.avg_ms, 1)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-slate-500 tabular-nums">
                        {formatMs(h.max_ms, 1)}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-bold ${
                            h.errors > 0
                              ? "border-red-200 bg-red-50 text-red-700"
                              : within
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              h.errors > 0
                                ? "bg-red-500"
                                : within
                                  ? "bg-emerald-500"
                                  : "bg-amber-500"
                            }`}
                          />
                          {h.errors > 0
                            ? "ERR"
                            : within
                              ? "PASS"
                              : "OVER"}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Infrastructure & Provider Readiness Grid (Wired to /api/admin/integrations) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold tracking-tight text-slate-900">
              Infrastructure &amp; Provider Readiness
            </h2>
            <p className="text-xs text-slate-500">
              Live connector status verified by{" "}
              <code className="font-mono text-[11px] text-slate-600">
                /api/admin/integrations
              </code>{" "}
              {integrations
                ? `· ${integrations.configured_count}/${integrations.total_count} configured`
                : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {demoMode && (
              <span className="rounded-full border border-orange-200/80 bg-orange-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-orange-700">
                Demo Runtime Active
              </span>
            )}
            <button
              type="button"
              onClick={() => navigateToIntegrations()}
              className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
            >
              <span>Configure All</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {!integrations ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <SkeletonCard className="h-32" />
            <SkeletonCard className="h-32" />
            <SkeletonCard className="h-32" />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {providers.map((provider) => {
              const Icon = getProviderIcon(provider.id);
              const summary = summarizeProviderStatus(provider);
              const badgeCls =
                summary.tone === "configured"
                  ? "border-emerald-200/80 bg-emerald-50 text-emerald-700"
                  : summary.tone === "partial"
                    ? "border-amber-200/80 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-slate-100 text-slate-600";
              const dotCls =
                summary.tone === "configured"
                  ? "bg-emerald-500 animate-pulse"
                  : summary.tone === "partial"
                    ? "bg-amber-500"
                    : "bg-slate-400";

              return (
                <div
                  key={provider.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition-all duration-150 hover:border-indigo-200"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                            summary.tone === "configured"
                              ? "bg-emerald-50 text-emerald-600"
                              : summary.tone === "partial"
                                ? "bg-amber-50 text-amber-600"
                                : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <h3 className="truncate text-xs font-semibold text-slate-900">
                            {provider.name}
                          </h3>
                          <p className="truncate text-[11px] text-slate-400">
                            {provider.category}
                            {provider.required_for_live ? " · Required for Live" : ""}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badgeCls}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
                        {summary.badge}
                      </span>
                    </div>

                    <p
                      title={summary.detail}
                      className={`truncate rounded-lg px-2.5 py-1.5 font-mono text-[11px] ${
                        summary.tone === "missing"
                          ? "bg-slate-50 text-slate-500 italic"
                          : "bg-slate-50 text-slate-700"
                      }`}
                    >
                      {summary.detail}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px]">
                    <span className="font-mono text-slate-400 tabular-nums">
                      {summary.configuredFields}/{summary.totalFields} fields ready
                    </span>
                    <button
                      type="button"
                      onClick={() => navigateToIntegrations(provider.id)}
                      className="inline-flex items-center gap-1 font-semibold text-indigo-600 transition hover:text-indigo-700 hover:underline"
                    >
                      Configure →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
