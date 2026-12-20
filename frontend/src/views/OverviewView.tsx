import { useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Command,
  Globe2,
  IndianRupee,
  KeyRound,
  Layers,
  MessageSquare,
  Mic,
  MousePointerClick,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { SkeletonCard, SkeletonRow } from "../components/Skeleton";
import { useConsoleStore } from "../store";
import type { NavTab } from "../types";
import {
  formatINR,
  formatMs,
  formatNumberIN,
  formatPercent,
  formatRelativeTime,
  localeDisplay,
} from "../utils/format";

export interface OverviewViewProps {
  onNavigate?: (tab: NavTab) => void;
}

const BANNER_DISMISSED_KEY = "bhashacart_golive_banner_dismissed";
const RTO_SAVING_PER_COD_INR = 350;

const LOCALE_BAR_COLORS: Record<string, string> = {
  "hi-IN": "bg-orange-500",
  "ta-IN": "bg-indigo-600",
  "bn-IN": "bg-emerald-600",
  "en-IN": "bg-slate-400",
};

function ScriptPill({ locale }: { locale: string }) {
  const info = localeDisplay(locale);
  const isEnglish = locale === "en-IN";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-none ${
        isEnglish
          ? "border-indigo-200/80 bg-indigo-50 text-indigo-700"
          : "border-orange-200/80 bg-orange-50 text-orange-700"
      }`}
    >
      <span>{info.script}</span>
    </span>
  );
}

function ChannelPill({ channel }: { channel: string }) {
  const ch = (channel || "text").toLowerCase();
  if (ch.includes("voice") || ch.includes("audio")) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-orange-200/70 bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-700">
        <Mic className="h-3 w-3" />
        Voice
      </span>
    );
  }
  if (ch.includes("button") || ch.includes("interactive")) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200/70 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
        <MousePointerClick className="h-3 w-3" />
        Button
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
      <MessageSquare className="h-3 w-3" />
      Text
    </span>
  );
}

function OutcomeBadge({ outcome }: { outcome: string }) {
  const val = (outcome || "").toLowerCase();
  let cls = "border-slate-200 bg-slate-50 text-slate-600";
  let dotCls = "bg-slate-400";
  if (
    val.includes("ok") ||
    val.includes("success") ||
    val.includes("confirmed") ||
    val.includes("matched") ||
    val.includes("resolved") ||
    val.includes("replied") ||
    val.includes("sent")
  ) {
    cls = "border-emerald-200/80 bg-emerald-50 text-emerald-700";
    dotCls = "bg-emerald-500";
  } else if (
    val.includes("clarify") ||
    val.includes("pending") ||
    val.includes("handoff") ||
    val.includes("uncertain") ||
    val.includes("skip")
  ) {
    cls = "border-amber-200/80 bg-amber-50 text-amber-700";
    dotCls = "bg-amber-500";
  } else if (
    val.includes("error") ||
    val.includes("fail") ||
    val.includes("block") ||
    val.includes("reject") ||
    val.includes("denied")
  ) {
    cls = "border-red-200/80 bg-red-50 text-red-700";
    dotCls = "bg-red-500";
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
      <span className="max-w-[120px] truncate">{outcome}</span>
    </span>
  );
}

function CodRateVisual({
  rate,
  series,
}: {
  rate: number;
  series: number[];
}) {
  const normalizedRate = Math.max(0, Math.min(1, rate > 1 ? rate / 100 : rate));

  if (series.length >= 2) {
    const w = 84;
    const h = 36;
    const padX = 3;
    const padY = 5;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;
    const pts = series.map((val, idx) => {
      const clamped = Math.max(0, Math.min(1, val));
      const x = padX + (idx / (series.length - 1)) * innerW;
      const y = h - padY - clamped * innerH;
      return { x, y };
    });
    const linePath = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${h - 1} L${pts[0].x.toFixed(1)},${h - 1} Z`;
    const lastPt = pts[pts.length - 1];

    return (
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-9 w-20 shrink-0 overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="codSparkGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#059669" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#059669" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#codSparkGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="#059669"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx={lastPt.x} cy={lastPt.y} r="2.5" fill="#059669" />
      </svg>
    );
  }

  // Precision SVG progress ring driven directly by actual COD confirmation rate
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - normalizedRate);

  return (
    <svg
      viewBox="0 0 40 40"
      className="h-10 w-10 shrink-0"
      aria-hidden="true"
    >
      <circle
        cx="20"
        cy="20"
        r={radius}
        fill="none"
        stroke="#E2E8F0"
        strokeWidth="4"
      />
      <circle
        cx="20"
        cy="20"
        r={radius}
        fill="none"
        stroke="#059669"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        transform="rotate(-90 20 20)"
      />
      <text
        x="20"
        y="23"
        textAnchor="middle"
        className="fill-emerald-700 font-mono text-[9px] font-bold tabular-nums"
      >
        {Math.round(normalizedRate * 100)}%
      </text>
    </svg>
  );
}

