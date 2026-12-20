import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpenCheck,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Edit3,
  FlaskConical,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { useConsoleStore, useUIStore } from "../store";
import type { FaqItem, FaqTestMatchResponse, LocaleCode, NavTab } from "../types";
import { localeDisplay } from "../utils/format";

const LOCALE_FILTERS: Array<{ value: string; code: string; script: string }> = [
  { value: "", code: "All", script: "All" },
  { value: "hi-IN", code: "hi-IN", script: "हिन्दी" },
  { value: "ta-IN", code: "ta-IN", script: "தமிழ்" },
  { value: "bn-IN", code: "bn-IN", script: "বাংলা" },
  { value: "en-IN", code: "en-IN", script: "EN" },
];

const FORM_LOCALES: Array<{ value: LocaleCode; script: string; name: string }> = [
  { value: "hi-IN", script: "हिन्दी", name: "Hindi" },
  { value: "ta-IN", script: "தமிழ்", name: "Tamil" },
  { value: "bn-IN", script: "বাংলা", name: "Bengali" },
  { value: "en-IN", script: "EN", name: "English (IN)" },
];

const TOPIC_FILTERS = [
  "all",
  "shipping",
  "returns",
  "cod",
  "payments",
  "general",
] as const;

const FORM_TOPICS = ["shipping", "returns", "cod", "payments", "general"] as const;

const VERNACULAR_SAMPLE_CHIPS: Array<{
  id: string;
  script: string;
  badge: string;
  locale: LocaleCode;
  topic: string;
  query: string;
}> = [
  {
    id: "hi-returns",
    script: "हिन्दी",
    badge: "Returns",
    locale: "hi-IN",
    topic: "returns",
    query: "वापसी (return) नीति क्या है?",
  },
  {
    id: "ta-shipping",
    script: "தமிழ்",
    badge: "Shipping",
    locale: "ta-IN",
    topic: "shipping",
    query: "ஆர்டர் டெலிவரி மற்றும் ஷிப்பிங் ஆக எத்தனை நாட்கள் ஆகும்?",
  },
  {
    id: "bn-cod",
    script: "বাংলা",
    badge: "COD",
    locale: "bn-IN",
    topic: "cod",
    query: "ক্যাশ অন ডেলিভারি (COD) কি পাওয়া যায়?",
  },
];

function VernacularScriptPill({ locale }: { locale: string }) {
  const info = localeDisplay(locale);
  const isVernacular = locale !== "en-IN";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-none ${
        isVernacular
          ? "border-orange-200/90 bg-orange-50 text-[#EA580C]"
          : "border-indigo-200/90 bg-indigo-50 text-[#4F46E5]"
      }`}
    >
      <span className="font-mono text-[10px] opacity-80">{info.short}</span>
      <span>{info.script}</span>
    </span>
  );
}

function CosineGauge({
  score,
  threshold,
  matched,
}: {
  score: number;
  threshold: number;
  matched: boolean;
}) {
  const clampedScore = Math.max(0, Math.min(1, score));
  const clampedThreshold = Math.max(0, Math.min(1, threshold));

  // Semicircle arc math (radius 62, center 80,76)
  const radius = 62;
  const circumference = Math.PI * radius;
  const dashOffset = circumference * (1 - clampedScore);

  const threshAngleRad = Math.PI * (1 - clampedThreshold);
  const cx = 80;
  const cy = 76;
  const tx1 = cx + (radius - 7) * Math.cos(threshAngleRad);
  const ty1 = cy - (radius - 7) * Math.sin(threshAngleRad);
  const tx2 = cx + (radius + 7) * Math.cos(threshAngleRad);
  const ty2 = cy - (radius + 7) * Math.sin(threshAngleRad);

  const strokeColor = matched
    ? "#059669"
    : clampedScore >= clampedThreshold
      ? "#D97706"
      : "#DC2626";

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 160 90"
        className="h-24 w-44 overflow-visible"
        aria-label={`Cosine similarity ${clampedScore.toFixed(3)}`}
      >
        <path
          d="M 18 76 A 62 62 0 0 1 142 76"
          fill="none"
          stroke="#E2E8F0"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <path
          d="M 18 76 A 62 62 0 0 1 142 76"
          fill="none"
          stroke={strokeColor}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: "stroke-dashoffset 320ms cubic-bezier(0.22, 1, 0.36, 1)" }}
        />
        <line
          x1={tx1}
          y1={ty1}
          x2={tx2}
          y2={ty2}
          stroke="#0F172A"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <text
          x="80"
          y="63"
          textAnchor="middle"
          className="fill-slate-900 font-mono text-[22px] font-bold tabular-nums"
        >
          {clampedScore.toFixed(3)}
        </text>
        <text
          x="80"
          y="80"
          textAnchor="middle"
          className="fill-slate-500 font-mono text-[9.5px] font-medium"
        >
          COSINE · REQ &ge; {clampedThreshold.toFixed(2)}
        </text>
      </svg>

      <div className="mt-1 w-full">
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              matched
                ? "bg-[#059669]"
                : clampedScore >= clampedThreshold
                  ? "bg-[#D97706]"
                  : "bg-[#DC2626]"
            }`}
            style={{ width: `${Math.max(2, clampedScore * 100)}%` }}
          />
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-slate-900"
            style={{ left: `${clampedThreshold * 100}%` }}
            title={`Threshold ${clampedThreshold.toFixed(2)}`}
          />
        </div>
        <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
          <span>0.00</span>
          <span className="font-semibold text-slate-600">
            threshold {clampedThreshold.toFixed(2)}
          </span>
          <span>1.00</span>
        </div>
      </div>
    </div>
  );
}

