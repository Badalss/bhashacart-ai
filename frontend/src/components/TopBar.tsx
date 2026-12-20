import { HelpCircle, KeyRound, Menu, RefreshCw, Search, ShieldAlert } from "lucide-react";
import { useDataStore, useUIStore } from "../store";
import type { NavTab } from "../types";

interface TopBarProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  onOpenCommandPalette: () => void;
  onOpenMobileMenu: () => void;
  onOpenShortcuts?: () => void;
}

const VIEW_META: Record<NavTab, { title: string; subtitle: string }> = {
  overview: {
    title: "Overview",
    subtitle: "Vernacular Commerce Command Center",
  },
  conversations: {
    title: "Conversations & Orders",
    subtitle: "Live WhatsApp Inbox & Shopify RTO Risk",
  },
  sandbox: {
    title: "WhatsApp Sandbox",
    subtitle: "Vernacular Text, Voice & Guardrail Simulator",
  },
  campaigns: {
    title: "COD Campaigns",
    subtitle: "Opt-In Verification & Diwali Bulk Queue",
  },
  faqs: {
    title: "FAQ Studio",
    subtitle: "Multilingual pgvector Semantic Knowledge Base",
  },
  handoffs: {
    title: "Handoffs & Ledger",
    subtitle: "Human Escalations & Shopify Idempotency",
  },
  telemetry: {
    title: "Latency & Telemetry",
    subtitle: "Sub-800ms Warm Path SLA Monitor",
  },
  integrations: {
    title: "Integrations & Keys",
    subtitle: "Credentials Vault, Webhooks & Go-Live Checklist",
  },
};

export function TopBar({
  activeTab,
  onNavigate,
  onOpenCommandPalette,
  onOpenMobileMenu,
  onOpenShortcuts,
}: TopBarProps) {
  const { overview, metrics, refreshAll } = useDataStore();
  const { syncing, sseStatus, authError } = useUIStore();

  const meta = VIEW_META[activeTab];
  const warmP95 = Math.round(overview?.kpis?.warm_p95_ms ?? 0);
  const budgetMs = Math.round(
    overview?.kpis?.budget_ms ?? metrics?.budget_ms ?? 800
  );
  const totalMetricCount =
    metrics?.total_count ??
    (metrics?.hops ?? []).reduce((sum, hop) => sum + (hop.count ?? 0), 0);
  const hasTelemetry =
    metrics !== null
      ? totalMetricCount > 0
      : overview !== null && warmP95 > 0;
  const withinBudget = warmP95 <= budgetMs;

  const ssePillStyle =
    sseStatus === "connected"
      ? {
          cls: "border-emerald-200/90 bg-emerald-50/75 text-emerald-800",
          dot: "bg-emerald-500",
          label: "Live · SSE",
          title: "Real-time Server-Sent Events stream connected",
        }
      : sseStatus === "reconnecting"
        ? {
            cls: "border-amber-200/90 bg-amber-50/80 text-amber-800",
            dot: "bg-amber-500",
            label: "Syncing",
            title: "Reconnecting to real-time event stream",
          }
        : {
            cls: "border-slate-200 bg-slate-100 text-slate-600",
            dot: "bg-slate-400",
            label: "Offline",
            title: "Live event stream offline",
          };

  return (
    <div className="sticky top-0 z-30 shrink-0">
    <header className="glass-bar flex h-14 items-center justify-between gap-3 border-b border-slate-200/80 px-4 sm:px-6 lg:px-8">
      {/* Left: Mobile Trigger + View Title */}
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 lg:hidden"
          aria-label="Open navigation menu"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate font-display text-[15px] font-semibold tracking-tight text-slate-900">
            {meta.title}
          </h1>
          <span
            className="hidden h-3.5 w-px bg-slate-200 md:inline-block"
            aria-hidden="true"
          />
          <span className="hidden truncate text-xs text-slate-500 md:inline-block">
            {meta.subtitle}
          </span>
        </div>
      </div>

      {/* Right: SSE Pill + SLA Pill + Search + Shortcuts + Sync */}
      <div className="flex shrink-0 items-center gap-2">
        <span
          title={ssePillStyle.title}
          className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold md:inline-flex ${ssePillStyle.cls}`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${ssePillStyle.dot} ${
              sseStatus === "reconnecting" ? "animate-pulse" : ""
            }`}
          />
          {ssePillStyle.label}
        </span>

        <button
          type="button"
          onClick={() => onNavigate("telemetry")}
          title={
            hasTelemetry
              ? "Inspect ap-south-1 warm-path latency telemetry"
              : "No pipeline telemetry samples recorded yet"
          }
          className={`group inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
            !hasTelemetry
              ? "border-slate-200 bg-slate-100/80 text-slate-600 hover:bg-slate-100"
              : withinBudget
                ? "border-emerald-200/90 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-50"
                : "border-amber-200/90 bg-amber-50/80 text-amber-800 hover:bg-amber-50"
          }`}
        >
          {hasTelemetry ? (
            <>
              <span className="relative flex h-2 w-2 shrink-0">
                <span
                  className={`pulse-ring absolute inline-flex h-full w-full rounded-full opacity-70 ${
                    withinBudget ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    withinBudget ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
              </span>
              <span className="font-mono text-[11px] font-semibold tabular-nums">
                P95 {warmP95}ms
              </span>
              <span className="hidden text-[11px] opacity-75 sm:inline">
                · &lt;{budgetMs}ms SLA
              </span>
            </>
          ) : (
            <>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
              <span className="font-mono text-[11px] font-semibold">
                No telemetry yet
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="inline-flex h-8 items-center gap-2 rounded-lg border border-slate-200/90 bg-slate-50/80 px-2.5 text-xs font-medium text-slate-600 shadow-2xs transition hover:border-slate-300 hover:bg-white hover:text-slate-900"
          aria-label="Open command palette"
        >
          <Search className="h-3.5 w-3.5 text-slate-400" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-slate-500">
            ⌘K
          </kbd>
        </button>

        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            className="hidden h-8 w-8 items-center justify-center rounded-lg border border-slate-200/90 bg-white text-slate-500 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 sm:inline-flex"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={() => void refreshAll(false)}
          disabled={syncing}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-75"
          title="Sync console telemetry (R)"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-slate-500 ${syncing ? "animate-spin text-indigo-600" : ""}`}
          />
          <span className="hidden sm:inline">
            {syncing ? "Syncing" : "Sync"}
          </span>
        </button>
      </div>
    </header>
    {authError && (
      <div
        role="alert"
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs sm:px-6 lg:px-8 ${
          authError === "admin_token_missing"
            ? "border-rose-200 bg-rose-50/95 text-rose-900"
            : "border-amber-200 bg-amber-50/95 text-amber-900"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert
            className={`h-4 w-4 shrink-0 ${
              authError === "admin_token_missing"
                ? "text-rose-600"
                : "text-amber-600"
            }`}
          />
          <span className="font-semibold">
            Admin API authentication required
          </span>
          <span className="hidden truncate text-[11.5px] opacity-85 sm:inline">
            {authError === "admin_token_missing"
              ? "— Set ADMIN_API_TOKEN on the server and save the Bearer token in Integrations."
              : "— Enter your Bearer token to unlock live telemetry, orders, and mutations."}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onNavigate("integrations")}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold shadow-2xs transition ${
            authError === "admin_token_missing"
              ? "bg-rose-600 text-white hover:bg-rose-700"
              : "bg-amber-600 text-white hover:bg-amber-700"
          }`}
        >
          <KeyRound className="h-3 w-3" />
          Configure Token →
        </button>
      </div>
    )}
    </div>
  );
}
