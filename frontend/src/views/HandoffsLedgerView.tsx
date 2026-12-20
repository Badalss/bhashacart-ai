import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  Headphones,
  MessageSquare,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { useConsoleStore, useUIStore } from "../store";
import type { ActionItem, NavTab } from "../types";
import { SHOPIFY_GID_RE, formatEnumLabel, formatRelativeTime } from "../utils/format";

const QUICK_RESOLUTION_CHIPS = [
  "Called customer & verified",
  "Processed exchange in Shopify",
  "Shared policy over WhatsApp",
] as const;

function isPendingAction(action: ActionItem): boolean {
  const st = (action.reconciliation_status || "").toLowerCase();
  return (
    st.includes("pending") ||
    st.includes("uncertain") ||
    st.includes("needs") ||
    st.includes("awaiting")
  );
}

function isValidShopifyGid(value: string): boolean {
  return SHOPIFY_GID_RE.test(value.trim());
}

export interface HandoffsLedgerViewProps {
  onNavigate?: (tab: NavTab) => void;
}

function ActionStatusBadge({ status }: { status: string }) {
  const val = (status || "").toLowerCase();
  let cls = "border-slate-200 bg-slate-50 text-slate-600";
  let dotCls = "bg-slate-400";

  if (val.includes("completed") || val.includes("reconciled")) {
    cls = "border-emerald-200/90 bg-emerald-50 text-[#059669]";
    dotCls = "bg-[#059669]";
  } else if (
    val.includes("pending") ||
    val.includes("uncertain") ||
    val.includes("needs")
  ) {
    cls = "border-amber-200/90 bg-amber-50 text-[#D97706]";
    dotCls = "bg-[#D97706]";
  } else if (
    val.includes("reject") ||
    val.includes("fail") ||
    val.includes("error")
  ) {
    cls = "border-red-200/90 bg-red-50 text-[#DC2626]";
    dotCls = "bg-[#DC2626]";
  }

  return (
    <span
      title={status}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
      {formatEnumLabel(status)}
    </span>
  );
}

