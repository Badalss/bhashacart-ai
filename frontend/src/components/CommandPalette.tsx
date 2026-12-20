import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpenCheck,
  CornerDownLeft,
  Download,
  Gauge,
  Inbox,
  Keyboard,
  KeyRound,
  LayoutDashboard,
  Megaphone,
  MessageSquareText,
  Package,
  Plug,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { useDataStore } from "../store";
import type { NavTab } from "../types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenShortcuts?: () => void;
}

interface PaletteItem {
  id: string;
  section: string;
  title: string;
  subtitle: string;
  keywords: string;
  shortcut?: string;
  badge?: string;
  icon: typeof Search;
  onSelect: () => void;
}

function fuzzyMatch(query: string, target: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = target.toLowerCase();
  if (hay.includes(q)) return true;
  let qi = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

const SANDBOX_SCENARIOS: Array<{
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  keywords: string;
}> = [
  {
    id: "hinglish_track",
    title: "Hinglish Order Tracking",
    subtitle: "Mera order #1042 kahan hai? — Shopify lookup",
    badge: "hi-IN",
    keywords: "hinglish hindi track order 1042 shipping status",
  },
  {
    id: "tamil_cod",
    title: "Tamil COD Confirmation",
    subtitle: "Tanglish COD order confirmation & interactive reply",
    badge: "ta-IN",
    keywords: "tamil tanglish cod confirm order rto",
  },
  {
    id: "bengali_return",
    title: "Bengali Return Request",
    subtitle: "Vernacular return & exchange initiation flow",
    badge: "bn-IN",
    keywords: "bengali bangla return exchange refund",
  },
  {
    id: "hindi_voice",
    title: "Hindi Voice Note",
    subtitle: "ASR transcript + TTS audio reply within 800ms",
    badge: "Voice",
    keywords: "hindi voice note audio asr tts",
  },
  {
    id: "low_conf_voice",
    title: "Low-Confidence Voice Guardrail",
    subtitle: "ASR confidence <0.65 triggers safe clarification",
    badge: "Guardrail",
    keywords: "low confidence voice asr clarify guardrail",
  },
  {
    id: "policy_faq",
    title: "Policy FAQ Semantic Cache",
    subtitle: "pgvector multilingual policy retrieval & margin check",
    badge: "pgvector",
    keywords: "policy faq semantic cache pgvector return shipping",
  },
  {
    id: "ownership_block",
    title: "Ownership Guardrail Block",
    subtitle: "Blocks cross-phone unauthorized order inspection",
    badge: "Security",
    keywords: "ownership block security phone guardrail unauthorized",
  },
];

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onOpenShortcuts,
}: CommandPaletteProps) {
  if (!open) return null;
  return (
    <CommandPaletteInner
      onClose={onClose}
      onNavigate={onNavigate}
      onOpenShortcuts={onOpenShortcuts}
    />
  );
}

