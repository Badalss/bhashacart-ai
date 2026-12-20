import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  Download,
  Headphones,
  Loader2,
  MapPin,
  MessageSquare,
  Mic,
  MousePointerClick,
  Package,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tag,
  Truck,
  UserCheck,
  X,
} from "lucide-react";
import { useConsoleStore, useUIStore } from "../store";
import type {
  ConversationMessage,
  ConversationThread,
  LocaleCode,
  NavTab,
  SandboxOrder,
} from "../types";
import {
  formatEnumLabel,
  formatINR,
  formatMs,
  formatNumberIN,
  formatRelativeTime,
  formatTimeShort,
  localeDisplay,
} from "../utils/format";

export interface ConversationsOrdersViewProps {
  onNavigate?: (tab: NavTab) => void;
}

type WorkspaceMode = "conversations" | "orders";
type ThreadStatusFilter = "all" | "needs_human" | "ai_handled" | "resolved";
type LocaleFilter = "all" | LocaleCode;
type OrderRiskFilter = "all" | "high" | "medium" | "low" | "cod";

const CANNED_REPLIES: Record<LocaleCode, Array<{ label: string; text: string }>> = {
  "hi-IN": [
    {
      label: "COD कन्फर्म",
      text: "नमस्ते! आपका COD ऑर्डर कन्फर्म हो गया है। आज शाम तक डिस्पैच ट्रैकिंग भेज दी जाएगी।",
    },
    {
      label: "ट्रैकिंग अपडेट",
      text: "हमने कूरियर पार्टनर के साथ आपका शिपमेंट चेक किया है — डिलीवरी अगले 24 घंटे में संभावित है।",
    },
    {
      label: "रिटर्न पिकअप",
      text: "चिंता न करें, आपका रिटर्न पिकअप शेड्यूल कर दिया गया है। कूरियर कॉल करके पिकअप करेगा।",
    },
  ],
  "ta-IN": [
    {
      label: "COD உறுதி",
      text: "வணக்கம்! உங்கள் COD ஆர்டர் உறுதி செய்யப்பட்டது. இன்று மாலைக்குள் dispatch tracking அனுப்புவோம்.",
    },
    {
      label: "டெலிவரி அப்டேட்",
      text: "உங்கள் பார்சல் அருகிலுள்ள டெலிவரி ஹப்பில் உள்ளது. அடுத்த 24 மணி நேரத்தில் டெலிவரி ஆகும்.",
    },
    {
      label: "ரிட்டர்ன் உதவி",
      text: "உங்கள் ரிட்டர்ன் கோரிக்கை பதிவு செய்யப்பட்டது. எங்கள் பிக்கப் ஏஜென்ட் விரைவில் தொடர்பு கொள்வார்.",
    },
  ],
  "bn-IN": [
    {
      label: "COD কনফার্ম",
      text: "নমস্কার! আপনার COD অর্ডার কনফার্ম করা হয়েছে। আজই ডিসপ্যাচ ট্র্যাকিং শেয়ার করা হবে।",
    },
    {
      label: "ডেলিভারি আপডেট",
      text: "আপনার পার্সেল নিকটস্থ ডেলিভারি হাবে পৌঁছেছে। আগামী ২৪ ঘণ্টার মধ্যে ডেলিভারি হবে।",
    },
    {
      label: "রিটার্ন পিকআপ",
      text: "আপনার রিটার্ন পিকআপ শিডিউল করা হয়েছে। কুরিয়ার পার্টনার কল করে সংগ্রহ করে নেবে।",
    },
  ],
  "en-IN": [
    {
      label: "COD Confirmed",
      text: "Hi! Your Cash on Delivery order is confirmed and queued for priority dispatch today.",
    },
    {
      label: "Courier Follow-up",
      text: "We have escalated your shipment with our courier partner and will share the updated ETA shortly.",
    },
    {
      label: "Return Scheduled",
      text: "Your return pickup has been scheduled. Our courier executive will call before arrival.",
    },
  ],
};

const SUGGESTED_ORDER_TAGS = [
  "bhashacart-cod-confirmed",
  "priority-dispatch",
  "address-verified",
  "vip-customer",
  "ndr-followup",
];

