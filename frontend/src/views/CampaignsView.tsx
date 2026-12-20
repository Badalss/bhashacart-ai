import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Download,
  FileSpreadsheet,
  IndianRupee,
  Megaphone,
  MessageSquareText,
  PackageCheck,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useConsoleStore } from "../store";
import type { Campaign, CampaignItem, LocaleCode, NavTab, SandboxOrder } from "../types";
import {
  formatEnumLabel,
  formatINR,
  formatNumberIN,
  formatRelativeTime,
} from "../utils/format";

export interface CampaignsViewProps {
  onNavigate?: (tab: NavTab) => void;
}

interface DraftRow {
  id: string;
  order_name: string;
  recipient: string;
  opted_in: boolean;
}

const CAMPAIGN_PRESETS = ["diwali-cod-2026", "pongal-flash-2026"] as const;
const RTO_SAVING_PER_COD_INR = 350;

const INITIAL_ROWS: DraftRow[] = [
  { id: "r1", order_name: "#1043", recipient: "919876543210", opted_in: true },
  { id: "r2", order_name: "#1045", recipient: "919811223344", opted_in: true },
  { id: "r3", order_name: "#1048", recipient: "919822334455", opted_in: false },
];

const INITIAL_CSV =
  "#1049,+919876543210,true\n#1050,919811223344,true\n#1051,+91 98334 45566,false";

const PREVIEW_LOCALES: Array<{
  code: LocaleCode;
  script: string;
  name: string;
  body: (store: string, order: string) => string;
  confirmLabel: string;
  cancelLabel: string;
}> = [
  {
    code: "hi-IN",
    script: "हिन्दी",
    name: "Hindi",
    body: (store, order) =>
      `नमस्ते! ${store} पर आपका Cash on Delivery ऑर्डर ${order} पैकिंग के लिए तैयार है। कृपया डिस्पैच के लिए नीचे कन्फर्म करें।`,
    confirmLabel: "✅ ऑर्डर कन्फर्म करें",
    cancelLabel: "❌ ऑर्डर रद्द करें",
  },
  {
    code: "ta-IN",
    script: "தமிழ்",
    name: "Tamil",
    body: (store, order) =>
      `வணக்கம்! ${store} இல் உங்கள் Cash on Delivery ஆர்டர் ${order} அனுப்பத் தயாராக உள்ளது. கீழே உறுதிப்படுத்தவும்.`,
    confirmLabel: "✅ ஆர்டர் உறுதி செய்",
    cancelLabel: "❌ ரத்து செய்",
  },
  {
    code: "bn-IN",
    script: "বাংলা",
    name: "Bengali",
    body: (store, order) =>
      `নমস্কার! ${store}-এ আপনার Cash on Delivery অর্ডার ${order} ডিসপ্যাচের জন্য প্রস্তুত। অনুগ্রহ করে নিচে কনফার্ম করুন।`,
    confirmLabel: "✅ অর্ডার কনফার্ম করুন",
    cancelLabel: "❌ বাতিল করুন",
  },
  {
    code: "en-IN",
    script: "EN",
    name: "English (IN)",
    body: (store, order) =>
      `Hi! Your Cash on Delivery order ${order} with ${store} is ready for dispatch. Please tap below to confirm delivery.`,
    confirmLabel: "✅ Confirm COD Order",
    cancelLabel: "❌ Cancel Order",
  },
];