export function HandoffsLedgerView({ onNavigate }: HandoffsLedgerViewProps = {}) {
  const {
    handoffs,
    actions,
    conversations,
    refreshAll,
    resolveHandoff,
    reconcileAction,
    downloadExport,
  } = useConsoleStore();
  const { syncing, deepLink, setDeepLink, clearDeepLink } = useUIStore();

  const [segment, setSegment] = useState<"handoffs" | "ledger">("handoffs");
  const [filterMode, setFilterMode] = useState<"all" | "open" | "resolved">("all");
  const [highlightedEventId, setHighlightedEventId] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});

  const conversationSenders = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      if (c.sender) {
        set.add(c.sender);
        set.add(c.sender.replace(/\D/g, ""));
      }
    }
    return set;
  }, [conversations]);

  const navigateTo = (tab: NavTab) => {
    if (onNavigate) {
      onNavigate(tab);
    } else {
      window.location.hash = `#${tab}`;
    }
  };

  // Honor deepLink when jumping directly to a handoff row
  useEffect(() => {
    if (!deepLink || deepLink.kind !== "handoff" || handoffs.length === 0) return;
    const match =
      handoffs.find((h) => h.event_id === deepLink.id) ??
      handoffs.find((h) => h.sender === deepLink.id);
    clearDeepLink();
    if (!match) return;

    setSegment("handoffs");
    setFilterMode("all");
    setHighlightedEventId(match.event_id);

    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-handoff-id="${match.event_id}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    const timer = window.setTimeout(() => {
      setHighlightedEventId((curr) => (curr === match.event_id ? null : curr));
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [deepLink, handoffs, clearDeepLink]);

  // Inline optimistic handoff resolution state
  const [resolvingEventId, setResolvingEventId] = useState<string | null>(null);
  const [noteByEvent, setNoteByEvent] = useState<Record<string, string>>({});

  // Inline optimistic provider GID inputs keyed by action token
  const [providerByToken, setProviderByToken] = useState<Record<string, string>>({});
  const [editingActionToken, setEditingActionToken] = useState<string | null>(null);

  const openHandoffsCount = useMemo(
    () => handoffs.filter((h) => !h.resolved_at).length,
    [handoffs]
  );

  const resolvedHandoffsCount = handoffs.length - openHandoffsCount;

  const pendingActionsCount = useMemo(
    () => actions.filter(isPendingAction).length,
    [actions]
  );

  const filteredHandoffs = useMemo(() => {
    if (filterMode === "open") return handoffs.filter((h) => !h.resolved_at);
    if (filterMode === "resolved") return handoffs.filter((h) => Boolean(h.resolved_at));
    return handoffs;
  }, [handoffs, filterMode]);

  const filteredActions = useMemo(() => {
    if (filterMode === "open") return actions.filter(isPendingAction);
    if (filterMode === "resolved") return actions.filter((a) => !isPendingAction(a));
    return actions;
  }, [actions, filterMode]);

  const openResolveBar = (eventId: string) => {
    setResolvingEventId(eventId);
    setNoteByEvent((prev) => ({
      ...prev,
      [eventId]: prev[eventId] ?? QUICK_RESOLUTION_CHIPS[0],
    }));
  };

  const handleConfirmResolve = async (eventId: string) => {
    if (pendingIds[eventId]) return;
    const note = (noteByEvent[eventId] ?? QUICK_RESOLUTION_CHIPS[0]).trim();
    if (!note) return;
    setPendingIds((prev) => ({ ...prev, [eventId]: true }));
    setResolvingEventId(null);
    try {
      await resolveHandoff(eventId, note);
    } catch {
      // Store handles rollback and toast
    } finally {
      setPendingIds((prev) => {
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
    }
  };

  const handleOptimisticReconcile = async (
    action: ActionItem,
    targetStatus: "reconciled" | "rejected"
  ) => {
    if (pendingIds[action.token]) return;
    const providerId = (
      providerByToken[action.token] ?? action.provider_id ?? ""
    ).trim();
    if (targetStatus === "reconciled" && !SHOPIFY_GID_RE.test(providerId)) return;
    setPendingIds((prev) => ({ ...prev, [action.token]: true }));
    setEditingActionToken(null);
    try {
      await reconcileAction(action.token, providerId, targetStatus);
    } catch {
      // Store handles rollback and toast
    } finally {
      setPendingIds((prev) => {
        const next = { ...prev };
        delete next[action.token];
        return next;
      });
    }
  };

  return (
    <div className="view-enter space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
            Escalations &amp; Idempotent Mutations
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Handoffs &amp; Shopify Action Ledger
            </h1>
            {openHandoffsCount === 0 && pendingActionsCount === 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#059669]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Queue All Clear
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/80 bg-amber-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#D97706] tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-[#D97706]" />
                {openHandoffsCount + pendingActionsCount} awaiting review
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void downloadExport("handoffs")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700"
          >
            <Download className="h-3.5 w-3.5" />
            Export Handoffs CSV
          </button>
          <button
            type="button"
            onClick={() => void downloadExport("actions")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700"
          >
            <Download className="h-3.5 w-3.5" />
            Export Ledger CSV
          </button>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            Sync Ledger
          </button>
        </div>
      </div>

      {/* Segmented Switch + Instant Filter Pills */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex rounded-2xl border border-slate-200/90 bg-white p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
          role="tablist"
          aria-label="Handoffs and Ledger switcher"
        >
          <button
            type="button"
            role="tab"
            aria-selected={segment === "handoffs"}
            onClick={() => setSegment("handoffs")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              segment === "handoffs"
                ? "bg-[#4F46E5] text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Headphones className="h-3.5 w-3.5" />
            Support Handoffs
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-bold tabular-nums ${
                segment === "handoffs"
                  ? openHandoffsCount > 0
                    ? "bg-white/20 text-white"
                    : "bg-emerald-400/25 text-emerald-50"
                  : openHandoffsCount > 0
                    ? "bg-orange-100 text-[#EA580C]"
                    : "bg-emerald-50 text-[#059669]"
              }`}
            >
              {openHandoffsCount}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={segment === "ledger"}
            onClick={() => setSegment("ledger")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              segment === "ledger"
                ? "bg-[#4F46E5] text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            Shopify Action Ledger
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-bold tabular-nums ${
                segment === "ledger"
                  ? pendingActionsCount > 0
                    ? "bg-white/20 text-white"
                    : "bg-emerald-400/25 text-emerald-50"
                  : pendingActionsCount > 0
                    ? "bg-amber-100 text-[#D97706]"
                    : "bg-emerald-50 text-[#059669]"
              }`}
            >
              {pendingActionsCount}
            </span>
          </button>
        </div>

        {/* Instant 0ms Filter Pills */}
        <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-white p-1 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          {(
            [
              { id: "all", label: "All" },
              { id: "open", label: segment === "ledger" ? "Pending" : "Open" },
              {
                id: "resolved",
                label:
                  segment === "ledger"
                    ? "Completed / Reconciled"
                    : "Resolved",
              },
            ] as const
          ).map((pill) => {
            const active = filterMode === pill.id;
            const count =
              segment === "handoffs"
                ? pill.id === "all"
                  ? handoffs.length
                  : pill.id === "open"
                    ? openHandoffsCount
                    : resolvedHandoffsCount
                : pill.id === "all"
                  ? actions.length
                  : pill.id === "open"
                    ? pendingActionsCount
                    : actions.length - pendingActionsCount;

            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilterMode(pill.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <span>{pill.label}</span>
                <span
                  className={`font-mono text-[10.5px] tabular-nums ${
                    active ? "text-slate-300" : "text-slate-400"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Segment 1: Support Handoffs */}
      {segment === "handoffs" ? (
        filteredHandoffs.length === 0 ? (
          <div className="rounded-2xl border border-emerald-200/80 bg-white px-6 py-14 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50 text-[#059669]">
              <Sparkles className="h-6 w-6" />
            </div>
            <h3 className="font-display text-base font-bold text-slate-900">
              {filterMode === "resolved"
                ? "No resolved handoffs logged yet"
                : "All clear — zero open handoffs"}
            </h3>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
              {filterMode === "resolved"
                ? "Resolved merchant escalations with their audit notes will appear here once closed."
                : "Every WhatsApp voice and vernacular text conversation is running autonomously within guardrails. Any low-confidence ASR or ownership escalation will surface here instantly."}
            </p>
            {filterMode === "open" && resolvedHandoffsCount > 0 && (
              <button
                type="button"
                onClick={() => setFilterMode("resolved")}
                className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-white"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-[#059669]" />
                View {resolvedHandoffsCount} resolved{" "}
                {resolvedHandoffsCount === 1 ? "handoff" : "handoffs"}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {/* Subtle All-Clear banner if viewing "All" and zero open remain */}
            {filterMode === "all" && openHandoffsCount === 0 && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3 text-xs text-[#059669]">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span className="font-semibold">
                    All clear — zero open escalations remaining.
                  </span>
                  <span className="hidden text-emerald-700/80 sm:inline">
                    Showing {resolvedHandoffsCount} resolved audit entries below.
                  </span>
                </div>
              </div>
            )}

            {filteredHandoffs.map((h) => {
              const isResolved = Boolean(h.resolved_at);
              const isBarOpen = resolvingEventId === h.event_id && !isResolved;
              const currentNote = noteByEvent[h.event_id] ?? "";

              return (
                <article
                  key={h.event_id}
                  data-handoff-id={h.event_id}
                  className={`rounded-2xl border bg-white p-4.5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition ${
                    highlightedEventId === h.event_id
                      ? "border-indigo-400 ring-2 ring-indigo-500/25"
                      : isResolved
                        ? "border-slate-200/80"
                        : "border-amber-200/90 hover:border-amber-300"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-slate-900 tabular-nums">
                          <Phone className="h-3.5 w-3.5 text-slate-400" />
                          {h.sender}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                            isResolved
                              ? "border-emerald-200/90 bg-emerald-50 text-[#059669]"
                              : "border-amber-200/90 bg-amber-50 text-[#D97706]"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isResolved ? "bg-[#059669]" : "bg-[#D97706]"
                            }`}
                          />
                          {isResolved ? "Resolved" : "Open Escalation"}
                        </span>
                        <span
                          title={h.reason}
                          className="inline-flex items-center rounded-full border border-indigo-200/80 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#4F46E5]"
                        >
                          {formatEnumLabel(h.reason)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 tabular-nums">
                        <span>event: {h.event_id}</span>
                        <span className="text-slate-300">&middot;</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-400" />
                          opened {formatRelativeTime(h.created_at)}
                        </span>
                        {h.resolved_at && (
                          <>
                            <span className="text-slate-300">&middot;</span>
                            <span className="text-[#059669]">
                              resolved {formatRelativeTime(h.resolved_at)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(() => {
                        const hasThread =
                          conversationSenders.has(h.sender) ||
                          conversationSenders.has(h.sender.replace(/\D/g, ""));
                        return (
                          <button
                            type="button"
                            disabled={!hasThread}
                            title={
                              hasThread
                                ? "Open WhatsApp conversation thread"
                                : "No active WhatsApp thread found for this sender"
                            }
                            onClick={() => {
                              setDeepLink({
                                tab: "conversations",
                                kind: "conversation",
                                id: h.sender,
                              });
                              navigateTo("conversations");
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-[#4F46E5] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-slate-200 disabled:hover:bg-slate-50 disabled:hover:text-slate-700"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            View Thread →
                          </button>
                        );
                      })()}
                      {!isResolved && !isBarOpen && (
                        <button
                          type="button"
                          disabled={Boolean(pendingIds[h.event_id])}
                          onClick={() => openResolveBar(h.event_id)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3.5 py-2 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(79,70,229,0.28)] transition hover:bg-[#4338CA] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {pendingIds[h.event_id] ? "Resolving..." : "Resolve"}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Resolved Audit Note */}
                  {isResolved && h.resolution_note && (
                    <div className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-200/70 bg-emerald-50/50 px-3.5 py-2.5 text-xs text-slate-700">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#059669]" />
                      <div>
                        <span className="font-semibold text-[#059669]">
                          Resolution note:
                        </span>{" "}
                        {h.resolution_note}
                      </div>
                    </div>
                  )}

                  {/* Sleek Compact Inline Action Bar with 3 One-Click Chips */}
                  {isBarOpen && (
                    <div className="mt-3.5 space-y-2.5 rounded-xl border border-indigo-200/80 bg-[#F8FAFC] p-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Quick notes:
                        </span>
                        {QUICK_RESOLUTION_CHIPS.map((chip) => {
                          const active = currentNote === chip;
                          return (
                            <button
                              key={chip}
                              type="button"
                              onClick={() =>
                                setNoteByEvent((prev) => ({
                                  ...prev,
                                  [h.event_id]: chip,
                                }))
                              }
                              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                active
                                  ? "border-[#4F46E5] bg-indigo-50 text-[#4F46E5]"
                                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                              }`}
                            >
                              {chip}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          type="text"
                          autoFocus
                          value={currentNote}
                          onChange={(e) =>
                            setNoteByEvent((prev) => ({
                              ...prev,
                              [h.event_id]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && currentNote.trim() && !pendingIds[h.event_id]) {
                              e.preventDefault();
                              void handleConfirmResolve(h.event_id);
                            } else if (e.key === "Escape") {
                              setResolvingEventId(null);
                            }
                          }}
                          placeholder="Add resolution note for merchant audit trail…"
                          className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#4F46E5] focus:ring-2 focus:ring-indigo-500/15"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setResolvingEventId(null)}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
                          >
                            <X className="h-3.5 w-3.5" />
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!currentNote.trim() || Boolean(pendingIds[h.event_id])}
                            onClick={() => void handleConfirmResolve(h.event_id)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#059669] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Confirm Resolve
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )
      ) : /* Segment 2: Shopify Action Ledger */
      filteredActions.length === 0 ? (
        <div className="rounded-2xl border border-emerald-200/80 bg-white px-6 py-14 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50 text-[#059669]">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h3 className="font-display text-base font-bold text-slate-900">
            {filterMode === "open"
              ? "All Shopify mutations reconciled"
              : "No Shopify action ledger entries"}
          </h3>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
            {filterMode === "open"
              ? "Zero pending or uncertain mutations require manual Provider GID reconciliation."
              : "Idempotent COD confirmations and Shopify return mutations will appear here with full token auditability."}
          </p>
          {filterMode === "open" && actions.length > 0 && (
            <button
              type="button"
              onClick={() => setFilterMode("all")}
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-white"
            >
              Show all {actions.length} ledger rows
            </button>
          )}
        </div>
      ) : (
        <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/90 bg-[#F8FAFC] font-mono text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-3.5">Action Kind &amp; Token</th>
                  <th className="px-4 py-3.5">Shopify Order GID</th>
                  <th className="px-4 py-3.5">Provider GID</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-4 py-3.5">Timeline</th>
                  <th className="px-5 py-3.5 text-right">Reconciliation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredActions.map((act) => {
                  const needsReconcile = isPendingAction(act);
                  const showInlineReconcile =
                    needsReconcile || editingActionToken === act.token;
                  const gidValue =
                    providerByToken[act.token] ?? act.provider_id ?? "";
                  const trimmedGid = gidValue.trim();
                  const gidHasValue = trimmedGid.length > 0;
                  const gidValid = isValidShopifyGid(trimmedGid);

                  return (
                    <tr
                      key={act.token}
                      className={`align-top transition ${
                        needsReconcile
                          ? "bg-amber-50/25 hover:bg-amber-50/45"
                          : "hover:bg-slate-50/70"
                      }`}
                    >
                      <td className="px-5 py-4">
                        <span
                          title={act.kind}
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                            act.kind === "confirm_cod"
                              ? "border-indigo-200/80 bg-indigo-50 text-[#4F46E5]"
                              : "border-orange-200/80 bg-orange-50 text-[#EA580C]"
                          }`}
                        >
                          {formatEnumLabel(act.kind)}
                        </span>
                        <p className="mt-1.5 font-mono text-[10.5px] text-slate-500">
                          {act.token}
                        </p>
                      </td>

                      <td className="px-4 py-4">
                        <p className="font-mono text-[11.5px] font-semibold text-slate-900">
                          {act.order_id}
                        </p>
                        {act.line_id && (
                          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                            line: {act.line_id}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-4 font-mono text-[11px] text-slate-600">
                        {act.provider_id ? (
                          <span className="rounded-md bg-slate-100/80 px-2 py-0.5 text-slate-700">
                            {act.provider_id}
                          </span>
                        ) : (
                          <span className="italic text-slate-400">unassigned</span>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        <ActionStatusBadge status={act.reconciliation_status} />
                      </td>

                      <td className="px-4 py-4 font-mono text-[11px] text-slate-500 tabular-nums">
                        <div>{formatRelativeTime(act.created_at)}</div>
                        {act.completed_at && (
                          <div className="mt-0.5 text-[10.5px] text-[#059669]">
                            done {formatRelativeTime(act.completed_at)}
                          </div>
                        )}
                      </td>

                      <td className="px-5 py-4 text-right">
                        {showInlineReconcile ? (
                          <div className="ml-auto flex max-w-[300px] flex-col gap-2 rounded-xl border border-slate-200/90 bg-white p-2.5 text-left shadow-xs">
                            <input
                              type="text"
                              value={gidValue}
                              onChange={(e) =>
                                setProviderByToken((prev) => ({
                                  ...prev,
                                  [act.token]: e.target.value,
                                }))
                              }
                              placeholder="gid://shopify/Order/5901234567890"
                              className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] text-slate-900 placeholder:text-slate-400 outline-none transition focus:bg-white ${
                                gidHasValue && !gidValid
                                  ? "border-amber-300 bg-amber-50/50 focus:border-amber-500"
                                  : gidHasValue && gidValid
                                    ? "border-emerald-300 bg-emerald-50/40 focus:border-emerald-500"
                                    : "border-slate-200 bg-slate-50/70 focus:border-[#4F46E5]"
                              }`}
                            />
                            {gidHasValue && (
                              <p
                                className={`font-mono text-[10px] ${
                                  gidValid ? "text-[#059669]" : "text-[#D97706]"
                                }`}
                              >
                                {gidValid
                                  ? "Valid Shopify GID format"
                                  : "Hint: expected gid://shopify/<Resource>/<id>"}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              {!needsReconcile && (
                                <button
                                  type="button"
                                  onClick={() => setEditingActionToken(null)}
                                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100"
                                >
                                  Cancel
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={Boolean(pendingIds[act.token])}
                                onClick={() =>
                                  void handleOptimisticReconcile(act, "rejected")
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-[#DC2626] transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <XCircle className="h-3 w-3" />
                                {pendingIds[act.token] ? "Saving..." : "Mark Rejected"}
                              </button>
                              <button
                                type="button"
                                disabled={!gidValid || Boolean(pendingIds[act.token])}
                                onClick={() =>
                                  void handleOptimisticReconcile(act, "reconciled")
                                }
                                title={
                                  gidValid
                                    ? "Reconcile action with verified Shopify GID"
                                    : "Enter a valid Shopify GID (gid://shopify/<Resource>/<id>) to mark reconciled"
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-[#059669] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <Check className="h-3 w-3" />
                                {pendingIds[act.token] ? "Saving..." : "Mark Reconciled"}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-slate-500">
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#059669]" />
                              Settled
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingActionToken(act.token);
                                setProviderByToken((prev) => ({
                                  ...prev,
                                  [act.token]: act.provider_id ?? "",
                                }));
                              }}
                              className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                            >
                              Update
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