function RtoBarsVisual({
  values,
}: {
  values: Array<{ label: string; amount: number }>;
}) {
  if (values.length === 0) {
    return (
      <svg viewBox="0 0 72 36" className="h-9 w-[72px] shrink-0" aria-hidden="true">
        <line
          x1="4"
          y1="32"
          x2="68"
          y2="32"
          stroke="#CBD5E1"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="3 3"
        />
      </svg>
    );
  }

  const maxVal = Math.max(1, ...values.map((v) => v.amount));
  const barCount = values.length;
  const slot = 72 / Math.max(barCount, 1);
  const barWidth = Math.min(12, Math.max(6, slot - 4));

  return (
    <svg viewBox="0 0 72 36" className="h-9 w-[72px] shrink-0" aria-hidden="true">
      {values.map((item, idx) => {
        const ratio = item.amount / maxVal;
        const barHeight = Math.max(4, Math.round(ratio * 31));
        const x = idx * slot + (slot - barWidth) / 2;
        const isLatest = idx === barCount - 1;
        return (
          <rect
            key={`${item.label}-${idx}`}
            x={x}
            y={36 - barHeight}
            width={barWidth}
            height={barHeight}
            rx="2.5"
            fill={isLatest ? "#4F46E5" : idx >= barCount - 2 ? "#818CF8" : "#C7D2FE"}
          >
            <title>
              {item.label}: {formatINR(item.amount)}
            </title>
          </rect>
        );
      })}
    </svg>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading cockpit overview">
      <SkeletonCard className="h-32" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SkeletonCard className="h-40" />
        <SkeletonCard className="h-40" />
        <SkeletonCard className="h-40" />
        <SkeletonCard className="h-40" />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SkeletonCard className="h-44" />
        <SkeletonCard className="h-44" />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <SkeletonCard className="h-72 lg:col-span-5" />
        <div className="surface-card overflow-hidden rounded-2xl lg:col-span-7">
          <div className="border-b border-slate-100 px-5 py-4">
            <div className="h-3.5 w-44 animate-pulse rounded-full bg-slate-200/80" />
          </div>
          <SkeletonRow columns={5} />
          <SkeletonRow columns={5} />
          <SkeletonRow columns={5} />
          <SkeletonRow columns={5} />
          <SkeletonRow columns={5} />
        </div>
      </div>
    </div>
  );
}