export interface FaqStudioViewProps {
  onNavigate?: (tab: NavTab) => void;
}

export function FaqStudioView({ onNavigate: _onNavigate }: FaqStudioViewProps = {}) {
  const {
    faqs,
    refreshAll,
    createFaq,
    updateFaq,
    deleteFaq,
    testFaqMatch,
    downloadExport,
    pushToast,
  } = useConsoleStore();
  const { syncing, deepLink, clearDeepLink } = useUIStore();

  // Instant 0ms client-side filters with deferred search value
  const [localeFilter, setLocaleFilter] = useState<string>("");
  const [topicFilter, setTopicFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const deferredSearch = useDeferredValue(searchQuery);

  // Inline 2-step delete confirmation (auto-resets after 4s)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteResetTimerRef = useRef<number | null>(null);
  const [highlightedFaqId, setHighlightedFaqId] = useState<string | null>(null);

  // Cache invalidation pill feedback after optimistic mutation
  const [cacheInvalidatedAt, setCacheInvalidatedAt] = useState<number | null>(null);
  const invalidationTimerRef = useRef<number | null>(null);

  // Slide-over drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<FaqItem | null>(null);
  const [formLocale, setFormLocale] = useState<LocaleCode>("hi-IN");
  const [formTopic, setFormTopic] = useState<string>("returns");
  const [formQuestion, setFormQuestion] = useState("");
  const [formAnswer, setFormAnswer] = useState("");
  const [savingFaq, setSavingFaq] = useState(false);
  const savingFaqRef = useRef(false);
  const questionInputRef = useRef<HTMLInputElement | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);

  // Semantic Match Tester state
  const [testLocale, setTestLocale] = useState<LocaleCode>("hi-IN");
  const [testTopic, setTestTopic] = useState<string>("returns");
  const [testQuery, setTestQuery] = useState("वापसी (return) नीति क्या है?");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<FaqTestMatchResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const triggerCacheInvalidatedBadge = () => {
    setCacheInvalidatedAt(Date.now());
    if (invalidationTimerRef.current !== null) {
      window.clearTimeout(invalidationTimerRef.current);
    }
    invalidationTimerRef.current = window.setTimeout(() => {
      setCacheInvalidatedAt(null);
    }, 5500);
  };

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    const trigger = lastTriggerRef.current;
    if (trigger && trigger.isConnected) {
      window.requestAnimationFrame(() => {
        trigger.focus();
      });
    }
  }, []);

  const clearPendingDelete = useCallback(() => {
    setConfirmDeleteId(null);
    if (deleteResetTimerRef.current !== null) {
      window.clearTimeout(deleteResetTimerRef.current);
      deleteResetTimerRef.current = null;
    }
  }, []);

  const armDeleteConfirmation = useCallback((faqId: string) => {
    if (deleteResetTimerRef.current !== null) {
      window.clearTimeout(deleteResetTimerRef.current);
    }
    setConfirmDeleteId(faqId);
    deleteResetTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId(null);
      deleteResetTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (invalidationTimerRef.current !== null) {
        window.clearTimeout(invalidationTimerRef.current);
      }
      if (deleteResetTimerRef.current !== null) {
        window.clearTimeout(deleteResetTimerRef.current);
      }
    };
  }, []);

  // Esc key closes drawer + autofocus question input when opened
  useEffect(() => {
    if (!drawerOpen) return;
    const focusTimer = window.setTimeout(() => {
      questionInputRef.current?.focus();
    }, 40);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerOpen, closeDrawer]);

  // 0ms client-side locale counts & filtered FAQ list
  const localeCounts = useMemo(() => {
    const counts: Record<string, number> = { "": faqs.length };
    for (const f of faqs) {
      counts[f.locale] = (counts[f.locale] ?? 0) + 1;
    }
    return counts;
  }, [faqs]);

  const cachedCount = useMemo(
    () => faqs.filter((f) => f.cached).length,
    [faqs]
  );

  const filteredFaqs = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return faqs.filter((faq) => {
      if (localeFilter && faq.locale !== localeFilter) return false;
      if (topicFilter !== "all" && faq.topic !== topicFilter) return false;
      if (q) {
        const hay =
          `${faq.question} ${faq.answer} ${faq.topic} ${faq.locale} ${faq.embedding_model}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [faqs, localeFilter, topicFilter, deferredSearch]);

  const hasActiveFilters =
    Boolean(localeFilter) || topicFilter !== "all" || Boolean(searchQuery.trim());

  const openCreateDrawer = () => {
    lastTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingFaq(null);
    setFormLocale((localeFilter as LocaleCode) || "hi-IN");
    setFormTopic(topicFilter !== "all" ? topicFilter : "returns");
    setFormQuestion("");
    setFormAnswer("");
    setDrawerOpen(true);
  };

  const openEditDrawer = useCallback((faq: FaqItem) => {
    lastTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingFaq(faq);
    setFormLocale((faq.locale as LocaleCode) || "hi-IN");
    setFormTopic(faq.topic || "general");
    setFormQuestion(faq.question);
    setFormAnswer(faq.answer);
    setDrawerOpen(true);
  }, []);

  // Honor deepLink from Command Palette or cross-view navigation
  useEffect(() => {
    if (!deepLink || deepLink.kind !== "faq" || faqs.length === 0) return;
    const match =
      faqs.find((f) => f.faq_id === deepLink.id) ??
      faqs.find((f) =>
        f.question.toLowerCase().includes(deepLink.id.toLowerCase())
      );
    clearDeepLink();
    if (!match) return;

    setLocaleFilter("");
    setTopicFilter("all");
    setSearchQuery("");
    setHighlightedFaqId(match.faq_id);
    openEditDrawer(match);

    window.requestAnimationFrame(() => {
      const card = document.querySelector(`[data-faq-id="${match.faq_id}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    const timer = window.setTimeout(() => {
      setHighlightedFaqId((curr) => (curr === match.faq_id ? null : curr));
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [deepLink, faqs, clearDeepLink, openEditDrawer]);

  const handleSubmitDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingFaqRef.current) return;
    const trimmedQ = formQuestion.trim();
    const trimmedA = formAnswer.trim();
    if (!trimmedQ || !trimmedA) return;

    const payload = {
      locale: formLocale,
      topic: formTopic,
      question: trimmedQ,
      answer: trimmedA,
    };

    const targetEdit = editingFaq;
    savingFaqRef.current = true;
    setSavingFaq(true);
    try {
      if (targetEdit) {
        await updateFaq(targetEdit.faq_id, payload);
      } else {
        await createFaq(payload);
      }
      triggerCacheInvalidatedBadge();
      closeDrawer();
      setEditingFaq(null);
    } catch {
      // Store handles rollback and error toast
    } finally {
      savingFaqRef.current = false;
      setSavingFaq(false);
    }
  };

  const handleDelete = (faq: FaqItem) => {
    clearPendingDelete();
    triggerCacheInvalidatedBadge();
    void deleteFaq(faq.faq_id).catch(() => {
      // Store handles rollback and error toast
    });
  };

  const runMatch = async (locale: LocaleCode, topic: string, query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setTesting(true);
    setTestError(null);
    try {
      const res = await testFaqMatch({
        locale,
        topic,
        query: trimmed,
      });
      setTestResult(res);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to run semantic match test";
      setTestError(message);
      pushToast({
        tone: "error",
        title: "Semantic match failed",
        description: message,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runMatch(testLocale, testTopic, testQuery);
  };

  const marginActual =
    testResult && typeof testResult.runner_up_score === "number"
      ? testResult.score - testResult.runner_up_score
      : null;

  const thresholdValue = testResult?.threshold ?? 0.88;
  const minMarginValue = testResult?.min_margin ?? 0.04;
  const marginPasses =
    marginActual === null ? true : marginActual >= minMarginValue;

  return (
    <div className="view-enter space-y-6">
      {/* Studio Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
            Multilingual pgvector Knowledge Base
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Vernacular FAQ Studio
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
              {faqs.length} entries
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#059669] tabular-nums">
              <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
              {cachedCount} Valkey 5m cached
            </span>
            {cacheInvalidatedAt && (
              <span className="toast-in inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#4F46E5]">
                <Sparkles className="h-3 w-3" />
                Valkey cache invalidated
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void downloadExport("faqs")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700"
          >
            <Download className="h-3.5 w-3.5" />
            Export FAQs CSV
          </button>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            Sync
          </button>
          <button
            type="button"
            onClick={openCreateDrawer}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 py-2 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(79,70,229,0.28),0_6px_16px_-6px_rgba(79,70,229,0.55)] transition hover:bg-[#4338CA] active:scale-[0.99]"
          >
            <Plus className="h-4 w-4" />
            Add FAQ
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Filter Bar + FAQ Cards */}
        <div className="space-y-4 xl:col-span-7">
          {/* 0ms Client-Side Filter Card */}
          <div className="space-y-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
            {/* Locale Pills + Live Search */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {LOCALE_FILTERS.map((loc) => {
                  const active = localeFilter === loc.value;
                  const isVernacular = loc.value !== "" && loc.value !== "en-IN";
                  const count = localeCounts[loc.value] ?? 0;
                  return (
                    <button
                      key={loc.value || "all"}
                      type="button"
                      onClick={() => setLocaleFilter(loc.value)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? isVernacular
                            ? "border-[#EA580C] bg-[#EA580C] text-white shadow-xs"
                            : "border-[#4F46E5] bg-[#4F46E5] text-white shadow-xs"
                          : "border-slate-200/90 bg-slate-50/70 text-slate-700 hover:border-slate-300 hover:bg-white"
                      }`}
                    >
                      {loc.value && (
                        <span
                          className={`font-mono text-[10.5px] ${
                            active ? "text-white/85" : "text-slate-400"
                          }`}
                        >
                          {loc.code}
                        </span>
                      )}
                      <span>{loc.script}</span>
                      <span
                        className={`rounded-full px-1.5 font-mono text-[10px] tabular-nums ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-slate-200/70 text-slate-600"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full lg:w-56">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Instant search FAQs…"
                  className="w-full rounded-xl border border-slate-200/90 bg-slate-50/70 py-1.5 pr-8 pl-9 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Topic Chips */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {TOPIC_FILTERS.map((topic) => {
                  const active = topicFilter === topic;
                  return (
                    <button
                      key={topic}
                      type="button"
                      onClick={() => setTopicFilter(topic)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold capitalize transition ${
                        active
                          ? "bg-slate-900 text-white"
                          : "bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
                      }`}
                    >
                      {topic}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500 tabular-nums">
                <span>
                  {filteredFaqs.length} / {faqs.length} shown
                </span>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setLocaleFilter("");
                      setTopicFilter("all");
                      setSearchQuery("");
                    }}
                    className="font-sans text-[11px] font-semibold text-[#4F46E5] hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* FAQ Cards List */}
          {filteredFaqs.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white/80 px-6 py-12 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700">
                <BookOpenCheck className="h-5 w-5" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                No matching vernacular FAQs
              </h3>
              <p className="mt-1 max-w-sm text-xs text-slate-500">
                Try adjusting your locale pills, topic chips, or search text — or author a new FAQ entry.
              </p>
              <div className="mt-4 flex items-center gap-2">
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setLocaleFilter("");
                      setTopicFilter("all");
                      setSearchQuery("");
                    }}
                    className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Clear Filters
                  </button>
                )}
                <button
                  type="button"
                  onClick={openCreateDrawer}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#4338CA]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add FAQ
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredFaqs.map((faq) => (
                <article
                  key={faq.faq_id}
                  data-faq-id={faq.faq_id}
                  className={`group rounded-2xl border bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition ${
                    highlightedFaqId === faq.faq_id
                      ? "border-indigo-400 ring-2 ring-indigo-500/25"
                      : "border-slate-200/90 hover:border-slate-300"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <VernacularScriptPill locale={faq.locale} />
                      <span className="inline-flex items-center rounded-full border border-slate-200/90 bg-slate-50 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-700">
                        {faq.topic}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-medium ${
                          faq.cached
                            ? "border-emerald-200/80 bg-emerald-50 text-[#059669]"
                            : "border-slate-200 bg-slate-50 text-slate-500"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            faq.cached ? "bg-[#059669]" : "bg-slate-400"
                          }`}
                        />
                        {faq.cached ? "Valkey 5m Cached" : "pgvector Cold"}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditDrawer(faq)}
                        className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:border-slate-200 hover:bg-slate-50 hover:text-slate-900"
                        aria-label="Edit FAQ"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Edit</span>
                      </button>
                      {confirmDeleteId === faq.faq_id ? (
                        <div className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50/90 px-1.5 py-0.5">
                          <button
                            type="button"
                            onClick={() => handleDelete(faq)}
                            className="rounded-md bg-[#DC2626] px-2 py-0.5 text-[11px] font-semibold text-white transition hover:bg-red-700"
                          >
                            Confirm?
                          </button>
                          <button
                            type="button"
                            onClick={clearPendingDelete}
                            className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition hover:bg-white hover:text-slate-900"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => armDeleteConfirmation(faq.faq_id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:border-red-200 hover:bg-red-50 hover:text-[#DC2626]"
                          aria-label="Delete FAQ"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <h3 className="mt-3 text-[14px] font-semibold leading-snug text-slate-900">
                    {faq.question}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                    {faq.answer}
                  </p>

                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-mono text-slate-500">
                      <Cpu className="h-3.5 w-3.5 text-slate-400" />
                      {faq.embedding_model || "text-embedding-004"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const loc = (faq.locale as LocaleCode) || "hi-IN";
                        const top = faq.topic || "general";
                        setTestLocale(loc);
                        setTestTopic(top);
                        setTestQuery(faq.question);
                        void runMatch(loc, top, faq.question);
                      }}
                      className="inline-flex items-center gap-1 font-semibold text-[#4F46E5] transition hover:text-[#4338CA] hover:underline"
                    >
                      Test in Matcher &rarr;
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        {/* Right: Semantic Match Tester Panel */}
        <div className="xl:col-span-5">
          <section className="sticky top-6 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-[#4F46E5]">
                    <FlaskConical className="h-4 w-4" />
                  </span>
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    Semantic Match Tester
                  </h2>
                </div>
                <p className="mt-1.5 text-xs text-slate-500">
                  Evaluate cosine similarity (
                  <span className="font-mono font-semibold text-slate-700">
                    &ge;0.88
                  </span>
                  ), runner-up separation (
                  <span className="font-mono font-semibold text-slate-700">
                    &ge;0.04
                  </span>
                  ), and Valkey cache status.
                </p>
              </div>
              <Database className="h-4 w-4 shrink-0 text-slate-400" />
            </div>

            {/* 3 Quick Vernacular Sample Chips */}
            <div className="mt-4">
              <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Quick Vernacular Probes
              </p>
              <div className="flex flex-wrap gap-1.5">
                {VERNACULAR_SAMPLE_CHIPS.map((chip) => {
                  const selected =
                    testLocale === chip.locale &&
                    testTopic === chip.topic &&
                    testQuery === chip.query;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => {
                        setTestLocale(chip.locale);
                        setTestTopic(chip.topic);
                        setTestQuery(chip.query);
                        void runMatch(chip.locale, chip.topic, chip.query);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                        selected
                          ? "border-[#EA580C] bg-orange-50 text-[#EA580C]"
                          : "border-orange-200/80 bg-orange-50/50 text-[#EA580C] hover:border-[#EA580C]/60 hover:bg-orange-50"
                      }`}
                    >
                      <span>{chip.script}</span>
                      <span className="text-orange-300">&middot;</span>
                      <span className="text-slate-700">{chip.badge}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <form onSubmit={handleTestSubmit} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    Locale
                  </label>
                  <select
                    value={testLocale}
                    onChange={(e) => setTestLocale(e.target.value as LocaleCode)}
                    className="w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3 py-2 text-xs font-medium text-slate-900 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  >
                    <option value="hi-IN">hi-IN (हिन्दी)</option>
                    <option value="ta-IN">ta-IN (தமிழ்)</option>
                    <option value="bn-IN">bn-IN (বাংলা)</option>
                    <option value="en-IN">en-IN (EN)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    Topic
                  </label>
                  <select
                    value={testTopic}
                    onChange={(e) => setTestTopic(e.target.value)}
                    className="w-full rounded-xl border border-slate-200/90 bg-slate-50/70 px-3 py-2 text-xs font-medium capitalize text-slate-900 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  >
                    {FORM_TOPICS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                  Simulated Customer Query
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={testQuery}
                    onChange={(e) => setTestQuery(e.target.value)}
                    placeholder="Ask in Hindi, Tamil, Bengali, or English…"
                    className="w-full rounded-xl border border-slate-200/90 bg-slate-50/70 py-2 pr-3 pl-9 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={testing || !testQuery.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#4F46E5] px-4 py-2.5 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(79,70,229,0.28)] transition hover:bg-[#4338CA] disabled:opacity-50"
              >
                <Zap className={`h-3.5 w-3.5 ${testing ? "animate-pulse" : ""}`} />
                {testing ? "Evaluating Cosine Similarity…" : "Run Semantic Match"}
              </button>
            </form>

            {testError && (
              <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#DC2626]">
                {testError}
              </div>
            )}

            {testResult && (
              <div className="mt-5 space-y-4 border-t border-slate-100 pt-4">
                {/* Match Outcome + Valkey Cache Hit/Miss Pill */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {testResult.matched ? (
                      <CheckCircle2 className="h-4 w-4 text-[#059669]" />
                    ) : (
                      <XCircle className="h-4 w-4 text-[#DC2626]" />
                    )}
                    <span
                      className={`text-xs font-bold ${
                        testResult.matched ? "text-[#059669]" : "text-[#DC2626]"
                      }`}
                    >
                      {testResult.matched ? "FAQ Match Accepted" : "Match Rejected"}
                    </span>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold ${
                      testResult.cache_hit
                        ? "border-emerald-200/90 bg-emerald-50 text-[#059669]"
                        : "border-slate-200 bg-slate-100 text-slate-600"
                    }`}
                  >
                    <Zap className="h-3 w-3" />
                    {testResult.cache_hit ? "VALKEY CACHE HIT" : "VALKEY MISS · PGVECTOR"}
                  </span>
                </div>

                {/* Cosine Similarity Gauge + Runner-Up Margin */}
                <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-[#F8FAFC] p-4">
                  <CosineGauge
                    score={testResult.score}
                    threshold={thresholdValue}
                    matched={testResult.matched}
                  />

                  <div className="grid grid-cols-2 gap-3 border-t border-slate-200/80 pt-3">
                    <div className="rounded-xl border border-slate-200/70 bg-white px-3 py-2">
                      <p className="text-[10.5px] font-medium text-slate-500">
                        Runner-Up Score
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {typeof testResult.runner_up_score === "number"
                          ? testResult.runner_up_score.toFixed(3)
                          : "—"}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200/70 bg-white px-3 py-2">
                      <p className="text-[10.5px] font-medium text-slate-500">
                        Margin (min {minMarginValue.toFixed(2)})
                      </p>
                      <p
                        className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
                          marginPasses ? "text-[#059669]" : "text-[#D97706]"
                        }`}
                      >
                        {marginActual !== null
                          ? `+${marginActual.toFixed(3)}`
                          : "Clear winner"}
                      </p>
                    </div>
                  </div>
                </div>

                {testResult.rejected_reason && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-[#D97706]">
                    <span className="font-semibold">Guardrail note:</span>{" "}
                    {testResult.rejected_reason}
                  </div>
                )}

                {testResult.answer && (
                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3.5">
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#059669]">
                      Grounded Answer Returned
                    </p>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-800">
                      {testResult.answer}
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Silky Slide-Over Drawer for Create / Edit FAQ */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="faq-drawer-title"
        >
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-950/35 backdrop-blur-[3px] transition-opacity"
            onClick={closeDrawer}
          />

          {/* Drawer Sheet */}
          <div className="drawer-in relative z-10 flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200/90 px-6 py-4">
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#4F46E5]">
                  {editingFaq ? "Update Vector Entry" : "New Vector Entry"}
                </p>
                <h2
                  id="faq-drawer-title"
                  className="font-display text-base font-bold text-slate-900"
                >
                  {editingFaq ? "Edit Vernacular FAQ" : "Add Vernacular FAQ"}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="Close drawer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-slate-50 hover:text-slate-900"
              >
                <kbd className="font-mono text-[10px] text-slate-400">Esc</kbd>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSubmitDrawer(e)}
              className="flex flex-1 flex-col justify-between overflow-y-auto"
            >
              <div className="space-y-5 p-6">
                {/* Locale Picker */}
                <div>
                  <label className="mb-2 block text-xs font-semibold text-slate-800">
                    Vernacular Locale
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {FORM_LOCALES.map((loc) => {
                      const active = formLocale === loc.value;
                      const isVernacular = loc.value !== "en-IN";
                      return (
                        <button
                          key={loc.value}
                          type="button"
                          onClick={() => setFormLocale(loc.value)}
                          className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-left text-xs transition ${
                            active
                              ? isVernacular
                                ? "border-[#EA580C] bg-orange-50/70 text-slate-900 ring-1 ring-[#EA580C]/30"
                                : "border-[#4F46E5] bg-indigo-50/70 text-slate-900 ring-1 ring-[#4F46E5]/30"
                              : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                          }`}
                        >
                          <span className="font-semibold">{loc.script}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {loc.value}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Topic Picker */}
                <div>
                  <label className="mb-2 block text-xs font-semibold text-slate-800">
                    Topic Bucket
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {FORM_TOPICS.map((topic) => {
                      const active = formTopic === topic;
                      return (
                        <button
                          key={topic}
                          type="button"
                          onClick={() => setFormTopic(topic)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold capitalize transition ${
                            active
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-white"
                          }`}
                        >
                          {topic}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Question Input (autofocused) */}
                <div>
                  <label
                    htmlFor="faq-question-input"
                    className="mb-1.5 block text-xs font-semibold text-slate-800"
                  >
                    Customer Question (Vernacular or Code-Mixed)
                  </label>
                  <input
                    id="faq-question-input"
                    ref={questionInputRef}
                    type="text"
                    required
                    value={formQuestion}
                    onChange={(e) => setFormQuestion(e.target.value)}
                    placeholder="e.g., क्या 7 दिन के अंदर प्रोडक्ट रिटर्न हो सकता है?"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>

                {/* Grounded Answer */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="faq-answer-input"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Grounded Merchant Policy Answer
                    </label>
                    <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                      {formAnswer.length} chars
                    </span>
                  </div>
                  <textarea
                    id="faq-answer-input"
                    required
                    rows={5}
                    value={formAnswer}
                    onChange={(e) => setFormAnswer(e.target.value)}
                    placeholder="Write the exact verified policy reply returned when cosine similarity ≥ 0.88…"
                    className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-[#4F46E5] focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>

                {/* Cache Notice */}
                <div className="flex items-start gap-2.5 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 text-[11.5px] text-slate-600">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4F46E5]" />
                  <span>
                    Optimistically updates the studio immediately, re-computes the{" "}
                    <code className="font-mono text-[11px] text-slate-800">pgvector</code>{" "}
                    embedding, and invalidates the 5-minute Valkey cache bucket.
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-slate-200/90 bg-slate-50/70 px-6 py-4">
                <button
                  type="button"
                  onClick={closeDrawer}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingFaq || !formQuestion.trim() || !formAnswer.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 py-2 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(79,70,229,0.28)] transition hover:bg-[#4338CA] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingFaq
                    ? "Saving..."
                    : editingFaq
                      ? "Save FAQ Changes"
                      : "Create FAQ"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