function digitsOnly(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

function formatIndianPhone(raw: string | undefined | null): string {
  const d = digitsOnly(raw);
  if (d.length === 12 && d.startsWith("91")) {
    return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  }
  if (d.length === 10) {
    return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
  }
  return raw || "—";
}

function getInitials(name: string): string {
  const parts = (name || "CU").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "CU";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function isOrderCod(order: SandboxOrder): boolean {
  if (typeof order.cod_eligible === "boolean" && order.cod_eligible) {
    return true;
  }
  const gateways = (order.paymentGatewayNames ?? []).join(" ").toLowerCase();
  const fin = (order.displayFinancialStatus ?? "").toUpperCase();
  return (
    gateways.includes("cod") ||
    gateways.includes("cash on delivery") ||
    ((fin === "PENDING" || fin === "AUTHORIZED") && !gateways.includes("prepaid"))
  );
}

function isOrderCodConfirmed(order: SandboxOrder): boolean {
  const tags = (order.tags ?? []).map((t) => t.toLowerCase());
  return tags.some(
    (t) =>
      t === "bhashacart-cod-confirmed" ||
      t === "cod-confirmed" ||
      t === "cod_confirmed"
  );
}

function getOrderRtoScore(order: SandboxOrder): number {
  if (typeof order.rto_risk_score === "number" && Number.isFinite(order.rto_risk_score)) {
    return Math.max(0, Math.min(100, Math.round(order.rto_risk_score)));
  }
  const cod = isOrderCod(order);
  const confirmed = isOrderCodConfirmed(order);
  if (!cod) return 14;
  if (confirmed) return 26;
  return order.total_inr >= 3000 ? 74 : 58;
}

function getOrderRtoLevel(order: SandboxOrder): "high" | "medium" | "low" {
  if (
    order.rto_risk_level === "high" ||
    order.rto_risk_level === "medium" ||
    order.rto_risk_level === "low"
  ) {
    return order.rto_risk_level;
  }
  const score = getOrderRtoScore(order);
  if (score >= 65) return "high";
  if (score >= 35) return "medium";
  return "low";
}

function getOrderItemCount(order: SandboxOrder): number {
  if (typeof order.item_count === "number" && order.item_count > 0) {
    return order.item_count;
  }
  return (order.items ?? []).reduce((sum, item) => sum + Math.max(1, item.quantity ?? 1), 0);
}

function getOrderCustomerName(
  order: SandboxOrder,
  phoneToName: Map<string, string>
): string {
  const rec = order as unknown as Record<string, unknown>;
  if (typeof rec.customer_name === "string" && rec.customer_name.trim()) {
    return rec.customer_name.trim();
  }
  const matched = phoneToName.get(digitsOnly(order.phone));
  if (matched) return matched;
  return "Shopify Customer";
}

function extractDeepLinkId(deepLink: unknown): string {
  if (!deepLink || typeof deepLink !== "object") return "";
  const rec = deepLink as Record<string, unknown>;
  for (const key of ["id", "target", "value", "orderName", "sender"]) {
    const val = rec[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function toLocaleCode(raw: string | undefined): LocaleCode {
  if (raw === "hi-IN" || raw === "ta-IN" || raw === "bn-IN" || raw === "en-IN") {
    return raw;
  }
  return "hi-IN";
}

function LocalePill({ locale }: { locale: string }) {
  const info = localeDisplay(locale);
  const isEnglish = locale === "en-IN";
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold leading-none ${
        isEnglish
          ? "border-indigo-200/80 bg-indigo-50 text-indigo-700"
          : "border-orange-200/80 bg-orange-50 text-[#EA580C]"
      }`}
    >
      {info.script}
    </span>
  );
}

function ThreadStatusBadge({ status }: { status: string }) {
  const s = (status || "").toLowerCase();
  if (s === "needs_human") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200/90 bg-rose-50 px-2 py-0.5 text-[10.5px] font-semibold text-[#E11D48]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#E11D48]" />
        Needs Human
      </span>
    );
  }
  if (s === "ai_handled") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-[#059669]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
        AI Handled
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
      Resolved
    </span>
  );
}

function RtoRiskGauge({
  score,
  level,
  factors,
}: {
  score: number;
  level: "high" | "medium" | "low";
  factors: string[];
}) {
  const barColor =
    level === "high"
      ? "bg-[#E11D48]"
      : level === "medium"
        ? "bg-[#D97706]"
        : "bg-[#059669]";
  const badgeColor =
    level === "high"
      ? "border-rose-200 bg-rose-50 text-[#E11D48]"
      : level === "medium"
        ? "border-amber-200 bg-amber-50 text-[#D97706]"
        : "border-emerald-200 bg-emerald-50 text-[#059669]";

  return (
    <div className="min-w-[136px] space-y-1.5" title={factors.join(" · ")}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs font-bold text-slate-900 tabular-nums">
          {score}
          <span className="text-[10px] font-medium text-slate-400">/100</span>
        </span>
        <span
          className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${badgeColor}`}
        >
          {level}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${Math.max(6, Math.min(100, score))}%` }}
        />
      </div>
      {factors.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {factors.slice(0, 2).map((factor, idx) => (
            <span
              key={idx}
              className="max-w-[165px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600"
            >
              {factor}
            </span>
          ))}
          {factors.length > 2 && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
              +{factors.length - 2}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function ConversationsOrdersView({ onNavigate }: ConversationsOrdersViewProps) {
  const {
    orders,
    conversations,
    pushToast,
    sendAgentReply,
    manualConfirmCod,
    updateOrderTags,
    downloadExport,
    refreshAll,
  } = useConsoleStore();

  const { deepLink, clearDeepLink } = useUIStore();

  const [mode, setMode] = useState<WorkspaceMode>("conversations");

  // --- Mode A: Conversations Inbox State ---
  const [threadSearch, setThreadSearch] = useState("");
  const deferredThreadSearch = useDeferredValue(threadSearch);
  const [statusFilter, setStatusFilter] = useState<ThreadStatusFilter>("all");
  const [localeFilter, setLocaleFilter] = useState<LocaleFilter>("all");
  const [selectedSender, setSelectedSender] = useState<string>("");
  const [replyText, setReplyText] = useState("");
  const [replyLocale, setReplyLocale] = useState<LocaleCode>("hi-IN");
  const [sendingReply, setSendingReply] = useState(false);
  const [optimisticMessages, setOptimisticMessages] = useState<
    Record<string, ConversationMessage[]>
  >({});

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // --- Mode B: Orders & RTO Explorer State ---
  const [orderSearch, setOrderSearch] = useState("");
  const deferredOrderSearch = useDeferredValue(orderSearch);
  const [riskFilter, setRiskFilter] = useState<OrderRiskFilter>("all");
  const [highlightedOrderName, setHighlightedOrderName] = useState<string | null>(null);
  const [inspectingOrderName, setInspectingOrderName] = useState<string | null>(null);
  const [confirmingCodOrder, setConfirmingCodOrder] = useState<string | null>(null);
  const [newTagInput, setNewTagInput] = useState("");
  const [updatingTagsOrder, setUpdatingTagsOrder] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Map customer phone digits -> customer_name from conversations
  const phoneToCustomerName = useMemo(() => {
    const map = new Map<string, string>();
    for (const thread of conversations) {
      const digits = digitsOnly(thread.sender);
      if (digits && thread.customer_name) {
        map.set(digits, thread.customer_name);
      }
    }
    return map;
  }, [conversations]);

  // Honor deepLink from CommandPalette / Handoffs / Overview
  useEffect(() => {
    if (!deepLink) return;
    const targetId = extractDeepLinkId(deepLink);
    if (deepLink.kind === "order") {
      setMode("orders");
      if (targetId) {
        const normalized = targetId.startsWith("#") ? targetId : `#${targetId}`;
        const found = orders.find(
          (o) =>
            o.name.toLowerCase() === normalized.toLowerCase() ||
            o.name.toLowerCase() === targetId.toLowerCase() ||
            o.id === targetId
        );
        const resolvedName = found ? found.name : normalized;
        setHighlightedOrderName(resolvedName);
        setInspectingOrderName(resolvedName);
      }
      clearDeepLink();
    } else if (deepLink.kind === "conversation") {
      setMode("conversations");
      if (targetId) {
        const targetDigits = digitsOnly(targetId);
        const found = conversations.find(
          (c) =>
            c.sender === targetId ||
            (targetDigits && digitsOnly(c.sender) === targetDigits) ||
            c.order_names.some((on) => on.toLowerCase() === targetId.toLowerCase())
        );
        if (found) {
          setSelectedSender(found.sender);
          setReplyLocale(toLocaleCode(found.locale));
        }
      }
      clearDeepLink();
    }
  }, [deepLink, clearDeepLink, orders, conversations]);

  // Auto-select first conversation if none selected
  useEffect(() => {
    if (conversations.length === 0) return;
    const stillExists = conversations.some((c) => c.sender === selectedSender);
    if (!selectedSender || !stillExists) {
      setSelectedSender(conversations[0].sender);
      setReplyLocale(toLocaleCode(conversations[0].locale));
    }
  }, [conversations, selectedSender]);

  // Esc closes Order Inspector Drawer
  useEffect(() => {
    if (!inspectingOrderName) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setInspectingOrderName(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectingOrderName]);

  // Badge counts for Top Switcher
  const conversationAttentionCount = useMemo(
    () =>
      conversations.filter(
        (c) => c.status === "needs_human" || (c.unread_count ?? 0) > 0
      ).length,
    [conversations]
  );

  const highRiskCodCount = useMemo(
    () =>
      orders.filter(
        (o) => getOrderRtoScore(o) >= 65 && isOrderCod(o) && !isOrderCodConfirmed(o)
      ).length,
    [orders]
  );

  // Filtered conversations list
  const filteredConversations = useMemo(() => {
    const q = deferredThreadSearch.trim().toLowerCase();
    return conversations.filter((thread) => {
      if (statusFilter !== "all" && thread.status !== statusFilter) return false;
      if (localeFilter !== "all" && thread.locale !== localeFilter) return false;
      if (!q) return true;
      const haystack = [
        thread.customer_name,
        thread.sender,
        formatIndianPhone(thread.sender),
        thread.last_intent,
        ...(thread.order_names ?? []),
        ...(thread.messages ?? []).map((m) => `${m.body} ${m.transcript ?? ""}`),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [conversations, deferredThreadSearch, statusFilter, localeFilter]);

  const activeThread: ConversationThread | null = useMemo(() => {
    if (!selectedSender) return filteredConversations[0] ?? conversations[0] ?? null;
    return (
      conversations.find((c) => c.sender === selectedSender) ??
      filteredConversations[0] ??
      null
    );
  }, [conversations, filteredConversations, selectedSender]);

  // Merge store messages + any local optimistic messages not yet confirmed in store
  const activeMessages = useMemo(() => {
    if (!activeThread) return [];
    const base = activeThread.messages ?? [];
    const pending = optimisticMessages[activeThread.sender] ?? [];
    if (pending.length === 0) return base;
    const baseBodies = new Set(
      base.slice(-6).map((m) => `${m.direction}:${m.body.trim()}`)
    );
    const dedupedPending = pending.filter(
      (m) => !baseBodies.has(`${m.direction}:${m.body.trim()}`)
    );
    return [...base, ...dedupedPending];
  }, [activeThread, optimisticMessages]);

  // Auto-scroll timeline when active thread or message count changes
  useEffect(() => {
    if (mode !== "conversations") return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeThread?.sender, activeMessages.length, mode]);

  const handleSelectThread = (thread: ConversationThread) => {
    setSelectedSender(thread.sender);
    setReplyLocale(toLocaleCode(thread.locale));
  };

  const handleSendReply = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!activeThread || sendingReply) return;
    const text = replyText.trim();
    if (!text) return;

    const sender = activeThread.sender;
    const optimisticMsg: ConversationMessage = {
      id: `opt-${Date.now()}`,
      direction: "agent",
      channel: "agent",
      locale: replyLocale,
      body: text,
      transcript: null,
      intent: "agent_reply",
      latency_ms: null,
      created_at: new Date().toISOString(),
    };

    setOptimisticMessages((prev) => ({
      ...prev,
      [sender]: [...(prev[sender] ?? []), optimisticMsg],
    }));
    setReplyText("");
    setSendingReply(true);

    try {
      await sendAgentReply(sender, text, replyLocale);
      setOptimisticMessages((prev) => ({
        ...prev,
        [sender]: (prev[sender] ?? []).filter((m) => m.id !== optimisticMsg.id),
      }));
    } catch {
      // Revert optimistic message on error
      setOptimisticMessages((prev) => ({
        ...prev,
        [sender]: (prev[sender] ?? []).filter((m) => m.id !== optimisticMsg.id),
      }));
      setReplyText(text);
    } finally {
      setSendingReply(false);
    }
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSendReply();
    }
  };

  const handleJumpToOrder = (orderName: string) => {
    const normalized = orderName.startsWith("#") ? orderName : `#${orderName}`;
    setMode("orders");
    setRiskFilter("all");
    setOrderSearch("");
    setHighlightedOrderName(normalized);
    setInspectingOrderName(normalized);
  };

  const handleJumpToConversation = (phone: string) => {
    const targetDigits = digitsOnly(phone);
    const match = conversations.find((c) => digitsOnly(c.sender) === targetDigits);
    if (!match) {
      pushToast({
        tone: "info",
        title: "No WhatsApp thread yet",
        description: `No conversation history found for ${formatIndianPhone(phone)}.`,
      });
      return;
    }
    setInspectingOrderName(null);
    setMode("conversations");
    setSelectedSender(match.sender);
    setReplyLocale(toLocaleCode(match.locale));
  };

  // --- Orders KPIs & Filtering ---
  const orderKpis = useMemo(() => {
    let totalGmv = 0;
    let pendingCodCount = 0;
    let pendingCodValue = 0;
    let highRiskCount = 0;
    let codConfirmedCount = 0;
    let totalCodOrders = 0;

    for (const order of orders) {
      totalGmv += order.total_inr || 0;
      const cod = isOrderCod(order);
      const confirmed = isOrderCodConfirmed(order);
      const score = getOrderRtoScore(order);

      if (score >= 65) highRiskCount += 1;
      if (cod) {
        totalCodOrders += 1;
        if (confirmed) {
          codConfirmedCount += 1;
        } else {
          pendingCodCount += 1;
          pendingCodValue += order.total_inr || 0;
        }
      }
    }

    const codRatePct =
      totalCodOrders > 0 ? Math.round((codConfirmedCount / totalCodOrders) * 100) : 0;

    return {
      totalOrders: orders.length,
      totalGmv,
      pendingCodCount,
      pendingCodValue,
      highRiskCount,
      codConfirmedCount,
      totalCodOrders,
      codRatePct,
    };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = deferredOrderSearch.trim().toLowerCase();
    return orders.filter((order) => {
      const level = getOrderRtoLevel(order);
      const cod = isOrderCod(order);
      if (riskFilter === "high" && level !== "high") return false;
      if (riskFilter === "medium" && level !== "medium") return false;
      if (riskFilter === "low" && level !== "low") return false;
      if (riskFilter === "cod" && !cod) return false;
      if (!q) return true;

      const customerName = getOrderCustomerName(order, phoneToCustomerName);
      const city = order.shipping_city ?? order.city ?? "";
      const haystack = [
        order.name,
        customerName,
        order.phone,
        formatIndianPhone(order.phone),
        city,
        order.province ?? "",
        order.displayFulfillmentStatus,
        order.displayFinancialStatus,
        ...(order.tags ?? []),
        ...(order.items ?? []).map((i) => i.title ?? i.name ?? ""),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [orders, deferredOrderSearch, riskFilter, phoneToCustomerName]);

  const inspectingOrder: SandboxOrder | null = useMemo(() => {
    if (!inspectingOrderName) return null;
    return (
      orders.find(
        (o) => o.name.toLowerCase() === inspectingOrderName.toLowerCase()
      ) ?? null
    );
  }, [orders, inspectingOrderName]);

  const handleConfirmCod = async (orderName: string) => {
    setConfirmingCodOrder(orderName);
    try {
      await manualConfirmCod(orderName);
    } catch {
      // Store shows toast
    } finally {
      setConfirmingCodOrder(null);
    }
  };

  const handleAddTag = async (orderName: string, rawTag: string) => {
    const tag = rawTag.trim().toLowerCase().replace(/\s+/g, "-");
    if (!tag) return;
    setUpdatingTagsOrder(orderName);
    try {
      await updateOrderTags(orderName, [tag], undefined);
      setNewTagInput("");
    } catch {
      // Store handles toast
    } finally {
      setUpdatingTagsOrder(null);
    }
  };

  const handleRemoveTag = async (orderName: string, tag: string) => {
    setUpdatingTagsOrder(orderName);
    try {
      await updateOrderTags(orderName, undefined, [tag]);
    } catch {
      // Store handles toast
    } finally {
      setUpdatingTagsOrder(null);
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshAll(false);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Unified Header & Segmented Workspace Switcher */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-200/80 bg-orange-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#EA580C]">
                हिन्दी · தமிழ் · বাংলা · EN
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 tabular-nums">
                {conversations.length} threads · {orders.length} orders
              </span>
            </div>
            <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900">
              Conversations &amp; Orders Operations
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Segmented Mode Switcher */}
            <div
              role="tablist"
              aria-label="Operations Workspace Mode"
              className="inline-flex rounded-xl border border-slate-200/90 bg-slate-100/90 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "conversations"}
                onClick={() => setMode("conversations")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all ${
                  mode === "conversations"
                    ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/70"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 text-indigo-600" />
                <span>Live Conversations</span>
                {conversationAttentionCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#E11D48] px-1.5 font-mono text-[10px] font-bold text-white tabular-nums">
                    {conversationAttentionCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mode === "orders"}
                onClick={() => setMode("orders")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all ${
                  mode === "orders"
                    ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/70"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Package className="h-3.5 w-3.5 text-indigo-600" />
                <span>Orders &amp; RTO Risk Explorer</span>
                {highRiskCodCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 font-mono text-[10px] font-bold text-white tabular-nums">
                    {highRiskCodCount}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60"
              title="Refresh conversations and orders"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-slate-500 ${refreshing ? "animate-spin text-indigo-600" : ""}`}
              />
              <span className="hidden sm:inline">Sync</span>
            </button>

            <button
              type="button"
              onClick={() => void downloadExport("orders")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-indigo-300 hover:text-indigo-700 active:scale-[0.98]"
            >
              <Download className="h-3.5 w-3.5 text-indigo-600" />
              <span>Export Orders CSV</span>
            </button>
          </div>
        </div>
      </section>

      {/* ==================== MODE A: LIVE VERNACULAR CONVERSATIONS INBOX ==================== */}
      {mode === "conversations" && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Pane (35% -> 4/12 cols): Search, Filters, Thread List */}
          <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] lg:col-span-4 lg:h-[720px]">
            {/* Search & Filter Controls */}
            <div className="space-y-3 border-b border-slate-100 p-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={threadSearch}
                  onChange={(e) => setThreadSearch(e.target.value)}
                  placeholder="Search name, phone, order #..."
                  aria-label="Search customer conversations"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              {/* Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "needs_human", label: "Needs Human" },
                    { id: "ai_handled", label: "AI Handled" },
                    { id: "resolved", label: "Resolved" },
                  ] as const
                ).map((item) => {
                  const active = statusFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStatusFilter(item.id)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-all ${
                        active
                          ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                          : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Locale Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: "All Scripts" },
                    { id: "hi-IN", label: "हिन्दी" },
                    { id: "ta-IN", label: "தமிழ்" },
                    { id: "bn-IN", label: "বাংলা" },
                    { id: "en-IN", label: "EN" },
                  ] as const
                ).map((loc) => {
                  const active = localeFilter === loc.id;
                  return (
                    <button
                      key={loc.id}
                      type="button"
                      onClick={() => setLocaleFilter(loc.id)}
                      className={`rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-all ${
                        active
                          ? "border-orange-300 bg-orange-50 text-[#EA580C]"
                          : "border-slate-200/80 bg-slate-50 text-slate-600 hover:border-slate-300"
                      }`}
                    >
                      {loc.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Thread List */}
            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
              {filteredConversations.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 px-5 py-12 text-center">
                  <MessageSquare className="h-8 w-8 text-slate-300" />
                  <p className="text-xs font-semibold text-slate-700">
                    No matching conversations
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Try clearing your search or status filter, or simulate a message in the
                    WhatsApp Sandbox.
                  </p>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate("sandbox")}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
                    >
                      Open WhatsApp Sandbox →
                    </button>
                  )}
                </div>
              ) : (
                filteredConversations.map((thread) => {
                  const isSelected = activeThread?.sender === thread.sender;
                  const lastMsg = thread.messages?.[thread.messages.length - 1];
                  const hasUnread = (thread.unread_count ?? 0) > 0;

                  return (
                    <button
                      key={thread.sender}
                      type="button"
                      onClick={() => handleSelectThread(thread)}
                      className={`flex w-full items-start gap-3 p-3.5 text-left transition-colors ${
                        isSelected
                          ? "bg-indigo-50/70 ring-1 ring-inset ring-indigo-200/70"
                          : "hover:bg-slate-50/90"
                      }`}
                    >
                      {/* Avatar Initials + Unread Dot */}
                      <div className="relative shrink-0">
                        <div
                          className={`flex h-10 w-10 items-center justify-center rounded-full font-display text-xs font-bold ${
                            thread.status === "needs_human"
                              ? "bg-rose-100 text-[#E11D48]"
                              : isSelected
                                ? "bg-[#4F46E5] text-white"
                                : "bg-slate-900 text-white"
                          }`}
                        >
                          {getInitials(thread.customer_name)}
                        </div>
                        {hasUnread && (
                          <span
                            className="absolute -right-0.5 -top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#EA580C] ring-2 ring-white"
                            title={`${thread.unread_count} unread`}
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-slate-900">
                            {thread.customer_name || "Customer"}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                            {formatRelativeTime(thread.updated_at)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10.5px] text-slate-500">
                            {formatIndianPhone(thread.sender)}
                          </span>
                          <LocalePill locale={thread.locale} />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <ThreadStatusBadge status={thread.status} />
                          {(thread.order_names ?? []).slice(0, 2).map((orderName) => (
                            <span
                              key={orderName}
                              className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700"
                            >
                              {orderName}
                            </span>
                          ))}
                          {(thread.order_names?.length ?? 0) > 2 && (
                            <span className="font-mono text-[10px] text-slate-400">
                              +{thread.order_names.length - 2}
                            </span>
                          )}
                        </div>

                        {lastMsg && (
                          <p className="line-clamp-1 text-[11px] text-slate-500">
                            {lastMsg.channel === "voice" ? "🎙 " : ""}
                            {lastMsg.body}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Pane (65% -> 8/12 cols): WhatsApp Thread Timeline + Agent Composer */}
          <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] lg:col-span-8 lg:h-[720px]">
            {!activeThread ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                  <MessageSquare className="h-6 w-6" />
                </div>
                <p className="font-display text-sm font-semibold text-slate-800">
                  Select a customer thread
                </p>
                <p className="max-w-sm text-xs text-slate-500">
                  Choose any vernacular WhatsApp conversation on the left to inspect AI traces,
                  voice transcripts, linked Shopify orders, or reply as Human Ops.
                </p>
              </div>
            ) : (
              <>
                {/* Thread Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-5 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-900 font-display text-xs font-bold text-white">
                      {getInitials(activeThread.customer_name)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate font-display text-sm font-semibold text-slate-900">
                          {activeThread.customer_name}
                        </h2>
                        <LocalePill locale={activeThread.locale} />
                        <ThreadStatusBadge status={activeThread.status} />
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Phone className="h-3 w-3 text-slate-400" />
                          {formatIndianPhone(activeThread.sender)}
                        </span>
                        {activeThread.last_intent && (
                          <span
                            title={activeThread.last_intent}
                            className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700"
                          >
                            {formatEnumLabel(activeThread.last_intent)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Linked Order Quick-Pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(activeThread.order_names ?? []).map((orderName) => (
                      <button
                        key={orderName}
                        type="button"
                        onClick={() => handleJumpToOrder(orderName)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200/80 bg-indigo-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 active:scale-[0.98]"
                        title={`Inspect order ${orderName} in Orders Explorer`}
                      >
                        <Package className="h-3 w-3" />
                        <span>{orderName}</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    ))}
                  </div>
                </div>

                {/* WhatsApp-styled Timeline */}
                <div className="wa-wallpaper flex-1 space-y-3.5 overflow-y-auto px-4 py-5 sm:px-6">
                  {activeMessages.map((msg) => {
                    const isAgent =
                      msg.direction === "agent" ||
                      msg.channel === "agent" ||
                      msg.intent === "agent_reply";
                    const isInbound = msg.direction === "inbound" && !isAgent;
                    const isVoice = msg.channel === "voice";
                    const isButton = msg.channel === "button";
                    const showTranscript = Boolean(msg.transcript && msg.transcript.trim());

                    return (
                      <div
                        key={msg.id}
                        className={`flex ${isInbound ? "justify-start" : "justify-end"}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 shadow-xs sm:max-w-[74%] ${
                            isInbound
                              ? "rounded-tl-sm border border-slate-200/80 bg-white text-slate-900"
                              : isAgent
                                ? "rounded-tr-sm bg-[#4F46E5] text-white shadow-indigo-600/15"
                                : "rounded-tr-sm border border-emerald-200/80 bg-[#DCF8C6] text-slate-900"
                          }`}
                        >
                          {/* Bubble Meta Header */}
                          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                            <div className="flex items-center gap-1.5 font-semibold">
                              {isInbound ? (
                                <span className="text-slate-600">
                                  {activeThread.customer_name}
                                </span>
                              ) : isAgent ? (
                                <span className="inline-flex items-center gap-1 text-indigo-100">
                                  <Headphones className="h-3 w-3" />
                                  Human Ops
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-emerald-800">
                                  <Bot className="h-3 w-3" />
                                  BhashaCart AI
                                </span>
                              )}

                              {isVoice && (
                                <span
                                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium ${
                                    isAgent
                                      ? "bg-white/15 text-white"
                                      : "bg-orange-100 text-orange-800"
                                  }`}
                                >
                                  <Mic className="h-2.5 w-2.5" />
                                  Voice
                                </span>
                              )}

                              {isButton && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-indigo-100/90 px-1.5 py-0.5 font-medium text-indigo-800">
                                  <MousePointerClick className="h-2.5 w-2.5" />
                                  Interactive
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {!isInbound && !isAgent && msg.intent && (
                                <span
                                  title={msg.intent}
                                  className="rounded bg-white/70 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-900"
                                >
                                  {formatEnumLabel(msg.intent)}
                                </span>
                              )}
                              {typeof msg.latency_ms === "number" && (
                                <span className="rounded bg-white/75 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-slate-700 tabular-nums">
                                  {formatMs(msg.latency_ms, 0)}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Body */}
                          <p className="whitespace-pre-wrap text-xs leading-relaxed">
                            {msg.body}
                          </p>

                          {/* Voice Transcript Sub-Block */}
                          {showTranscript && (
                            <div
                              className={`mt-2 rounded-xl border px-2.5 py-1.5 text-[11px] ${
                                isAgent
                                  ? "border-white/20 bg-white/10 text-indigo-50"
                                  : "border-slate-200/80 bg-white/75 text-slate-600"
                              }`}
                            >
                              <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider opacity-75">
                                <Mic className="h-2.5 w-2.5" />
                                Indic Voice Transcript ({localeDisplay(msg.locale).script})
                              </div>
                              <p className="mt-0.5 italic">{msg.transcript}</p>
                            </div>
                          )}

                          {/* Timestamp + Locale Footer */}
                          <div
                            className={`mt-1.5 flex items-center justify-end gap-1.5 font-mono text-[9.5px] tabular-nums ${
                              isAgent ? "text-indigo-200" : "text-slate-500"
                            }`}
                          >
                            <span>{localeDisplay(msg.locale).script}</span>
                            <span>·</span>
                            <span>{formatTimeShort(msg.created_at) || formatRelativeTime(msg.created_at)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {/* Human Agent Reply Composer */}
                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  className="space-y-2.5 border-t border-slate-200/90 bg-white p-3.5 sm:p-4"
                >
                  {/* Locale Selector + Canned Reply Chips */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-slate-500">
                        <Sparkles className="h-3 w-3 text-[#EA580C]" />
                        Quick Reply:
                      </span>
                      {CANNED_REPLIES[replyLocale].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => setReplyText(chip.text)}
                          className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>

                    <select
                      aria-label="Reply language locale"
                      value={replyLocale}
                      onChange={(e) => setReplyLocale(toLocaleCode(e.target.value))}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 outline-none focus:border-indigo-400"
                    >
                      <option value="hi-IN">हिन्दी (hi-IN)</option>
                      <option value="ta-IN">தமிழ் (ta-IN)</option>
                      <option value="bn-IN">বাংলা (bn-IN)</option>
                      <option value="en-IN">English (en-IN)</option>
                    </select>
                  </div>

                  {/* Input + Send */}
                  <div className="flex items-end gap-2.5">
                    <textarea
                      rows={2}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={handleComposerKeyDown}
                      placeholder={`Reply as Human Ops in ${localeDisplay(replyLocale).label}... (Enter to send)`}
                      className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !replyText.trim()}
                      className="inline-flex h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 text-xs font-semibold text-white shadow-xs transition-all hover:bg-[#4338CA] active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
                    >
                      {sendingReply ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>Send</span>
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </section>
      )}

      {/* ==================== MODE B: SHOPIFY ORDERS & RTO RISK EXPLORER ==================== */}
      {mode === "orders" && (
        <div className="space-y-5">
          {/* Top 4 Compact KPI Mini-Cards */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">Total Orders</span>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <Package className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {formatNumberIN(orderKpis.totalOrders)}
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                {formatINR(orderKpis.totalGmv)} gross value
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">Pending COD</span>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-[#D97706]">
                  <Clock className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {formatNumberIN(orderKpis.pendingCodCount)}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#D97706] tabular-nums">
                {formatINR(orderKpis.pendingCodValue)} awaiting consent
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">High RTO Risk</span>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-50 text-[#E11D48]">
                  <ShieldAlert className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-[#E11D48] tabular-nums">
                {formatNumberIN(orderKpis.highRiskCount)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Score ≥ 65 · confirm before dispatch
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">COD Confirmed</span>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-[#059669]">
                  <ShieldCheck className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-[#059669] tabular-nums">
                {formatNumberIN(orderKpis.codConfirmedCount)}
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                {orderKpis.codRatePct}% of {orderKpis.totalCodOrders} COD orders
              </div>
            </div>
          </section>

          {/* Search & Risk Filter Toolbar + Data Table */}
          <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
            <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Search order #, customer, phone, city, tags..."
                  aria-label="Search Shopify orders"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: "All Orders" },
                    { id: "high", label: "High Risk" },
                    { id: "medium", label: "Medium" },
                    { id: "low", label: "Low" },
                    { id: "cod", label: "COD Only" },
                  ] as const
                ).map((pill) => {
                  const active = riskFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setRiskFilter(pill.id)}
                      className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-all ${
                        active
                          ? pill.id === "high"
                            ? "border-rose-300 bg-rose-50 text-[#E11D48]"
                            : "border-indigo-300 bg-indigo-50 text-indigo-700"
                          : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {filteredOrders.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
                <Package className="h-8 w-8 text-slate-300" />
                <p className="text-xs font-semibold text-slate-700">
                  No orders match your filter
                </p>
                <p className="text-[11px] text-slate-500">
                  Adjust the RTO risk filter or search query to see all storefront orders.
                </p>
              </div>
            ) : (
              <>
                {/* Desktop Data Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50/80 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-3">Order</th>
                        <th className="px-4 py-3">Customer &amp; City</th>
                        <th className="px-4 py-3">Total &amp; Payment</th>
                        <th className="px-4 py-3">Fulfillment &amp; Tags</th>
                        <th className="px-4 py-3">RTO Risk Gauge</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredOrders.map((order) => {
                        const cod = isOrderCod(order);
                        const codConfirmed = isOrderCodConfirmed(order);
                        const score = getOrderRtoScore(order);
                        const level = getOrderRtoLevel(order);
                        const factors = order.rto_risk_factors ?? [];
                        const itemCount = getOrderItemCount(order);
                        const customerName = getOrderCustomerName(order, phoneToCustomerName);
                        const city = order.shipping_city ?? order.city ?? "—";
                        const isHighlighted =
                          highlightedOrderName?.toLowerCase() === order.name.toLowerCase();
                        const isConfirming = confirmingCodOrder === order.name;

                        return (
                          <tr
                            key={order.id || order.name}
                            className={`transition-colors hover:bg-slate-50/80 ${
                              isHighlighted ? "bg-indigo-50/50" : ""
                            }`}
                          >
                            {/* Order # + Timestamp + Item Count */}
                            <td className="whitespace-nowrap px-4 py-3.5 align-top">
                              <div className="font-mono text-sm font-bold text-slate-900">
                                {order.name}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {itemCount} {itemCount === 1 ? "item" : "items"} ·{" "}
                                {formatRelativeTime(order.created_at)}
                              </div>
                            </td>

                            {/* Customer + Phone + City */}
                            <td className="px-4 py-3.5 align-top">
                              <div className="font-semibold text-slate-900">{customerName}</div>
                              <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                                {formatIndianPhone(order.phone)}
                              </div>
                              <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <MapPin className="h-3 w-3 text-slate-400" />
                                {city}
                              </div>
                            </td>

                            {/* Total + Payment Badge */}
                            <td className="whitespace-nowrap px-4 py-3.5 align-top">
                              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                                {formatINR(order.total_inr)}
                              </div>
                              <div className="mt-1">
                                {cod ? (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200/90 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-[#D97706]">
                                    COD
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/90 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-[#059669]">
                                    Prepaid
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Fulfillment & Tags */}
                            <td className="max-w-[240px] px-4 py-3.5 align-top">
                              <span
                                title={order.displayFulfillmentStatus || "UNFULFILLED"}
                                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] font-semibold text-slate-700"
                              >
                                {formatEnumLabel(order.displayFulfillmentStatus || "UNFULFILLED")}
                              </span>
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {(order.tags ?? []).map((tag) => {
                                  const isCodTag =
                                    tag.toLowerCase() === "bhashacart-cod-confirmed";
                                  return (
                                    <span
                                      key={tag}
                                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                                        isCodTag
                                          ? "border-emerald-200 bg-emerald-50 text-[#059669]"
                                          : "border-slate-200 bg-white text-slate-600"
                                      }`}
                                    >
                                      {isCodTag && <CheckCircle2 className="h-2.5 w-2.5" />}
                                      {tag}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>

                            {/* RTO Risk Gauge */}
                            <td className="px-4 py-3.5 align-top">
                              <RtoRiskGauge score={score} level={level} factors={factors} />
                            </td>

                            {/* Actions */}
                            <td className="whitespace-nowrap px-4 py-3.5 text-right align-top">
                              <div className="flex flex-col items-end gap-1.5">
                                {cod && !codConfirmed && (
                                  <button
                                    type="button"
                                    onClick={() => void handleConfirmCod(order.name)}
                                    disabled={isConfirming}
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3 py-1.5 text-[11px] font-semibold text-white shadow-xs transition hover:bg-[#4338CA] active:scale-[0.98] disabled:opacity-60"
                                  >
                                    {isConfirming ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="h-3 w-3" />
                                    )}
                                    <span>{isConfirming ? "Confirming..." : "Confirm COD"}</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setHighlightedOrderName(order.name);
                                    setInspectingOrderName(order.name);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700"
                                >
                                  <Tag className="h-3 w-3" />
                                  <span>Inspect / Tags</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Card Fallback */}
                <div className="divide-y divide-slate-100 md:hidden">
                  {filteredOrders.map((order) => {
                    const cod = isOrderCod(order);
                    const codConfirmed = isOrderCodConfirmed(order);
                    const score = getOrderRtoScore(order);
                    const level = getOrderRtoLevel(order);
                    const factors = order.rto_risk_factors ?? [];
                    const customerName = getOrderCustomerName(order, phoneToCustomerName);
                    const city = order.shipping_city ?? order.city ?? "—";
                    const isConfirming = confirmingCodOrder === order.name;

                    return (
                      <div key={order.id || order.name} className="space-y-3 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-bold text-slate-900">
                                {order.name}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  cod
                                    ? "border-amber-200 bg-amber-50 text-[#D97706]"
                                    : "border-emerald-200 bg-emerald-50 text-[#059669]"
                                }`}
                              >
                                {cod ? "COD" : "Prepaid"}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs font-medium text-slate-800">
                              {customerName} · {city}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {formatIndianPhone(order.phone)}
                            </p>
                          </div>
                          <div className="text-right">
                            <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                              {formatINR(order.total_inr)}
                            </div>
                            <div className="text-[10.5px] text-slate-500">
                              {order.displayFulfillmentStatus}
                            </div>
                          </div>
                        </div>

                        <RtoRiskGauge score={score} level={level} factors={factors} />

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {cod && !codConfirmed && (
                            <button
                              type="button"
                              onClick={() => void handleConfirmCod(order.name)}
                              disabled={isConfirming}
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#4F46E5] px-3 py-2 text-xs font-semibold text-white"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Confirm COD
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setInspectingOrderName(order.name)}
                            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                          >
                            <Tag className="h-3.5 w-3.5" />
                            Inspect / Tags
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* ==================== ORDER INSPECTOR & TAGS DRAWER ==================== */}
      {inspectingOrder && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectingOrderName(null);
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-drawer-title"
            className="drawer-in flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl"
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3
                    id="order-drawer-title"
                    className="font-mono text-base font-bold text-slate-900"
                  >
                    Order {inspectingOrder.name}
                  </h3>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                      isOrderCod(inspectingOrder)
                        ? "border-amber-200 bg-amber-50 text-[#D97706]"
                        : "border-emerald-200 bg-emerald-50 text-[#059669]"
                    }`}
                  >
                    {isOrderCod(inspectingOrder) ? "COD" : "Prepaid"}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {inspectingOrder.displayFinancialStatus} ·{" "}
                  {inspectingOrder.displayFulfillmentStatus} ·{" "}
                  {formatRelativeTime(inspectingOrder.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingOrderName(null)}
                aria-label="Close order inspector"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drawer Content */}
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {/* Quick Confirm COD Callout */}
              {isOrderCod(inspectingOrder) && !isOrderCodConfirmed(inspectingOrder) && (
                <div className="rounded-2xl border border-amber-200/90 bg-amber-50/70 p-4">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                    <div className="flex-1 space-y-2">
                      <div className="text-xs font-semibold text-amber-950">
                        Unconfirmed COD Order ({formatINR(inspectingOrder.total_inr)})
                      </div>
                      <p className="text-[11px] leading-relaxed text-amber-800">
                        Tag this order with{" "}
                        <code className="font-mono font-semibold">bhashacart-cod-confirmed</code>{" "}
                        in Shopify to lower RTO risk before courier handoff.
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleConfirmCod(inspectingOrder.name)}
                        disabled={confirmingCodOrder === inspectingOrder.name}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4338CA] disabled:opacity-60"
                      >
                        {confirmingCodOrder === inspectingOrder.name ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>Confirm COD Now</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Customer & Logistics Card */}
              <div className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-slate-50/60 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="h-4 w-4 text-indigo-600" />
                    <span className="text-xs font-semibold text-slate-900">
                      {getOrderCustomerName(inspectingOrder, phoneToCustomerName)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleJumpToConversation(inspectingOrder.phone)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-50"
                  >
                    <MessageSquare className="h-3 w-3" />
                    Open Chat
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                  <div className="flex items-center gap-1.5 font-mono">
                    <Phone className="h-3.5 w-3.5 text-slate-400" />
                    <span>{formatIndianPhone(inspectingOrder.phone)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-slate-400" />
                    <span>
                      {inspectingOrder.shipping_city ?? inspectingOrder.city ?? "—"}
                      {inspectingOrder.province ? `, ${inspectingOrder.province}` : ""}
                    </span>
                  </div>
                </div>

                {inspectingOrder.tracking && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <Truck className="h-3.5 w-3.5 text-indigo-600" />
                      <span className="font-semibold text-slate-800">
                        {inspectingOrder.tracking.company ||
                          inspectingOrder.tracking.carrier ||
                          "Courier"}
                      </span>
                      <span className="font-mono text-slate-500">
                        {inspectingOrder.tracking.number ||
                          inspectingOrder.tracking.tracking_number ||
                          "—"}
                      </span>
                    </div>
                    {inspectingOrder.tracking.status && (
                      <span
                        title={inspectingOrder.tracking.status}
                        className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700"
                      >
                        {formatEnumLabel(inspectingOrder.tracking.status)}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* RTO Risk Breakdown Card */}
              <div className="space-y-3 rounded-2xl border border-slate-200/90 bg-white p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    RTO Risk Intelligence Breakdown
                  </span>
                  {inspectingOrder.recommended_action && (
                    <span
                      title={inspectingOrder.recommended_action}
                      className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-700"
                    >
                      {formatEnumLabel(inspectingOrder.recommended_action)}
                    </span>
                  )}
                </div>

                <RtoRiskGauge
                  score={getOrderRtoScore(inspectingOrder)}
                  level={getOrderRtoLevel(inspectingOrder)}
                  factors={[]}
                />

                {(inspectingOrder.rto_risk_factors?.length ?? 0) > 0 && (
                  <ul className="space-y-1.5 pt-1">
                    {inspectingOrder.rto_risk_factors?.map((factor, idx) => (
                      <li
                        key={idx}
                        className="flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700"
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                        <span>{factor}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Line Items */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Line Items ({getOrderItemCount(inspectingOrder)})
                  </span>
                  <span className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                    Total: {formatINR(inspectingOrder.total_inr)}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/90 bg-white">
                  {(inspectingOrder.items ?? []).map((item, idx) => (
                    <div
                      key={item.id ?? item.line_id ?? idx}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">
                          {item.title ?? item.name ?? `Line Item ${idx + 1}`}
                        </p>
                        {item.line_id && (
                          <p className="truncate font-mono text-[10px] text-slate-400">
                            {item.line_id}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                          ×{item.quantity ?? 1}
                        </span>
                        {typeof item.price_inr === "number" && (
                          <div className="mt-0.5 text-slate-600">
                            {formatINR(item.price_inr)}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Shopify Order Tags Manager */}
              <div className="space-y-3 rounded-2xl border border-slate-200/90 bg-slate-50/60 p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Tag className="h-3.5 w-3.5 text-indigo-600" />
                    Shopify Order Tags
                  </span>
                  {updatingTagsOrder === inspectingOrder.name && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(inspectingOrder.tags ?? []).length === 0 ? (
                    <span className="text-[11px] text-slate-400">No tags attached yet.</span>
                  ) : (
                    (inspectingOrder.tags ?? []).map((tag) => {
                      const isCodTag = tag.toLowerCase() === "bhashacart-cod-confirmed";
                      return (
                        <span
                          key={tag}
                          className={`inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1.5 font-mono text-[11px] font-medium ${
                            isCodTag
                              ? "border-emerald-200 bg-emerald-50 text-[#059669]"
                              : "border-slate-200 bg-white text-slate-700"
                          }`}
                        >
                          <span>{tag}</span>
                          <button
                            type="button"
                            onClick={() => void handleRemoveTag(inspectingOrder.name, tag)}
                            disabled={updatingTagsOrder === inspectingOrder.name}
                            aria-label={`Remove tag ${tag}`}
                            className="rounded-full p-0.5 text-slate-400 transition hover:bg-rose-100 hover:text-rose-600 disabled:opacity-40"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })
                  )}
                </div>

                {/* Add Custom Tag */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddTag(inspectingOrder.name, newTagInput);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    placeholder="Add custom tag (e.g. ndr-verified)..."
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
                  />
                  <button
                    type="submit"
                    disabled={!newTagInput.trim() || updatingTagsOrder === inspectingOrder.name}
                    className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </form>

                {/* Suggested Quick Tags */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Quick add:
                  </span>
                  {SUGGESTED_ORDER_TAGS.filter(
                    (t) => !(inspectingOrder.tags ?? []).includes(t)
                  ).map((suggested) => (
                    <button
                      key={suggested}
                      type="button"
                      onClick={() => void handleAddTag(inspectingOrder.name, suggested)}
                      disabled={updatingTagsOrder === inspectingOrder.name}
                      className="rounded-full border border-dashed border-slate-300 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-600 transition hover:border-indigo-400 hover:text-indigo-700"
                    >
                      + {suggested}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