function cleanDigits(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

function normalizeOrderName(raw: string): string {
  const trimmed = raw.trim().replace(/^"+|"+$/g, "");
  if (!trimmed) return "";
  return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function isUnconfirmedCodOrder(order: SandboxOrder): boolean {
  const tagsLower = (order.tags ?? []).map((t) => t.toLowerCase());
  const alreadyConfirmed = tagsLower.some(
    (t) =>
      t.includes("cod-confirmed") ||
      t.includes("cod_confirmed") ||
      t.includes("cancelled") ||
      t.includes("canceled")
  );
  if (alreadyConfirmed) return false;

  const gatewaysLower = (order.paymentGatewayNames ?? []).map((g) =>
    g.toLowerCase()
  );
  const financialLower = (order.displayFinancialStatus ?? "").toLowerCase();
  const isCod =
    order.cod_eligible === true ||
    gatewaysLower.some((g) => g.includes("cod") || g.includes("cash")) ||
    financialLower === "pending";

  if (!isCod) return false;
  return cleanDigits(order.phone || "").length >= 10;
}

function isRejectedOrSkippedItem(item: CampaignItem): boolean {
  const st = (item.status || "").toLowerCase();
  return (
    !item.opted_in ||
    st.includes("skip") ||
    st.includes("fail") ||
    st.includes("reject") ||
    st.includes("error") ||
    st.includes("invalid")
  );
}

function StatusPill({ status }: { status: string }) {
  const s = (status || "").toLowerCase();
  let cls = "border-slate-200 bg-slate-50 text-slate-600";
  let dot = "bg-slate-400";

  if (s.includes("confirm") || s.includes("deliver") || s.includes("ok")) {
    cls = "border-emerald-200/80 bg-emerald-50 text-emerald-700";
    dot = "bg-emerald-500";
  } else if (s.includes("sent") || s.includes("queue")) {
    cls = "border-indigo-200/80 bg-indigo-50 text-indigo-700";
    dot = "bg-indigo-500";
  } else if (s.includes("skip") || s.includes("pending")) {
    cls = "border-amber-200/80 bg-amber-50 text-amber-800";
    dot = "bg-amber-500";
  } else if (s.includes("fail") || s.includes("error") || s.includes("reject")) {
    cls = "border-red-200/80 bg-red-50 text-red-700";
    dot = "bg-red-500";
  }

  return (
    <span
      title={status}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      <span>{formatEnumLabel(status)}</span>
    </span>
  );
}

export function CampaignsView({ onNavigate: _onNavigate }: CampaignsViewProps = {}) {
  const {
    campaigns,
    orders,
    activeStore,
    hydrated,
    demoMode,
    launchCampaignBatch,
    downloadExport,
    pushToast,
  } = useConsoleStore();

  const [campaignId, setCampaignId] = useState<string>(() =>
    hydrated && demoMode ? CAMPAIGN_PRESETS[0] : ""
  );
  const [inputMode, setInputMode] = useState<"builder" | "csv">("builder");
  const [rows, setRows] = useState<DraftRow[]>(() =>
    hydrated && demoMode ? INITIAL_ROWS : []
  );
  const [csvText, setCsvText] = useState<string>(() =>
    hydrated && demoMode ? INITIAL_CSV : ""
  );
  const [csvDefaultOptIn, setCsvDefaultOptIn] = useState<boolean>(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [previewLocale, setPreviewLocale] = useState<LocaleCode>("hi-IN");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const initializedExpandRef = useRef(false);
  const userEditedRef = useRef(false);
  const seededDemoRef = useRef(hydrated && demoMode);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const launcherRef = useRef<HTMLElement | null>(null);

  // Seed sample Diwali rows ONLY in Demo Mode once hydrated; keep Live Mode blank
  useEffect(() => {
    if (!hydrated || userEditedRef.current) return;
    if (demoMode && !seededDemoRef.current) {
      seededDemoRef.current = true;
      setCampaignId(CAMPAIGN_PRESETS[0]);
      setRows(INITIAL_ROWS);
      setCsvText(INITIAL_CSV);
    } else if (!demoMode) {
      seededDemoRef.current = false;
      setCampaignId("");
      setRows([]);
      setCsvText("");
    }
  }, [hydrated, demoMode]);

  // Key initial expand state strictly by campaign.campaign_id (never array index)
  useEffect(() => {
    if (!initializedExpandRef.current && campaigns.length > 0) {
      initializedExpandRef.current = true;
      const firstId = campaigns[0].campaign_id;
      setExpandedIds((prev) =>
        firstId in prev ? prev : { ...prev, [firstId]: true }
      );
    }
  }, [campaigns]);

  const pendingCodOrders = useMemo(
    () => (orders ?? []).filter(isUnconfirmedCodOrder),
    [orders]
  );

  const summary = useMemo(() => {
    const totalConfirmed = campaigns.reduce((acc, c) => acc + c.confirmed, 0);
    const totalOrders = campaigns.reduce((acc, c) => acc + c.total, 0);
    return {
      totalConfirmed,
      totalOrders,
      totalRtoSaved: totalConfirmed * RTO_SAVING_PER_COD_INR,
    };
  }, [campaigns]);

  const optedInCount = useMemo(
    () => rows.filter((r) => r.opted_in).length,
    [rows]
  );

  const isExpanded = (id: string): boolean => Boolean(expandedIds[id]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const addRow = () => {
    userEditedRef.current = true;
    setRows((prev) => [
      ...prev,
      {
        id: `row-${Date.now()}-${prev.length}`,
        order_name: demoMode ? `#${1050 + prev.length}` : "",
        recipient: demoMode ? "9198" : "",
        opted_in: false,
      },
    ]);
  };

  const removeRow = (id: string) => {
    userEditedRef.current = true;
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const updateRow = (id: string, patch: Partial<DraftRow>) => {
    userEditedRef.current = true;
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        if (patch.recipient !== undefined) {
          next.recipient = patch.recipient.replace(/^\+/, "");
        }
        return next;
      })
    );
  };

  const parseRawCsv = (raw: string, sourceLabel: string): boolean => {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      pushToast({
        tone: "warning",
        title: "CSV input is empty",
        description: "Paste rows or upload a .csv file exported from Shopify.",
      });
      return false;
    }

    let orderIdx = 0;
    let phoneIdx = 1;
    let optInIdx = 2;
    let startLine = 0;

    const firstParts = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
    const looksLikeHeader = firstParts.some(
      (h) =>
        h.includes("order") ||
        h === "name" ||
        h.includes("phone") ||
        h.includes("recipient")
    );

    if (looksLikeHeader) {
      startLine = 1;
      const foundOrder = firstParts.findIndex(
        (h) => h === "order_name" || h === "name" || h.includes("order")
      );
      const foundPhone = firstParts.findIndex(
        (h) =>
          h === "recipient" ||
          h === "phone" ||
          h.includes("shipping phone") ||
          h.includes("billing phone") ||
          h.includes("phone")
      );
      const foundOpt = firstParts.findIndex(
        (h) =>
          h === "opted_in" ||
          h.includes("opt") ||
          h.includes("consent") ||
          h.includes("accepts")
      );
      if (foundOrder >= 0) orderIdx = foundOrder;
      if (foundPhone >= 0) phoneIdx = foundPhone;
      optInIdx = foundOpt >= 0 ? foundOpt : -1;
    }

    const parsed: DraftRow[] = [];
    const seen = new Set<string>();

    for (let i = startLine; i < lines.length; i++) {
      const parts = splitCsvLine(lines[i]);
      if (parts.length < 2) continue;

      const orderName = normalizeOrderName(parts[orderIdx] ?? "");
      const recipient = cleanDigits(parts[phoneIdx] ?? "");
      if (!orderName || recipient.length < 10) continue;

      const dedupeKey = `${orderName}:${recipient}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const optToken =
        optInIdx >= 0 ? (parts[optInIdx] ?? "").trim().toLowerCase() : "";
      const optedIn =
        optToken === "false" || optToken === "0" || optToken === "no"
          ? false
          : optToken === "true" || optToken === "1" || optToken === "yes"
            ? true
            : csvDefaultOptIn;

      parsed.push({
        id: `csv-${Date.now()}-${i}`,
        order_name: orderName,
        recipient,
        opted_in: optedIn,
      });
    }

    if (parsed.length === 0) {
      pushToast({
        tone: "warning",
        title: "No valid CSV rows found",
        description:
          "Ensure each row has an order number and a 10+ digit phone number.",
      });
      return false;
    }

    setRows(parsed);
    userEditedRef.current = true;
    setInputMode("builder");
    pushToast({
      tone: "info",
      title: `Loaded ${parsed.length} orders from ${sourceLabel}`,
      description: "Stripped + prefixes and normalized WhatsApp digits.",
    });
    return true;
  };

  const parseCsvIntoRows = () => {
    parseRawCsv(csvText, "CSV");
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setUploadedFileName(file.name);
      setCsvText(text);
      parseRawCsv(text, file.name);
    } catch {
      pushToast({
        tone: "error",
        title: "Could not read CSV file",
        description: "Verify the file is a valid UTF-8 .csv export.",
      });
    } finally {
      e.target.value = "";
    }
  };

  const handleImportPendingCodOrders = () => {
    if (pendingCodOrders.length === 0) {
      pushToast({
        tone: "info",
        title: "No pending COD orders to import",
        description: "All COD orders in the active store are already confirmed.",
      });
      return;
    }

    const imported: DraftRow[] = pendingCodOrders.map((order, idx) => ({
      id: `cod-${order.id || order.name}-${Date.now()}-${idx}`,
      order_name: normalizeOrderName(order.name),
      recipient: cleanDigits(order.phone),
      opted_in: true,
    }));

    userEditedRef.current = true;
    setRows(imported);
    setInputMode("builder");
    pushToast({
      tone: "success",
      title: `Imported ${imported.length} pending COD ${imported.length === 1 ? "order" : "orders"}`,
      description: "Loaded unconfirmed COD orders directly from Shopify sync.",
    });
  };

  const handleRetryRejected = (camp: Campaign) => {
    const retryItems = (camp.items ?? []).filter(isRejectedOrSkippedItem);
    if (retryItems.length === 0) return;

    const retryRows: DraftRow[] = retryItems.map((item, idx) => ({
      id: `retry-${camp.campaign_id}-${idx}-${Date.now()}`,
      order_name: normalizeOrderName(item.order_name),
      recipient: cleanDigits(item.recipient),
      opted_in: true,
    }));

    const baseId = camp.campaign_id.replace(/-retry(-\d+)?$/, "").slice(0, 56);
    userEditedRef.current = true;
    setCampaignId(`${baseId}-retry`);
    setRows(retryRows);
    setInputMode("builder");
    launcherRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    pushToast({
      tone: "info",
      title: `Loaded ${retryRows.length} skipped/rejected ${retryRows.length === 1 ? "row" : "rows"}`,
      description:
        "Verify WhatsApp opt-in consent and phone digits before re-dispatching.",
    });
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedId = campaignId.trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(cleanedId)) {
      pushToast({
        tone: "warning",
        title: "Invalid Campaign ID",
        description: "Use letters, numbers, hyphens, or underscores (1-64 chars).",
      });
      return;
    }

    const items = rows
      .map((r) => ({
        order_name: normalizeOrderName(r.order_name),
        recipient: cleanDigits(r.recipient),
        opted_in: r.opted_in,
      }))
      .filter((item) => item.order_name && item.recipient.length >= 10);

    if (items.length === 0) {
      pushToast({
        tone: "warning",
        title: "Add at least one valid order row",
        description: "Each row needs an order number and a valid WhatsApp digit number.",
      });
      return;
    }

    setSubmitting(true);
    try {
      await launchCampaignBatch({ campaign_id: cleanedId, items });
      setExpandedIds((prev) => ({ ...prev, [cleanedId]: true }));
    } catch {
      // Store surfaces error toast cleanly
    } finally {
      setSubmitting(false);
    }
  };

  const templateName =
    (typeof activeStore?.cod_template === "string" &&
      activeStore.cod_template.trim()) ||
    "cod_confirmation_v2";
  const storePreviewName =
    activeStore?.display_name ??
    activeStore?.name ??
    "Kaveri Looms & Botanics";
  const previewOrderName =
    normalizeOrderName(rows[0]?.order_name ?? "#1043") || "#1043";
  const activePreviewLocale =
    PREVIEW_LOCALES.find((l) => l.code === previewLocale) ?? PREVIEW_LOCALES[0];

  return (
    <div className="space-y-6">
      {/* Compact Header & Aggregate Savings Strip */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-200/80 bg-orange-50 px-2.5 py-0.5 text-[11px] font-semibold text-orange-700">
                <Sparkles className="h-3 w-3" />
                Diwali &amp; Festive RTO Engine
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600">
                bulk_cod_verification · 2 workers
              </span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Bulk COD Verification Campaigns
            </h1>
            <p className="text-xs text-slate-500">
              Dispatch WhatsApp interactive COD confirmations in Hindi, Tamil &amp;
              Bengali without impacting live chat SLA.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 py-2">
              <div className="text-[10.5px] font-medium text-slate-500">
                COD Confirmed
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                {formatNumberIN(summary.totalConfirmed)}{" "}
                <span className="text-[11px] font-medium text-slate-400">
                  / {formatNumberIN(summary.totalOrders)}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2">
              <div className="flex items-center gap-1 text-[10.5px] font-medium text-emerald-700">
                <IndianRupee className="h-3 w-3" />
                Est. RTO Saved (₹350/COD)
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-emerald-800 tabular-nums">
                {formatINR(summary.totalRtoSaved)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void downloadExport("campaigns")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700"
            >
              <Download className="h-3.5 w-3.5" />
              Export Campaigns CSV
            </button>
          </div>
        </div>
      </section>

      {/* Main Split: Left Campaign Launcher + Template Preview | Right Campaign History */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* LEFT COLUMN */}
        <div className="space-y-5 xl:col-span-5">
          {/* Diwali / Bulk COD Campaign Launcher */}
          <section
            ref={launcherRef}
            className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <Megaphone className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Diwali / Bulk COD Launcher
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Interactive template dispatch queue
                  </p>
                </div>
              </div>

              {/* Quick Builder | CSV Import Segmented Toggle */}
              <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setInputMode("builder")}
                  className={`rounded-lg px-2.5 py-1 transition-all ${
                    inputMode === "builder"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Quick Builder
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode("csv")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-all ${
                    inputMode === "csv"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  CSV / Upload
                </button>
              </div>
            </div>

            <form onSubmit={(e) => void handleDispatch(e)} className="mt-4 space-y-4">
              {/* Campaign ID + Preset Chips */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="campaign-id-input"
                    className="text-xs font-semibold text-slate-800"
                  >
                    Campaign ID
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {CAMPAIGN_PRESETS.map((preset) => {
                      const active = campaignId === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => { userEditedRef.current = true; setCampaignId(preset); }}
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-all ${
                            active
                              ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                              : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:text-slate-900"
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <input
                  id="campaign-id-input"
                  type="text"
                  value={campaignId}
                  onChange={(e) => { userEditedRef.current = true; setCampaignId(e.target.value); }}
                  placeholder="diwali-cod-2026"
                  required
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              {/* Explicit Opt-In Consent Guardrail Banner */}
              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3 text-xs">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-emerald-900">
                    Explicit WhatsApp Opt-In Consent Guardrail
                  </div>
                  <p className="text-[11px] leading-relaxed text-emerald-800/90">
                    <strong className="font-mono tabular-nums">
                      {optedInCount}/{rows.length}
                    </strong>{" "}
                    eligible for dispatch ·{" "}
                    <strong className="font-mono text-amber-800 tabular-nums">
                      {rows.length - optedInCount}
                    </strong>{" "}
                    non-opted-in will be automatically skipped before Meta API send.
                  </p>
                </div>
              </div>

              {inputMode === "builder" ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleImportPendingCodOrders}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200/90 bg-indigo-50/70 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100/80"
                    >
                      <PackageCheck className="h-3.5 w-3.5" />
                      Import Pending COD Orders
                      <span className="rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-700 tabular-nums">
                        {pendingCodOrders.length}
                      </span>
                    </button>
                    <span className="font-mono text-[10.5px] text-slate-400">
                      Auto-strips + &amp; spaces
                    </span>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-slate-200/90">
                    <div className="grid grid-cols-12 gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-2 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                      <span className="col-span-3">Order</span>
                      <span className="col-span-5">WhatsApp Digits</span>
                      <span className="col-span-3">Consent</span>
                      <span className="col-span-1 text-right" />
                    </div>

                    <div className="max-h-[260px] divide-y divide-slate-100 overflow-y-auto bg-white">
                      {rows.length === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-slate-500">
                          No orders queued yet. Import pending COD orders, add a row, or upload a CSV with explicit opt-in consent.
                        </div>
                      ) : rows.map((row) => (
                        <div
                          key={row.id}
                          className="grid grid-cols-12 items-center gap-2 px-3 py-2"
                        >
                          <input
                            type="text"
                            value={row.order_name}
                            onChange={(e) =>
                              updateRow(row.id, { order_name: e.target.value })
                            }
                            placeholder="#1043"
                            aria-label="Order name"
                            className="col-span-3 rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white"
                          />
                          <input
                            type="text"
                            value={row.recipient}
                            onChange={(e) =>
                              updateRow(row.id, { recipient: e.target.value })
                            }
                            onBlur={(e) =>
                              updateRow(row.id, {
                                recipient: cleanDigits(e.target.value),
                              })
                            }
                            placeholder="919876543210"
                            aria-label="Recipient phone digits"
                            className="col-span-5 rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white"
                          />
                          <div className="col-span-3">
                            <button
                              type="button"
                              onClick={() =>
                                updateRow(row.id, { opted_in: !row.opted_in })
                              }
                              className={`inline-flex w-full items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-all ${
                                row.opted_in
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70"
                                  : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100/70"
                              }`}
                            >
                              {row.opted_in ? "Opted In" : "Skip"}
                            </button>
                          </div>
                          <div className="col-span-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => removeRow(row.id)}
                              aria-label="Remove order row"
                              className="rounded-lg p-1 text-slate-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={addRow}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-400 hover:bg-indigo-50/40 hover:text-indigo-700"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Order Row
                    </button>
                    <span className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                      {rows.length} {rows.length === 1 ? "row" : "rows"} queued
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/60 p-3.5">
                  {/* Shopify CSV File Upload */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-indigo-200 bg-white px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800">
                        Upload Shopify Orders CSV
                      </p>
                      <p className="truncate text-[11px] text-slate-500">
                        {uploadedFileName
                          ? `Loaded: ${uploadedFileName}`
                          : "Supports Shopify exports (Name, Phone) or order_name,recipient,opted_in"}
                      </p>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => void handleCsvFileChange(e)}
                      className="sr-only"
                      id="cod-csv-file-input"
                    />
                    <label
                      htmlFor="cod-csv-file-input"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Choose .csv File
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-slate-700">
                      order_name,recipient,opted_in
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600">
                      <input
                        type="checkbox"
                        checked={csvDefaultOptIn}
                        onChange={(e) => setCsvDefaultOptIn(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-indigo-600"
                      />
                      Default opted-in
                    </label>
                  </div>
                  <textarea
                    rows={5}
                    value={csvText}
                    onChange={(e) => { userEditedRef.current = true; setCsvText(e.target.value); }}
                    className="w-full rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
                  />
                  <button
                    type="button"
                    onClick={parseCsvIntoRows}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition hover:border-indigo-300 hover:text-indigo-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    Parse CSV into Quick Builder
                  </button>
                </div>
              )}

              <div className="border-t border-slate-100 pt-4">
                <button
                  type="submit"
                  disabled={submitting || rows.length === 0}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#4F46E5] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-all hover:bg-[#4338CA] active:scale-[0.99] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting
                    ? "Dispatching to Bulk Queue..."
                    : `Dispatch to Bulk Queue (${rows.length} orders)`}
                </button>
              </div>
            </form>
          </section>

          {/* Template & Locale Preview Card */}
          <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-[#075E54]">
                  <MessageSquareText className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-xs font-semibold text-slate-900">
                    Template &amp; Locale Preview
                  </h2>
                  <p className="font-mono text-[10.5px] text-slate-500">
                    template: {templateName}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {PREVIEW_LOCALES.map((loc) => {
                  const active = previewLocale === loc.code;
                  return (
                    <button
                      key={loc.code}
                      type="button"
                      onClick={() => setPreviewLocale(loc.code)}
                      className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                        active
                          ? loc.code === "en-IN"
                            ? "border-indigo-500 bg-indigo-600 text-white"
                            : "border-orange-500 bg-orange-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300"
                      }`}
                    >
                      {loc.script}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="wa-wallpaper mt-3.5 rounded-xl border border-slate-200/80 p-3.5">
              <div className="max-w-[92%] overflow-hidden rounded-2xl rounded-tl-sm bg-white shadow-xs">
                <div className="px-3.5 py-2.5">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold text-[#075E54]">
                      {storePreviewName}
                    </span>
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-700">
                      {activePreviewLocale.code}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-800">
                    {activePreviewLocale.body(storePreviewName, previewOrderName)}
                  </p>
                  <p className="mt-1.5 text-right font-mono text-[9.5px] text-slate-400">
                    Meta Approved Utility Template
                  </p>
                </div>
                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  <div className="px-3 py-2 text-center text-[11px] font-semibold text-[#075E54]">
                    {activePreviewLocale.confirmLabel}
                  </div>
                  <div className="px-3 py-2 text-center text-[11px] font-semibold text-slate-600">
                    {activePreviewLocale.cancelLabel}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Campaign History Cards */}
        <section className="space-y-4 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <h2 className="text-sm font-semibold text-slate-900">
              Campaign History{" "}
              <span className="ml-1 rounded-full bg-slate-200/80 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-700">
                {campaigns.length}
              </span>
            </h2>
            <span className="text-xs text-slate-500">
              Expand any campaign to inspect per-order delivery &amp; confirmation
            </span>
          </div>

          {!hydrated && campaigns.length === 0 ? (
            <div className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center text-xs text-slate-500 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              Syncing COD campaigns...
            </div>
          ) : campaigns.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Megaphone className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-slate-900">
                No COD campaigns dispatched yet
              </h3>
              <p className="mt-1 max-w-sm text-xs text-slate-500">
                Use the Diwali / Bulk COD Launcher on the left to queue WhatsApp
                interactive COD confirmations.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {campaigns.map((camp) => {
                const total = Math.max(camp.total, 1);
                const confirmedPct = Math.round((camp.confirmed / total) * 100);
                const sentOnly = Math.max(0, camp.sent - camp.confirmed);
                const sentOnlyPct = Math.round((sentOnly / total) * 100);
                const skippedPct = Math.round((camp.skipped / total) * 100);
                const rtoSavedInr = camp.confirmed * RTO_SAVING_PER_COD_INR;
                const open = isExpanded(camp.campaign_id);
                const rejectedItems = (camp.items ?? []).filter(
                  isRejectedOrSkippedItem
                );

                return (
                  <div
                    key={camp.campaign_id}
                    className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition-colors hover:border-slate-300/90"
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(camp.campaign_id)}
                      aria-expanded={open}
                      className="flex w-full flex-col gap-3.5 p-5 text-left transition-colors hover:bg-slate-50/50"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-slate-900">
                              {camp.campaign_id}
                            </span>
                            <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-700">
                              {formatNumberIN(camp.total)} orders
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-emerald-700">
                              <IndianRupee className="h-3 w-3" />
                              {formatINR(rtoSavedInr)} RTO saved
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            Dispatched {formatRelativeTime(camp.created_at)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-emerald-700">
                            {camp.confirmed} confirmed
                          </span>
                          <span className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-indigo-700">
                            {camp.sent} sent
                          </span>
                          <span className="rounded-full border border-amber-200/80 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-amber-800">
                            {camp.skipped} skipped
                          </span>
                          <ChevronDown
                            className={`ml-1 h-4 w-4 text-slate-400 transition-transform duration-200 ${
                              open ? "rotate-180 text-slate-700" : ""
                            }`}
                          />
                        </div>
                      </div>

                      {/* Proportional Progress Bar */}
                      <div className="w-full space-y-2">
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                          {confirmedPct > 0 && (
                            <div
                              className="bg-[#059669] transition-all duration-300"
                              style={{ width: `${confirmedPct}%` }}
                              title={`Confirmed: ${camp.confirmed}`}
                            />
                          )}
                          {sentOnlyPct > 0 && (
                            <div
                              className="bg-[#4F46E5] transition-all duration-300"
                              style={{ width: `${sentOnlyPct}%` }}
                              title={`Sent awaiting reply: ${sentOnly}`}
                            />
                          )}
                          {skippedPct > 0 && (
                            <div
                              className="bg-[#EA580C]/80 transition-all duration-300"
                              style={{ width: `${skippedPct}%` }}
                              title={`Skipped (no opt-in): ${camp.skipped}`}
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
                          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                            <span className="h-2 w-2 rounded-full bg-[#059669]" />
                            Confirmed {confirmedPct}%
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                            <span className="h-2 w-2 rounded-full bg-[#4F46E5]" />
                            Awaiting Reply {sentOnlyPct}%
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                            <span className="h-2 w-2 rounded-full bg-[#EA580C]/80" />
                            Skipped {skippedPct}%
                          </span>
                        </div>
                      </div>
                    </button>

                    {/* Retry Rejected Action Strip when any rows failed/skipped */}
                    {rejectedItems.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-100 bg-amber-50/50 px-5 py-2.5 text-xs">
                        <span className="text-[11.5px] font-medium text-amber-900">
                          <strong className="font-mono tabular-nums">
                            {rejectedItems.length}
                          </strong>{" "}
                          {rejectedItems.length === 1 ? "order" : "orders"} skipped
                          or rejected due to opt-in / validation checks.
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRetryRejected(camp)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 shadow-2xs transition hover:bg-amber-100/70"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry Rejected ({rejectedItems.length})
                        </button>
                      </div>
                    )}

                    {/* Smoothly Expandable Per-Order Status Table */}
                    <div
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                        open
                          ? "grid-rows-[1fr] opacity-100"
                          : "grid-rows-[0fr] opacity-0"
                      }`}
                    >
                      <div className="overflow-hidden">
                        <div className="border-t border-slate-100 bg-slate-50/40">
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[500px] border-collapse text-left text-xs">
                              <thead>
                                <tr className="border-b border-slate-100 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                                  <th className="px-5 py-2.5">Order</th>
                                  <th className="px-4 py-2.5">Recipient</th>
                                  <th className="px-4 py-2.5">Consent</th>
                                  <th className="px-4 py-2.5">Status</th>
                                  <th className="px-5 py-2.5 text-right">
                                    Updated
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 bg-white">
                                {(camp.items ?? []).map((item, itemIdx) => (
                                  <tr
                                    key={`${item.order_name}-${item.recipient}-${itemIdx}`}
                                    className="transition-colors hover:bg-slate-50/70"
                                  >
                                    <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">
                                      {item.order_name}
                                    </td>
                                    <td className="px-4 py-2.5 font-mono text-slate-600 tabular-nums">
                                      {item.recipient}
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span
                                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                                          item.opted_in
                                            ? "border-emerald-200/80 bg-emerald-50 text-emerald-700"
                                            : "border-amber-200/80 bg-amber-50 text-amber-800"
                                        }`}
                                      >
                                        {item.opted_in ? "Opted In" : "No Opt-In"}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <StatusPill status={item.status} />
                                    </td>
                                    <td className="px-5 py-2.5 text-right font-mono text-[11px] text-slate-500 tabular-nums">
                                      {formatRelativeTime(item.updated_at)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