function CommandPaletteInner({
  onClose,
  onNavigate,
  onOpenShortcuts,
}: Omit<CommandPaletteProps, "open">) {
  const {
    orders,
    conversations,
    handoffs,
    faqs,
    integrations,
    triggerSandboxScenario,
    resetSandbox,
    refreshAll,
    setDeepLink,
    downloadExport,
  } = useDataStore();

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  const allItems = useMemo<PaletteItem[]>(() => {
    const navItems: PaletteItem[] = [
      {
        id: "nav-overview",
        section: "Navigation",
        title: "Overview",
        subtitle: "Command Center KPIs, queues & language mix",
        keywords: "overview dashboard kpi home command",
        shortcut: "1",
        icon: LayoutDashboard,
        onSelect: () => {
          onNavigate("overview");
          onClose();
        },
      },
      {
        id: "nav-conversations",
        section: "Navigation",
        title: "Conversations & Orders",
        subtitle: "Live WhatsApp inbox, agent reply & RTO risk desk",
        keywords: "conversations orders inbox whatsapp chat rto risk cod",
        shortcut: "2",
        icon: Inbox,
        onSelect: () => {
          onNavigate("conversations");
          onClose();
        },
      },
      {
        id: "nav-sandbox",
        section: "Navigation",
        title: "WhatsApp Sandbox",
        subtitle: "Live vernacular text, voice & trace simulator",
        keywords: "sandbox whatsapp chat simulator voice playground",
        shortcut: "3",
        icon: MessageSquareText,
        onSelect: () => {
          onNavigate("sandbox");
          onClose();
        },
      },
      {
        id: "nav-campaigns",
        section: "Navigation",
        title: "COD Campaigns",
        subtitle: "Diwali bulk queue & opt-in guard",
        keywords: "campaigns cod bulk diwali rto batch",
        shortcut: "4",
        icon: Megaphone,
        onSelect: () => {
          onNavigate("campaigns");
          onClose();
        },
      },
      {
        id: "nav-faqs",
        section: "Navigation",
        title: "FAQ Studio",
        subtitle: "Multilingual pgvector knowledge base & match tester",
        keywords: "faqs studio knowledge base embeddings pgvector",
        shortcut: "5",
        icon: BookOpenCheck,
        onSelect: () => {
          onNavigate("faqs");
          onClose();
        },
      },
      {
        id: "nav-handoffs",
        section: "Navigation",
        title: "Handoffs & Ledger",
        subtitle: "Human escalations & Shopify action reconciliation",
        keywords: "handoffs escalations ledger shopify reconcile actions",
        shortcut: "6",
        icon: ShieldAlert,
        onSelect: () => {
          onNavigate("handoffs");
          onClose();
        },
      },
      {
        id: "nav-telemetry",
        section: "Navigation",
        title: "Latency & Telemetry",
        subtitle: "Sub-800ms ap-south-1 hop breakdown & readiness",
        keywords: "latency telemetry otel p95 sla metrics readiness",
        shortcut: "7",
        icon: Gauge,
        onSelect: () => {
          onNavigate("telemetry");
          onClose();
        },
      },
      {
        id: "nav-integrations",
        section: "Navigation",
        title: "Integrations & Keys",
        subtitle: "API credentials vault, webhooks & go-live checklist",
        keywords: "integrations api keys vault shopify whatsapp gemini sarvam webhooks",
        shortcut: "8",
        icon: KeyRound,
        onSelect: () => {
          onNavigate("integrations");
          onClose();
        },
      },
    ];

    const scenarioItems: PaletteItem[] = SANDBOX_SCENARIOS.map((sc) => ({
      id: `scenario-${sc.id}`,
      section: "WhatsApp Scenarios",
      title: sc.title,
      subtitle: sc.subtitle,
      keywords: `${sc.id} ${sc.keywords} scenario sandbox`,
      badge: sc.badge,
      icon: Sparkles,
      onSelect: () => {
        onNavigate("sandbox");
        triggerSandboxScenario(sc.id);
        onClose();
      },
    }));

    const actionItems: PaletteItem[] = [
      {
        id: "action-export-orders",
        section: "Quick Actions",
        title: "Export Orders CSV",
        subtitle: "Download Shopify orders & RTO risk report as CSV",
        keywords: "export download csv orders rto report spreadsheet",
        icon: Download,
        onSelect: () => {
          void downloadExport("orders");
          onClose();
        },
      },
      {
        id: "action-open-vault",
        section: "Quick Actions",
        title: "Open API Keys Vault",
        subtitle: "Configure Shopify, WhatsApp, Gemini & Voice credentials",
        keywords: "vault api keys secrets credentials env configure",
        shortcut: "8",
        icon: KeyRound,
        onSelect: () => {
          onNavigate("integrations");
          onClose();
        },
      },
      {
        id: "action-reset-sandbox",
        section: "Quick Actions",
        title: "Reset Sandbox",
        subtitle: "Restore demo Shopify orders & fresh WhatsApp session",
        keywords: "reset sandbox demo orders clear restore",
        icon: RotateCcw,
        onSelect: () => {
          void resetSandbox();
          onClose();
        },
      },
      {
        id: "action-sync-telemetry",
        section: "Quick Actions",
        title: "Sync Telemetry",
        subtitle: "Refresh bootstrap KPIs, orders, FAQs & latency hops",
        keywords: "sync refresh reload telemetry bootstrap metrics",
        shortcut: "R",
        icon: RefreshCw,
        onSelect: () => {
          void refreshAll(false);
          onClose();
        },
      },
      ...(onOpenShortcuts
        ? [
            {
              id: "action-shortcuts",
              section: "Quick Actions",
              title: "Toggle Keyboard Shortcuts",
              subtitle: "View all navigation & command hotkeys",
              keywords: "keyboard shortcuts hotkeys help cheatsheet ?",
              shortcut: "?",
              icon: Keyboard,
              onSelect: () => {
                onClose();
                onOpenShortcuts();
              },
            },
          ]
        : []),
    ];

    const orderItems: PaletteItem[] = orders.slice(0, 8).map((order) => ({
      id: `order-${order.id}`,
      section: "Live Orders",
      title: `Order ${order.name}`,
      subtitle: `${order.phone} · ${order.displayFinancialStatus} · ${order.displayFulfillmentStatus}${
        order.rto_risk_level ? ` · RTO ${order.rto_risk_level}` : ""
      }`,
      keywords: `${order.name} ${order.id} ${order.phone} ${order.shipping_city ?? ""} ${order.tags.join(" ")} order rto`,
      badge: `₹${order.total_inr}`,
      icon: Package,
      onSelect: () => {
        setDeepLink({ tab: "conversations", kind: "order", id: order.name });
        onNavigate("conversations");
        onClose();
      },
    }));

    const conversationItems: PaletteItem[] = conversations
      .slice(0, 6)
      .map((thread) => ({
        id: `conversation-${thread.sender}`,
        section: "Conversations",
        title: thread.customer_name || thread.sender,
        subtitle: `${thread.sender} · ${thread.last_intent} · ${thread.order_names.join(", ") || "WhatsApp thread"}`,
        keywords: `${thread.customer_name} ${thread.sender} ${thread.locale} ${thread.status} ${thread.order_names.join(" ")} conversation chat`,
        badge: thread.status === "needs_human" ? "Needs Human" : thread.locale,
        icon: Inbox,
        onSelect: () => {
          setDeepLink({
            tab: "conversations",
            kind: "conversation",
            id: thread.sender,
          });
          onNavigate("conversations");
          onClose();
        },
      }));

    const openHandoffItems: PaletteItem[] = handoffs
      .filter((h) => !h.resolved_at)
      .slice(0, 5)
      .map((h) => ({
        id: `handoff-${h.event_id}`,
        section: "Open Handoffs",
        title: h.sender,
        subtitle: h.reason,
        keywords: `${h.sender} ${h.reason} ${h.event_id} handoff escalation`,
        badge: "Open",
        icon: ShieldAlert,
        onSelect: () => {
          setDeepLink({ tab: "handoffs", kind: "handoff", id: h.event_id });
          onNavigate("handoffs");
          onClose();
        },
      }));

    const faqItems: PaletteItem[] = faqs.slice(0, 6).map((faq) => ({
      id: `faq-${faq.faq_id}`,
      section: "FAQs",
      title: faq.question,
      subtitle: faq.answer,
      keywords: `${faq.question} ${faq.answer} ${faq.locale} ${faq.topic} faq`,
      badge: faq.locale,
      icon: BookOpenCheck,
      onSelect: () => {
        setDeepLink({ tab: "faqs", kind: "faq", id: faq.faq_id });
        onNavigate("faqs");
        onClose();
      },
    }));

    const providerItems: PaletteItem[] = (integrations?.providers ?? []).map(
      (provider) => ({
        id: `provider-${provider.id}`,
        section: "Integrations",
        title: provider.name,
        subtitle: provider.description,
        keywords: `${provider.id} ${provider.name} ${provider.category} integration key secret`,
        badge: provider.status,
        icon: Plug,
        onSelect: () => {
          setDeepLink({
            tab: "integrations",
            kind: "provider",
            id: provider.id,
          });
          onNavigate("integrations");
          onClose();
        },
      })
    );

    return [
      ...navItems,
      ...scenarioItems,
      ...actionItems,
      ...orderItems,
      ...conversationItems,
      ...openHandoffItems,
      ...faqItems,
      ...providerItems,
    ];
  }, [
    orders,
    conversations,
    handoffs,
    faqs,
    integrations,
    onNavigate,
    onClose,
    onOpenShortcuts,
    triggerSandboxScenario,
    resetSandbox,
    refreshAll,
    setDeepLink,
    downloadExport,
  ]);

  const filtered = useMemo(() => {
    if (!query.trim()) return allItems;
    return allItems.filter((item) =>
      fuzzyMatch(
        query,
        `${item.title} ${item.subtitle} ${item.keywords} ${item.section}`
      )
    );
  }, [allItems, query]);

  const selectedIdxRef = useRef(selectedIdx);
  selectedIdxRef.current = selectedIdx;
  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-idx="${selectedIdx}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  // Stable keydown listener using refs (zero listener re-subscription on arrow navigation)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const items = filteredRef.current;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) =>
          items.length ? (i - 1 + items.length) % items.length : 0
        );
      } else if (e.key === "Enter") {
        const chosen = items[selectedIdxRef.current];
        if (chosen) {
          e.preventDefault();
          chosen.onSelect();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const sections: Array<{
    name: string;
    items: Array<{ item: PaletteItem; flatIdx: number }>;
  }> = [];
  const sectionMap = new Map<string, number>();
  filtered.forEach((item, flatIdx) => {
    const existing = sectionMap.get(item.section);
    if (existing !== undefined) {
      sections[existing].items.push({ item, flatIdx });
    } else {
      sectionMap.set(item.section, sections.length);
      sections.push({ name: item.section, items: [{ item, flatIdx }] });
    }
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/50 px-4 pt-[10vh] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-in w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_24px_64px_-12px_rgba(15,23,42,0.32)]">
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-slate-200/80 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-indigo-600" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to view, run WhatsApp scenario, search orders, conversations, keys..."
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div
          ref={listRef}
          className="max-h-[58vh] overflow-y-auto overscroll-contain p-2"
        >
          {sections.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                No matching commands or records
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Try searching &ldquo;hinglish&rdquo;, &ldquo;shopify&rdquo;, &ldquo;#1042&rdquo;, or &ldquo;export&rdquo;.
              </p>
            </div>
          ) : (
            sections.map((sec) => (
              <div key={sec.name} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {sec.name}
                </div>
                <div className="space-y-0.5">
                  {sec.items.map(({ item, flatIdx }) => {
                    const active = flatIdx === selectedIdx;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-palette-idx={flatIdx}
                        onMouseEnter={() => setSelectedIdx(flatIdx)}
                        onClick={item.onSelect}
                        className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                          active
                            ? "bg-indigo-50 text-indigo-950"
                            : "text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                            active
                              ? "border-indigo-200 bg-white text-indigo-600 shadow-2xs"
                              : "border-slate-200/80 bg-slate-50 text-slate-500"
                          }`}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold">
                              {item.title}
                            </span>
                            {item.badge && (
                              <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                                  active
                                    ? "bg-indigo-100 text-indigo-700"
                                    : "bg-slate-100 text-slate-500"
                                }`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </div>
                          <p className="truncate text-xs text-slate-500">
                            {item.subtitle}
                          </p>
                        </div>
                        {item.shortcut ? (
                          <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">
                            {item.shortcut}
                          </kbd>
                        ) : active ? (
                          <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/80 px-4 py-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-200 bg-white px-1 font-mono text-[10px]">
                ↑↓
              </kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-200 bg-white px-1 font-mono text-[10px]">
                ↵
              </kbd>
              Run
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            {filtered.length} result{filtered.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>
    </div>
  );
}
