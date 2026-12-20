import { useEffect } from "react";
import {
  BookOpenCheck,
  Building2,
  ChevronDown,
  Gauge,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Megaphone,
  MessageSquareText,
  Radio,
  ShieldAlert,
  X,
} from "lucide-react";
import { prefetchView } from "../App";
import { useDataStore, useUIStore } from "../store";
import type { NavTab, StoreInfo } from "../types";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavItem {
  id: NavTab;
  label: string;
  shortcut: string;
  icon: typeof LayoutDashboard;
}

const NAV_SECTIONS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "OPERATIONS",
    items: [
      { id: "overview", label: "Overview", shortcut: "1", icon: LayoutDashboard },
      {
        id: "conversations",
        label: "Conversations & Orders",
        shortcut: "2",
        icon: Inbox,
      },
      {
        id: "sandbox",
        label: "WhatsApp Sandbox",
        shortcut: "3",
        icon: MessageSquareText,
      },
    ],
  },
  {
    title: "AUTOMATION",
    items: [
      { id: "campaigns", label: "COD Campaigns", shortcut: "4", icon: Megaphone },
      { id: "faqs", label: "FAQ Studio", shortcut: "5", icon: BookOpenCheck },
      {
        id: "handoffs",
        label: "Handoffs & Ledger",
        shortcut: "6",
        icon: ShieldAlert,
      },
    ],
  },
  {
    title: "PLATFORM",
    items: [
      {
        id: "telemetry",
        label: "Latency & Telemetry",
        shortcut: "7",
        icon: Gauge,
      },
      {
        id: "integrations",
        label: "Integrations & Keys",
        shortcut: "8",
        icon: KeyRound,
      },
    ],
  },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const {
    demoMode,
    overview,
    storesData,
    activeStore,
    selectedStoreId,
    setSelectedStoreId,
    conversations,
    integrations,
  } = useDataStore();
  const { sseStatus } = useUIStore();

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseMobile();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const stores: StoreInfo[] =
    storesData?.stores ?? (overview?.store ? [overview.store] : []);
  const activeId =
    selectedStoreId || activeStore?.store_id || activeStore?.id || "kaveri-looms";
  const activeStoreName = activeStore?.name ?? "Kaveri Looms & Botanics";

  const inboxAttentionCount = conversations.reduce(
    (sum, thread) =>
      sum +
      (thread.status === "needs_human"
        ? Math.max(1, thread.unread_count || 0)
        : thread.unread_count || 0),
    0
  );

  const openHandoffsCount =
    (overview?.kpis?.open_handoffs ?? 0) +
    (overview?.kpis?.pending_reconciliations ?? 0);

  const goLiveReady = Boolean(integrations?.go_live_ready);
  const completionPct =
    typeof integrations?.completion_pct === "number"
      ? Math.round(integrations.completion_pct)
      : null;

  const railContent = (
    <div className="obsidian-rail flex h-full w-64 flex-col border-r border-white/[0.08] text-slate-200 select-none">
      {/* Brand Mark */}
      <div className="flex h-14 items-center justify-between border-b border-white/[0.08] px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-[0_0_20px_-4px_rgba(99,102,241,0.75)] ring-1 ring-white/20">
            <span className="text-[15px] font-bold leading-none">भ</span>
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="font-display text-[14px] font-bold tracking-tight text-white">
                BhashaCart
              </span>
              <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-indigo-300 ring-1 ring-indigo-400/30">
                AI
              </span>
            </div>
            <p className="text-[10px] font-medium text-slate-400">
              Vernacular Commerce OS
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Store Selector & Environment Pill */}
      <div className="border-b border-white/[0.07] px-3.5 py-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Merchant Store
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${
              demoMode
                ? "bg-orange-500/15 text-orange-300 ring-1 ring-orange-400/30"
                : "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                demoMode ? "bg-orange-400" : "bg-emerald-400"
              }`}
            />
            {demoMode ? "Demo" : "Live"}
          </span>
        </div>

        <div className="relative">
          <Building2 className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          {stores.length > 1 ? (
            <>
              <select
                value={activeId}
                onChange={(e) => setSelectedStoreId(e.target.value)}
                aria-label="Select merchant store"
                className="w-full appearance-none rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pr-7 pl-8 text-xs font-medium text-white transition hover:border-white/20 focus:border-indigo-400 focus:outline-none"
              >
                {stores.map((s) => {
                  const id = s.store_id ?? s.id ?? s.name ?? "store";
                  return (
                    <option key={id} value={id} className="bg-slate-900 text-white">
                      {s.name ?? id}
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            </>
          ) : (
            <div className="truncate rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pr-3 pl-8 text-xs font-medium text-slate-100">
              {activeStoreName}
            </div>
          )}
        </div>
      </div>

      {/* Sectioned Navigation Links */}
      <nav
        className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3"
        aria-label="Main"
      >
        {NAV_SECTIONS.map((section) => (
          <div key={section.title}>
            <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
              {section.title}
            </p>
            <div className="space-y-0.5">
              {section.items.map((item) => {
                const isActive = activeTab === item.id;
                const Icon = item.icon;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => prefetchView(item.id)}
                    onFocus={() => prefetchView(item.id)}
                    onClick={() => {
                      onSelectTab(item.id);
                      onCloseMobile();
                    }}
                    className={`group relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition ${
                      isActive
                        ? "bg-indigo-500/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_0_20px_-6px_rgba(79,70,229,0.6)] ring-1 ring-indigo-400/40"
                        : "text-slate-400 hover:bg-white/[0.05] hover:text-slate-100"
                    }`}
                  >
                    {isActive && (
                      <span
                        className="absolute top-1/2 left-0 h-5 w-1 -translate-y-1/2 rounded-r-full bg-indigo-400"
                        aria-hidden="true"
                      />
                    )}
                    <Icon
                      className={`h-4 w-4 shrink-0 transition ${
                        isActive
                          ? "text-indigo-300"
                          : "text-slate-500 group-hover:text-slate-300"
                      }`}
                    />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>

                    {item.id === "conversations" && inboxAttentionCount > 0 && (
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-indigo-500/90 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white tabular-nums">
                        {inboxAttentionCount}
                      </span>
                    )}

                    {item.id === "handoffs" && openHandoffsCount > 0 && (
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500/90 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-slate-950 tabular-nums">
                        {openHandoffsCount}
                      </span>
                    )}

                    {item.id === "integrations" && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tabular-nums ${
                          goLiveReady
                            ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30"
                            : "bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/30"
                        }`}
                        title={
                          goLiveReady
                            ? "Core integrations ready for live traffic"
                            : "Configure API credentials to go live"
                        }
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            goLiveReady ? "bg-emerald-400" : "bg-amber-400"
                          }`}
                        />
                        {!goLiveReady && completionPct !== null
                          ? `${completionPct}%`
                          : null}
                      </span>
                    )}

                    <kbd
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                        isActive
                          ? "bg-indigo-400/20 text-indigo-200 ring-1 ring-indigo-300/30"
                          : "bg-white/[0.04] text-slate-500 ring-1 ring-white/[0.07] group-hover:text-slate-300"
                      }`}
                    >
                      {item.shortcut}
                    </kbd>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer Region Badge */}
      <div className="border-t border-white/[0.08] p-3">
        <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              <span
                className={`pulse-ring absolute inline-flex h-full w-full rounded-full opacity-75 ${
                  sseStatus === "connected"
                    ? "bg-emerald-400"
                    : sseStatus === "reconnecting"
                      ? "bg-amber-400"
                      : "bg-slate-400"
                }`}
              />
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  sseStatus === "connected"
                    ? "bg-emerald-400"
                    : sseStatus === "reconnecting"
                      ? "bg-amber-400"
                      : "bg-slate-400"
                }`}
              />
            </span>
            <div className="leading-tight">
              <p className="text-[11px] font-semibold text-slate-200">
                Mumbai Edge
              </p>
              <p className="font-mono text-[10px] text-slate-400">
                ap-south-1 · {sseStatus === "connected" ? "SSE" : sseStatus}
              </p>
            </div>
          </div>
          <Radio className="h-3.5 w-3.5 text-indigo-400/80" />
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sticky Rail */}
      <aside className="sticky top-0 hidden h-screen shrink-0 lg:flex">
        {railContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation drawer"
        >
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 flex h-full">{railContent}</div>
        </div>
      )}
    </>
  );
}