export function OverviewView({ onNavigate }: OverviewViewProps) {
  const {
    overview,
    metrics,
    campaigns,
    integrations,
    activeStore,
    syncing,
    error,
    refreshAll,
  } = useConsoleStore();

  const [bannerCollapsed, setBannerCollapsed] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(BANNER_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });

  const navigate = (tab: NavTab) => {
    onNavigate?.(tab);
  };

  const dismissBanner = () => {
    setBannerDismissed(true);
    try {
      window.sessionStorage.setItem(BANNER_DISMISSED_KEY, "1");
    } catch {
      // ignore storage errors
    }
  };

  // Data-driven visual series computed strictly from actual campaigns & overview data
  const codRateSeries = useMemo(() => {
    if (!campaigns || campaigns.length === 0) return [];
    const chronological = [...campaigns].reverse().slice(-6);
    return chronological.map((c) => {
      const denom = c.sent > 0 ? c.sent : c.total;
      return denom > 0 ? c.confirmed / denom : 0;
    });
  }, [campaigns]);

  const rtoBarSeries = useMemo(() => {
    if (campaigns && campaigns.length > 0) {
      return [...campaigns]
        .reverse()
        .slice(-6)
        .map((c) => ({
          label: c.campaign_id,
          amount: c.confirmed * RTO_SAVING_PER_COD_INR,
        }));
    }
    if (!overview) return [];
    const confirmed = overview.kpis.cod_confirmed_count;
    const pending = Math.max(0, overview.kpis.cod_sent_count - confirmed);
    if (confirmed === 0 && pending === 0) return [];
    return [
      { label: "Pending COD", amount: pending * RTO_SAVING_PER_COD_INR },
      { label: "Confirmed COD", amount: confirmed * RTO_SAVING_PER_COD_INR },
    ];
  }, [campaigns, overview]);

  const measuredHopSummary = useMemo(() => {
    const hops = metrics?.hops ?? [];
    if (hops.length === 0) return null;
    const totalSamples = hops.reduce((sum, h) => sum + (h.count || 0), 0);
    return { hopCount: hops.length, totalSamples };
  }, [metrics]);

  if (!overview) {
    if (error) {
      return (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="mx-auto flex max-w-md flex-col items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600">
              <AlertCircle className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-slate-900">
              Unable to reach Operations API
            </p>
            <p className="text-xs text-slate-500">{error}</p>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition-all hover:bg-indigo-700 active:scale-[0.98]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Connection
            </button>
          </div>
        </div>
      );
    }
    return <OverviewSkeleton />;
  }

  const { kpis, queues, language_breakdown, recent_events } = overview;
  const storeName =
    activeStore?.name ?? overview.store?.name ?? "Kaveri Looms & Botanics";
  const storeDomain =
    activeStore?.domain ??
    overview.store?.domain ??
    "kaveri-looms.myshopify.com";
  const storeWhatsApp =
    activeStore?.whatsapp_number ??
    overview.store?.whatsapp_number ??
    "+91 80456 19200";

  const budgetMs = metrics?.budget_ms || kpis.budget_ms || 800;
  const latencyPct = Math.min(
    100,
    Math.round((kpis.warm_p95_ms / Math.max(budgetMs, 1)) * 100)
  );
  const withinBudget = kpis.warm_p95_ms <= budgetMs;
  const attentionTotal = kpis.open_handoffs + kpis.pending_reconciliations;

  const chatQueue = queues.high_priority_chat;
  const bulkQueue = queues.bulk_cod_verification;

  const latencySegments = 10;
  const filledSegments =
    kpis.warm_p95_ms <= 0
      ? 0
      : Math.max(
          1,
          Math.min(
            latencySegments,
            Math.round((latencyPct / 100) * latencySegments)
          )
        );

  const cardBase =
    "group relative flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition-all duration-150 hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-[0_4px_12px_rgba(15,23,42,0.06),0_14px_28px_-12px_rgba(79,70,229,0.14)] active:scale-[0.99]";

  const isLiveMode = integrations?.mode === "live";
  const configuredCount = integrations?.configured_count ?? 0;
  const totalCount = integrations?.total_count ?? 0;
  const completionPct =
    integrations?.completion_pct ??
    (totalCount > 0 ? Math.round((configuredCount / totalCount) * 100) : 0);

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="rounded-lg border border-red-200 bg-white px-2.5 py-1 font-semibold text-red-700 transition hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}

      {/* Collapsible & Dismissible Go-Live Setup Progress Banner */}
      {integrations && !bannerDismissed && (
        <section
          aria-label="Go-Live Setup Progress"
          className="overflow-hidden rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/70 via-white to-orange-50/40 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(79,70,229,0.12)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
                <KeyRound className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xs font-semibold tracking-tight text-slate-900 sm:text-sm">
                    Go-Live Setup Progress
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                      isLiveMode
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-orange-200 bg-orange-50 text-orange-700"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isLiveMode ? "bg-emerald-500" : "bg-orange-500"
                      }`}
                    />
                    {isLiveMode ? "Live Mode" : "Demo Mode"}
                  </span>
                  <span className="rounded-full border border-indigo-200/80 bg-white px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-700 tabular-nums">
                    {configuredCount} / {totalCount} connectors ready
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => navigate("integrations")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 active:scale-[0.98]"
              >
                <span>Configure API Keys →</span>
              </button>
              <button
                type="button"
                onClick={() => setBannerCollapsed((prev) => !prev)}
                aria-expanded={!bannerCollapsed}
                aria-label={
                  bannerCollapsed
                    ? "Expand Go-Live progress details"
                    : "Collapse Go-Live progress details"
                }
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-white/90 text-slate-500 transition hover:bg-slate-50 hover:text-slate-900"
              >
                {bannerCollapsed ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronUp className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={dismissBanner}
                aria-label="Dismiss Go-Live setup banner"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-white/90 text-slate-400 transition hover:bg-slate-50 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {!bannerCollapsed && (
            <div className="border-t border-indigo-100/80 bg-white/60 px-5 py-3.5 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-600">
                  {integrations.go_live_ready
                    ? "All core production connectors (Shopify, WhatsApp, Gemini, Voice, Data) are verified and ready."
                    : "Connect Shopify Admin GraphQL, WhatsApp Cloud API, Gemini AI, and Indic Voice keys to switch from Demo to Live production."}
                </span>
                <span className="font-mono text-[11px] font-bold text-indigo-700 tabular-nums">
                  {completionPct}% complete
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200/75">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    integrations.go_live_ready
                      ? "bg-emerald-500"
                      : "bg-gradient-to-r from-indigo-600 to-orange-500"
                  }`}
                  style={{ width: `${Math.max(completionPct > 0 ? 4 : 0, completionPct)}%` }}
                />
              </div>
            </div>
          )}
        </section>
      )}

      {/* Compact Hero Header */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                Live Vernacular Cockpit
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-orange-200/70 bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-700">
                हिन्दी · தமிழ் · বাংলা · EN
              </span>
            </div>

            <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
              {storeName}
            </h1>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-600">
                <Globe2 className="h-3.5 w-3.5 text-slate-400" />
                {storeDomain}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50/70 px-2.5 py-1 font-mono text-[11px] text-emerald-800">
                <Phone className="h-3 w-3 text-emerald-600" />
                WhatsApp Business · {storeWhatsApp}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1 font-mono text-[11px] tabular-nums text-slate-600">
                <Sparkles className="h-3 w-3 text-indigo-500" />
                {formatNumberIN(kpis.faq_count)} FAQs indexed
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="hidden items-center gap-1.5 rounded-xl border border-slate-200/90 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-500 sm:inline-flex">
              <Command className="h-3.5 w-3.5 text-slate-400" />
              <kbd className="font-mono text-[11px] font-semibold text-slate-700">
                ⌘K
              </kbd>
              <span>Quick Actions</span>
            </div>

            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2.5 text-xs font-medium text-slate-700 transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60"
              title="Sync live telemetry"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-slate-500 ${
                  syncing ? "animate-spin text-indigo-600" : ""
                }`}
              />
              <span className="hidden sm:inline">Sync</span>
            </button>

            <button
              type="button"
              onClick={() => navigate("sandbox")}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-600/20 transition-all hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/20 active:scale-[0.98]"
            >
              <span>Launch WhatsApp Sandbox</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* 4 Precision KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {/* KPI 1: COD Confirmation Rate */}
        <button
          type="button"
          onClick={() => navigate("campaigns")}
          className={cardBase}
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">
                COD Confirmation Rate
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <CheckCircle2 className="h-4 w-4" />
              </span>
            </div>

            <div className="mt-3 flex items-end justify-between gap-3">
              <div className="space-y-1.5">
                <div className="font-mono text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatPercent(kpis.cod_confirmation_rate, 1)}
                </div>
                <span className="inline-flex items-center rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-700 tabular-nums">
                  {formatNumberIN(kpis.cod_confirmed_count)}/
                  {formatNumberIN(kpis.cod_sent_count)} verified
                </span>
              </div>

              <CodRateVisual
                rate={kpis.cod_confirmation_rate}
                series={codRateSeries}
              />
            </div>
          </div>

          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[11px]">
            <span className="truncate text-slate-500">
              WhatsApp interactive consent
            </span>
            <span className="shrink-0 font-semibold text-indigo-600 transition-transform group-hover:translate-x-0.5">
              Campaigns →
            </span>
          </div>
        </button>

        {/* KPI 2: Est. RTO Saved */}
        <button
          type="button"
          onClick={() => navigate("campaigns")}
          className={cardBase}
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">
                Est. RTO Saved
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
                <IndianRupee className="h-4 w-4" />
              </span>
            </div>

            <div className="mt-3 flex items-end justify-between gap-3">
              <div className="space-y-1.5">
                <div className="font-mono text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatINR(kpis.estimated_rto_saved_inr)}
                </div>
                <span className="inline-flex items-center rounded-full border border-orange-200/80 bg-orange-50 px-2 py-0.5 font-mono text-[11px] font-medium text-orange-700 tabular-nums">
                  ₹350 / RTO prevented
                </span>
              </div>

              <RtoBarsVisual values={rtoBarSeries} />
            </div>
          </div>

          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[11px]">
            <span className="truncate text-slate-500">Avoided RTO freight</span>
            <span className="shrink-0 font-semibold text-indigo-600 transition-transform group-hover:translate-x-0.5">
              View ROI →
            </span>
          </div>
        </button>

        {/* KPI 3: Warm-Path P95 Latency */}
        <button
          type="button"
          onClick={() => navigate("telemetry")}
          className={cardBase}
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">
                Warm-Path P95 Latency
              </span>
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                  withinBudget
                    ? "bg-emerald-50 text-emerald-600"
                    : "bg-amber-50 text-amber-600"
                }`}
              >
                <Zap className="h-4 w-4" />
              </span>
            </div>

            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-mono text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
                {formatMs(kpis.warm_p95_ms, 0)}
              </span>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                / {budgetMs} ms
              </span>
            </div>

            <div
              className="mt-3 flex items-center gap-1"
              aria-hidden="true"
              title={
                measuredHopSummary
                  ? `${measuredHopSummary.hopCount} spans · ${formatNumberIN(measuredHopSummary.totalSamples)} samples`
                  : undefined
              }
            >
              {Array.from({ length: latencySegments }).map((_, idx) => {
                const active = idx < filledSegments;
                return (
                  <span
                    key={idx}
                    className={`h-1.5 flex-1 rounded-full transition-colors ${
                      active
                        ? withinBudget
                          ? "bg-emerald-500"
                          : "bg-amber-500"
                        : "bg-slate-100"
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 truncate text-slate-500">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  withinBudget ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              {withinBudget
                ? `Within sub-${budgetMs}ms SLA`
                : "Above SLA target"}
            </span>
            <span className="shrink-0 font-semibold text-indigo-600 transition-transform group-hover:translate-x-0.5">
              OTel Hops →
            </span>
          </div>
        </button>

        {/* KPI 4: Operator Queue */}
        <button
          type="button"
          onClick={() => navigate("handoffs")}
          className={cardBase}
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">
                Operator Queue
              </span>
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                  attentionTotal === 0
                    ? "bg-emerald-50 text-emerald-600"
                    : "bg-amber-50 text-amber-600"
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
              </span>
            </div>

            <div className="mt-3 flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
                {formatNumberIN(attentionTotal)}
              </span>
              {attentionTotal === 0 ? (
                <span className="inline-flex items-center rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  All clear ✓
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full border border-amber-200/80 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-700 tabular-nums">
                  {kpis.open_handoffs} handoffs · {kpis.pending_reconciliations}{" "}
                  ledger
                </span>
              )}
            </div>

            <p className="mt-2 text-xs text-slate-500">
              {attentionTotal === 0
                ? "Zero escalations or uncertain Shopify actions"
                : "Needs operator review or action reconciliation"}
            </p>
          </div>

          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[11px]">
            <span className="truncate text-slate-500">
              Handoffs &amp; action ledger
            </span>
            <span className="shrink-0 font-semibold text-indigo-600 transition-transform group-hover:translate-x-0.5">
              Review →
            </span>
          </div>
        </button>
      </section>

      {/* Diwali Queue Isolation Visualizer */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <Layers className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                Diwali Queue Isolation Architecture
              </h2>
            </div>
            <p className="text-xs text-slate-500">
              Valkey lane isolation ensures festive bulk COD blasts never
              introduce head-of-line delay to live WhatsApp shoppers.
            </p>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-700">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            Dual-Lane Active · 0ms Cross-Contention
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Lane 1: high_priority_chat */}
          <div className="rounded-xl border border-emerald-200/80 bg-gradient-to-br from-emerald-50/50 via-white to-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-600" />
                </span>
                <code className="font-mono text-xs font-semibold text-slate-900">
                  high_priority_chat
                </code>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-700">
                  &lt; 25ms poll
                </span>
                <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10.5px] font-medium text-slate-600">
                  {chatQueue.status || "healthy"}
                </span>
              </div>
            </div>

            <p className="mt-2 text-xs text-slate-500">
              Dedicated fast lane for live customer messages, Sarvam voice
              notes, and interactive COD button clicks.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Queue Depth
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                  {formatNumberIN(chatQueue.depth)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Live Workers
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-emerald-700 tabular-nums">
                  {formatNumberIN(chatQueue.workers)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Oldest Age
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                  {formatMs(chatQueue.oldest_age_ms, 0)}
                </div>
              </div>
            </div>
          </div>

          {/* Lane 2: bulk_cod_verification */}
          <div className="rounded-xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/40 via-white to-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-indigo-600" />
                <code className="font-mono text-xs font-semibold text-slate-900">
                  bulk_cod_verification
                </code>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-700">
                  Rate-guarded
                </span>
                <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10.5px] font-medium text-slate-600">
                  {bulkQueue.status || "isolated"}
                </span>
              </div>
            </div>

            <p className="mt-2 text-xs text-slate-500">
              Throttled background lane for merchant Diwali &amp; flash-sale
              outbound COD blasts within Meta messaging tier caps.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Queue Depth
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                  {formatNumberIN(bulkQueue.depth)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Isolated Workers
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-indigo-700 tabular-nums">
                  {formatNumberIN(bulkQueue.workers)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
                <div className="text-[10.5px] font-medium text-slate-400">
                  Oldest Age
                </div>
                <div className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                  {formatMs(bulkQueue.oldest_age_ms, 0)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2-Column Bottom Grid: Vernacular Language Mix + Live Conversation Stream */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Vernacular Language Mix */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] lg:col-span-5 sm:p-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                  Vernacular Language Mix
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Detected customer scripts &amp; code-mixed turns
                </p>
              </div>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 tabular-nums">
                {language_breakdown.length} locales
              </span>
            </div>

            {language_breakdown.length === 0 ? (
              <div className="mt-5 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center">
                <Globe2 className="h-5 w-5 text-slate-400" />
                <p className="mt-2 text-xs font-semibold text-slate-700">
                  No vernacular turns logged yet
                </p>
                <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-slate-500">
                  Send a Hinglish, Tamil, or Bengali message in the Sandbox to
                  populate live script proportions.
                </p>
              </div>
            ) : (
              <>
                {/* Stacked Horizontal Proportion Bar */}
                <div className="mt-5">
                  <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100 p-0.5">
                    {language_breakdown.map((item) => {
                      const pct =
                        item.share <= 1
                          ? Math.round(item.share * 100)
                          : Math.round(item.share);
                      if (pct <= 0) return null;
                      const barColor =
                        LOCALE_BAR_COLORS[item.locale] ?? "bg-indigo-400";
                      return (
                        <div
                          key={item.locale}
                          className={`${barColor} h-full transition-all duration-300 first:rounded-l-full last:rounded-r-full`}
                          style={{ width: `${pct}%` }}
                          title={`${item.label}: ${pct}% (${item.count})`}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Native Script Breakdown Cards */}
                <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {language_breakdown.map((item) => {
                    const info = localeDisplay(item.locale);
                    const pct = item.share <= 1 ? item.share * 100 : item.share;
                    const dotColor =
                      LOCALE_BAR_COLORS[item.locale] ?? "bg-indigo-400";
                    return (
                      <div
                        key={item.locale}
                        className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 transition-colors hover:border-slate-300 hover:bg-white"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <ScriptPill locale={item.locale} />
                          <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 truncate text-xs font-medium text-slate-700">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`}
                            />
                            <span className="truncate">
                              {item.label || info.label}
                            </span>
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                            {formatNumberIN(item.count)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          <div className="mt-5 flex items-center justify-between gap-2 border-t border-slate-100 pt-3.5 text-xs">
            <span className="text-slate-500">
              Sarvam ASR + Gemini multilingual routing
            </span>
            <button
              type="button"
              onClick={() => navigate("faqs")}
              className="shrink-0 font-semibold text-indigo-600 transition hover:text-indigo-700"
            >
              FAQ Studio →
            </button>
          </div>
        </div>

        {/* Right: Live Conversation Stream */}
        <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4 sm:px-6">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-indigo-600" />
              <div>
                <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                  Live Conversation Stream
                </h2>
                <p className="text-[11px] text-slate-500">
                  Recent WhatsApp turns across voice, text &amp; interactive
                  flows · Click any row to open inbox
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigate("conversations")}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-1 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
              >
                View All Conversations →
              </button>
              <button
                type="button"
                onClick={() => navigate("sandbox")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
              >
                Simulate Turn
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="px-5 py-2.5">Channel</th>
                  <th className="px-3 py-2.5">Locale</th>
                  <th className="px-3 py-2.5">Intent</th>
                  <th className="px-3 py-2.5">Outcome</th>
                  <th className="px-3 py-2.5 text-right">Latency</th>
                  <th className="px-5 py-2.5 text-right">When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recent_events.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-5 py-10 text-center text-xs text-slate-500"
                    >
                      No turns recorded yet. Launch the WhatsApp Sandbox to test
                      a vernacular query.
                    </td>
                  </tr>
                ) : (
                  recent_events.slice(0, 8).map((ev) => (
                    <tr
                      key={ev.event_id}
                      role="button"
                      tabIndex={0}
                      onClick={() => navigate("conversations")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          navigate("conversations");
                        }
                      }}
                      title="Open in Conversations Inbox"
                      className="cursor-pointer transition-colors hover:bg-indigo-50/40 focus-visible:bg-indigo-50/50 focus-visible:outline-none"
                    >
                      <td className="px-5 py-3">
                        <ChannelPill channel={ev.channel} />
                      </td>
                      <td className="px-3 py-3">
                        <ScriptPill locale={ev.locale} />
                      </td>
                      <td className="px-3 py-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700">
                          {ev.intent_kind || "unknown"}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <OutcomeBadge outcome={ev.outcome} />
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-[11.5px] font-medium tabular-nums">
                        <span
                          className={
                            ev.latency_ms <= budgetMs
                              ? "text-emerald-700"
                              : "text-amber-700"
                          }
                        >
                          {formatMs(ev.latency_ms, 0)}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {formatRelativeTime(ev.created_at)}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
