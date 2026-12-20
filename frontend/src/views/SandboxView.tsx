import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  BookOpen,
  Check,
  CheckCheck,
  Code2,
  Copy,
  Mic,
  Package,
  Phone,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Tag,
  Truck,
  UserCheck,
  Volume2,
  Wifi,
  Zap,
} from "lucide-react";
import { useConsoleStore } from "../store";
import type {
  LocaleCode,
  NavTab,
  OutboundButton,
  OutboundMessage,
  PipelineTrace,
  SandboxTurnResponse,
} from "../types";
import {
  formatAudioDuration,
  formatINR,
  formatMs,
  formatTimeShort,
  localeDisplay,
} from "../utils/format";

export interface SandboxViewProps {
  onNavigate?: (tab: NavTab) => void;
}

interface ChatBubble {
  id: string;
  direction: "customer" | "bot";
  timestamp: string;
  text?: string;
  voice?: {
    transcript: string;
    locale: string;
    confidence?: number | null;
    durationMs?: number | null;
  };
  buttonClicked?: {
    id: string;
    title: string;
  };
  outbound?: OutboundMessage;
  eventId?: string;
}

interface TestScenario {
  id: string;
  label: string;
  scriptTag: string;
  isIndic: boolean;
  mode: "text" | "voice";
  text: string;
  locale?: LocaleCode;
  confidence?: number;
  hint: string;
  forceSender?: string;
}

const CUSTOMERS = [
  {
    digits: "919876543210",
    label: "Priya Sharma (+91 98765 43210)",
    shortName: "Priya Sharma",
    ordersHint: "#1042–#1046",
  },
  {
    digits: "919811122233",
    label: "Vikram Rao (+91 98111 22233)",
    shortName: "Vikram Rao",
    ordersHint: "#1047",
  },
] as const;

const TEST_SCENARIOS: TestScenario[] = [
  {
    id: "hinglish_track",
    label: "Hinglish Track",
    scriptTag: "हिन्दी",
    isIndic: true,
    mode: "text",
    text: "Bhai mera order #1042 2 din se kahan hai?",
    hint: "Live Shopify tracking lookup + Hinglish reply",
    forceSender: "919876543210",
  },
  {
    id: "tamil_cod",
    label: "Tamil COD",
    scriptTag: "தமிழ்",
    isIndic: true,
    mode: "text",
    text: "En order #1043 COD confirm pannunga",
    hint: "Interactive WhatsApp COD confirmation buttons",
    forceSender: "919876543210",
  },
  {
    id: "bengali_return",
    label: "Bengali Return",
    scriptTag: "বাংলা",
    isIndic: true,
    mode: "text",
    text: "আমার অর্ডার #1044 রিটার্ন করতে চাই",
    hint: "Return initiation with line-item safety",
    forceSender: "919876543210",
  },
  {
    id: "hindi_voice",
    label: "Hindi Voice Note",
    scriptTag: "Voice 0.94",
    isIndic: true,
    mode: "voice",
    text: "मेरा ऑर्डर #1042 कहाँ है?",
    locale: "hi-IN",
    confidence: 0.94,
    hint: "Sarvam ASR → Gemini → Bulbul TTS reply",
    forceSender: "919876543210",
  },
  {
    id: "low_conf_voice",
    label: "Low-Conf Voice",
    scriptTag: "Conf 0.58",
    isIndic: false,
    mode: "voice",
    text: "कुछ समझ नहीं",
    locale: "hi-IN",
    confidence: 0.58,
    hint: "< 0.80 triggers ASR clarification guardrail",
    forceSender: "919876543210",
  },
  {
    id: "policy_faq",
    label: "Policy FAQ",
    scriptTag: "pgvector",
    isIndic: false,
    mode: "text",
    text: "Return policy kya hai?",
    hint: "Semantic FAQ lookup + Valkey cache",
  },
  {
    id: "ownership_block",
    label: "Ownership Block",
    scriptTag: "Guardrail",
    isIndic: false,
    mode: "text",
    text: "Track order #1047",
    hint: "Cross-customer phone mismatch blocked",
    forceSender: "919876543210",
  },
];

const WAVEFORM_BARS = [
  32, 64, 92, 46, 80, 100, 58, 38, 76, 94, 50, 72, 42, 86, 62, 36, 74, 48,
];

function WaveformGraphic({
  active = false,
  tone = "wa",
}: {
  active?: boolean;
  tone?: "wa" | "slate";
}) {
  return (
    <div className="flex h-5 items-center gap-[2px]" aria-hidden="true">
      {WAVEFORM_BARS.map((height, idx) => (
        <span
          key={idx}
          className={`w-[2.5px] rounded-full transition-all duration-300 ${
            active
              ? "animate-pulse bg-[#075E54]"
              : tone === "wa"
                ? "bg-[#075E54]/45"
                : "bg-slate-400/60"
          }`}
          style={{
            height: `${Math.max(22, height)}%`,
            animationDelay: active ? `${idx * 40}ms` : undefined,
          }}
        />
      ))}
    </div>
  );
}

function getHopBarColor(hopName: string): string {
  const h = hopName.toLowerCase();
  if (h.includes("webhook") || h.includes("queue")) return "bg-slate-500";
  if (h.includes("asr")) return "bg-orange-500";
  if (h.includes("llm_ttft")) return "bg-indigo-500";
  if (h.includes("llm")) return "bg-indigo-600";
  if (h.includes("shopify")) return "bg-emerald-500";
  if (h.includes("faq")) return "bg-violet-500";
  if (h.includes("tts")) return "bg-cyan-500";
  if (h.includes("whatsapp")) return "bg-teal-600";
  return "bg-indigo-400";
}

const HandsetClock = memo(function HandsetClock() {
  const formatNow = () =>
    new Date().toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  const [timeStr, setTimeStr] = useState<string>(formatNow);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTimeStr(formatNow());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
      <span>{timeStr}</span>
      <span className="rounded bg-emerald-400/20 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-emerald-200">
        SIM
      </span>
    </span>
  );
});

const JsonSyntaxView = memo(function JsonSyntaxView({
  data,
}: {
  data: Record<string, unknown>;
}) {
  const lines = useMemo(
    () => JSON.stringify(data, null, 2).split(String.fromCharCode(10)),
    [data]
  );

  return (
    <pre className="overflow-x-auto p-4 font-mono text-[11.5px] leading-relaxed">
      {lines.map((line, i) => {
        const keyMatch = line.match(/^(\s*)"([^"]+)":(.*)$/);
        if (!keyMatch) {
          return (
            <div key={i} className="text-slate-400">
              {line}
            </div>
          );
        }
        const [, indent, key, rest] = keyMatch;
        const trimmed = rest.trim();
        let valClass = "text-slate-200";
        if (trimmed.startsWith('"')) valClass = "text-emerald-300";
        else if (trimmed.startsWith("true") || trimmed.startsWith("false"))
          valClass = "text-amber-300";
        else if (trimmed.startsWith("null")) valClass = "text-slate-500";
        else if (/^-?\d/.test(trimmed)) valClass = "text-orange-300";

        return (
          <div key={i}>
            <span>{indent}</span>
            <span className="text-indigo-300">&quot;{key}&quot;</span>
            <span className="text-slate-500">:</span>
            <span className={valClass}>{rest}</span>
          </div>
        );
      })}
    </pre>
  );
});

export function SandboxView({ onNavigate }: SandboxViewProps) {
  const {
    orders,
    metrics,
    activeStore,
    demoMode,
    sandboxPendingScenario,
    clearSandboxPendingScenario,
    sendSandboxMessage,
    sendSandboxVoice,
    sendSandboxButton,
    resetSandbox,
    pushToast,
  } = useConsoleStore();

  const [senderPhone, setSenderPhone] = useState<string>(CUSTOMERS[0].digits);
  const [messages, setMessages] = useState<ChatBubble[]>([]);
  const [lastTrace, setLastTrace] = useState<PipelineTrace | null>(null);
  const [lastEventId, setLastEventId] = useState<string | null>(null);

  const [composerMode, setComposerMode] = useState<"text" | "voice">("text");
  const [textInput, setTextInput] = useState("");
  const [voiceTranscript, setVoiceTranscript] = useState(
    "मेरा ऑर्डर #1042 कहाँ है?"
  );
  const [voiceLocale, setVoiceLocale] = useState<LocaleCode>("hi-IN");
  const [voiceConfidence, setVoiceConfidence] = useState(0.94);

  const [sending, setSending] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [rightTab, setRightTab] = useState<"trace" | "orders">("trace");
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [recentlyConfirmedOrders, setRecentlyConfirmedOrders] = useState<
    Record<string, boolean>
  >({});

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const prevConfirmedSetRef = useRef<Set<string>>(new Set());

  // Track newly confirmed COD orders so we can subtly pulse them
  useEffect(() => {
    const nextSet = new Set<string>();
    const newlyConfirmed: Record<string, boolean> = {};
    for (const o of orders) {
      if (o.tags?.includes("bhashacart-cod-confirmed")) {
        nextSet.add(o.name);
        if (
          prevConfirmedSetRef.current.size > 0 &&
          !prevConfirmedSetRef.current.has(o.name)
        ) {
          newlyConfirmed[o.name] = true;
        }
      }
    }
    prevConfirmedSetRef.current = nextSet;
    if (Object.keys(newlyConfirmed).length > 0) {
      setRecentlyConfirmedOrders((prev) => ({ ...prev, ...newlyConfirmed }));
    }
  }, [orders]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  useEffect(() => {
    if (!playingAudioId) return;
    const timer = window.setTimeout(() => setPlayingAudioId(null), 3200);
    return () => window.clearTimeout(timer);
  }, [playingAudioId]);

  const appendTurnResponse = useCallback((res: SandboxTurnResponse) => {
    const now = new Date().toISOString();
    const botBubbles: ChatBubble[] = (res.outbound ?? []).map((out, idx) => ({
      id: `bot-${res.event_id}-${idx}-${Date.now()}`,
      direction: "bot",
      timestamp: now,
      outbound: out,
      eventId: res.event_id,
    }));
    setMessages((prev) => [...prev, ...botBubbles]);
    setLastTrace(res.trace ?? null);
    setLastEventId(res.event_id ?? null);
  }, []);

  const handleSendText = useCallback(
    async (customText?: string, overrideSender?: string) => {
      const text = (customText ?? textInput).trim();
      if (!demoMode || !text || sending) return;
      const activeSender = overrideSender ?? senderPhone;
      if (overrideSender && overrideSender !== senderPhone) {
        setSenderPhone(overrideSender);
      }

      const now = new Date().toISOString();
      setMessages((prev) => [
        ...prev,
        {
          id: `cust-text-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          direction: "customer",
          timestamp: now,
          text,
        },
      ]);
      if (!customText) setTextInput("");
      setSending(true);
      setRightTab("trace");

      try {
        const res = await sendSandboxMessage(activeSender, text);
        appendTurnResponse(res);
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Sandbox turn failed",
          description:
            err instanceof Error ? err.message : "Could not process message",
        });
      } finally {
        setSending(false);
      }
    },
    [
      appendTurnResponse,
      demoMode,
      pushToast,
      sendSandboxMessage,
      senderPhone,
      sending,
      textInput,
    ]
  );

  const handleSendVoice = useCallback(
    async (
      custom?: {
        transcript: string;
        locale: LocaleCode;
        confidence: number;
      },
      overrideSender?: string
    ) => {
      const transcript = (custom?.transcript ?? voiceTranscript).trim();
      const locale = custom?.locale ?? voiceLocale;
      const confidence = custom?.confidence ?? voiceConfidence;
      if (!demoMode || !transcript || sending) return;
      const activeSender = overrideSender ?? senderPhone;
      if (overrideSender && overrideSender !== senderPhone) {
        setSenderPhone(overrideSender);
      }

      const now = new Date().toISOString();
      setMessages((prev) => [
        ...prev,
        {
          id: `cust-voice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          direction: "customer",
          timestamp: now,
          voice: {
            transcript,
            locale,
            confidence,
            durationMs: Math.max(2200, transcript.length * 95),
          },
        },
      ]);
      setSending(true);
      setRightTab("trace");

      try {
        const res = await sendSandboxVoice(
          activeSender,
          transcript,
          locale,
          confidence
        );
        appendTurnResponse(res);
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Voice note simulation failed",
          description:
            err instanceof Error ? err.message : "Could not process voice turn",
        });
      } finally {
        setSending(false);
      }
    },
    [
      appendTurnResponse,
      pushToast,
      demoMode,
      sendSandboxVoice,
      senderPhone,
      sending,
      voiceConfidence,
      voiceLocale,
      voiceTranscript,
    ]
  );

  const handleButtonClick = useCallback(
    async (btn: OutboundButton) => {
      if (!demoMode || sending) return;
      const now = new Date().toISOString();
      setMessages((prev) => [
        ...prev,
        {
          id: `cust-btn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          direction: "customer",
          timestamp: now,
          buttonClicked: { id: btn.id, title: btn.title },
        },
      ]);
      setSending(true);
      setRightTab("trace");

      try {
        const res = await sendSandboxButton(senderPhone, btn.id, btn.title);
        appendTurnResponse(res);
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Interactive button failed",
          description:
            err instanceof Error ? err.message : "Could not process button tap",
        });
      } finally {
        setSending(false);
      }
    },
    [appendTurnResponse, demoMode, pushToast, sendSandboxButton, senderPhone, sending]
  );

  const runScenario = useCallback(
    async (scenario: TestScenario) => {
      if (!demoMode || sending) return;
      if (scenario.mode === "voice") {
        const loc = scenario.locale ?? "hi-IN";
        const conf = scenario.confidence ?? 0.94;
        setComposerMode("voice");
        setVoiceTranscript(scenario.text);
        setVoiceLocale(loc);
        setVoiceConfidence(conf);
        await handleSendVoice(
          { transcript: scenario.text, locale: loc, confidence: conf },
          scenario.forceSender
        );
      } else {
        setComposerMode("text");
        await handleSendText(scenario.text, scenario.forceSender);
      }
    },
    [demoMode, handleSendText, handleSendVoice, sending]
  );

  // Listen to Command Palette triggered scenarios
  useEffect(() => {
    if (!sandboxPendingScenario || sending) return;
    const normalized = sandboxPendingScenario.replace(/-/g, "_");
    const match = TEST_SCENARIOS.find(
      (s) => s.id === normalized || s.id === sandboxPendingScenario
    );
    clearSandboxPendingScenario();
    if (!demoMode) {
      pushToast({
        tone: "info",
        title: "Interactive Sandbox requires Demo Mode",
        description: "Live WhatsApp traffic flows through your Meta webhook.",
      });
      return;
    }
    if (match) {
      void runScenario(match);
    }
  }, [
    sandboxPendingScenario,
    demoMode,
    sending,
    clearSandboxPendingScenario,
    pushToast,
    runScenario,
  ]);

  const handleReset = async () => {
    if (!demoMode) return;
    setResetting(true);
    try {
      await resetSandbox();
      setMessages([]);
      setLastTrace(null);
      setLastEventId(null);
      setRecentlyConfirmedOrders({});
      setPlayingAudioId(null);
    } catch {
      // store already pushes error toast
    } finally {
      setResetting(false);
    }
  };

  const handleCopyJson = async () => {
    if (!lastTrace?.intent) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(lastTrace.intent, null, 2)
      );
      setCopiedJson(true);
      pushToast({
        tone: "info",
        title: "Copied Gemini Intent JSON",
      });
      window.setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      pushToast({
        tone: "warning",
        title: "Clipboard unavailable",
      });
    }
  };

  const budgetMs = metrics?.budget_ms ?? 800;

  const waterfallData = useMemo(() => {
    if (!lastTrace?.hops?.length) return { scale: budgetMs, rows: [] };
    let cursor = 0;
    const rows = lastTrace.hops.map((h) => {
      const start = cursor;
      const dur = Math.max(0, h.duration_ms || 0);
      cursor += dur;
      return { ...h, start, end: cursor };
    });
    const scale = Math.max(budgetMs, cursor, lastTrace.total_ms || 0);
    return { scale, rows };
  }, [lastTrace, budgetMs]);

  const storeDisplayName =
    activeStore?.display_name ?? activeStore?.name ?? "Kaveri Looms & Botanics";
  const currentCustomer =
    CUSTOMERS.find((c) => c.digits === senderPhone) ?? CUSTOMERS[0];
  const confidencePass = voiceConfidence >= 0.8;

  return (
    <div className="space-y-5">
      {!demoMode && (
        <section
          role="status"
          className="flex flex-col gap-3 rounded-2xl border border-amber-200/90 bg-amber-50/90 p-4 text-amber-950 shadow-xs sm:flex-row sm:items-center sm:justify-between sm:px-5"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <ShieldAlert className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-xs font-semibold tracking-tight text-amber-950 sm:text-sm">
                Interactive Sandbox runs in Demo Mode
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-amber-900/85">
                Live Production Mode is active — real customer traffic flows through your
                Meta WhatsApp webhook. Simulator controls are disabled here to protect live
                storefront data.
              </p>
            </div>
          </div>
          {onNavigate && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate("conversations")}
                className="rounded-xl bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800"
              >
                Open Live Inbox →
              </button>
              <button
                type="button"
                onClick={() => onNavigate("integrations")}
                className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100/70"
              >
                Webhook Settings
              </button>
            </div>
          )}
        </section>
      )}

      {/* Top Scenario Strip */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-slate-900 sm:text-base">
                WhatsApp Vernacular Sandbox
              </h1>
              <p className="text-xs text-slate-500">
                Click any one-tap scenario to test Sarvam ASR, Gemini structured
                intents, guardrails &amp; live Shopify order mutations
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={!demoMode || resetting || sending}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50"
          >
            <RotateCcw
              className={`h-3.5 w-3.5 text-slate-500 ${
                resetting ? "animate-spin" : ""
              }`}
            />
            Reset Sandbox
          </button>
        </div>

        {/* 7 One-Click Scenario Pills */}
        <div className="mt-4 flex flex-wrap gap-2">
          {TEST_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => void runScenario(sc)}
              disabled={!demoMode || sending}
              title={sc.hint}
              className="group inline-flex items-center gap-2 rounded-xl border border-slate-200/90 bg-slate-50/70 px-3 py-2 text-xs font-medium text-slate-800 transition-all duration-150 hover:-translate-y-0.5 hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-900 hover:shadow-sm active:scale-[0.98] disabled:opacity-50"
            >
              {sc.mode === "voice" ? (
                <Mic className="h-3.5 w-3.5 text-orange-600" />
              ) : sc.id === "ownership_block" ? (
                <ShieldAlert className="h-3.5 w-3.5 text-red-600" />
              ) : sc.id === "policy_faq" ? (
                <BookOpen className="h-3.5 w-3.5 text-indigo-600" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-indigo-600" />
              )}
              <span>{sc.label}</span>
              <span
                className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                  sc.id === "ownership_block"
                    ? "border-red-200 bg-red-50 text-red-700"
                    : sc.id === "low_conf_voice"
                      ? "border-amber-200 bg-amber-50 text-amber-700"
                      : sc.isIndic
                        ? "border-orange-200/80 bg-orange-50 text-orange-700"
                        : "border-indigo-200/80 bg-indigo-50 text-indigo-700"
                }`}
              >
                {sc.scriptTag}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Main Split: Left WhatsApp Handset | Right DevTools Pipeline Inspector */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* LEFT COLUMN: Realistic Sleek WhatsApp Handset Frame */}
        <div className="xl:col-span-5">
          <div className="mx-auto flex h-[690px] max-w-[440px] flex-col overflow-hidden rounded-[28px] border-[6px] border-slate-900 bg-[#EFEAE2] shadow-2xl xl:max-w-none">
            {/* Phone Mini Status Bar */}
            <div className="flex items-center justify-between bg-[#054C44] px-5 py-1.5 text-[11px] font-semibold text-white/90">
              <HandsetClock />
              <div className="h-3.5 w-16 rounded-full bg-slate-950/60" />
              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                <span>5G</span>
                <Wifi className="h-3 w-3" />
                <span className="inline-flex h-2.5 w-5 items-center rounded-[3px] border border-white/70 p-[1px]">
                  <span className="h-full w-3.5 rounded-[1px] bg-emerald-400" />
                </span>
              </div>
            </div>

            {/* Authentic WhatsApp Forest Header */}
            <div className="bg-[#075E54] px-4 py-3 text-white shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 font-display text-sm font-bold text-emerald-100 ring-1 ring-emerald-300/30">
                    KL
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold tracking-tight">
                        {storeDisplayName}
                      </span>
                      <BadgeCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-emerald-100/85">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span>Verified Business · Live</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Customer Sender Selector Pill */}
              <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-black/20 px-2.5 py-1.5">
                <UserCheck className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                <label className="sr-only" htmlFor="sandbox-customer-select">
                  Simulated customer phone
                </label>
                <select
                  id="sandbox-customer-select"
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  className="w-full cursor-pointer bg-transparent font-mono text-[11px] font-medium text-white outline-none"
                >
                  {CUSTOMERS.map((cust) => (
                    <option
                      key={cust.digits}
                      value={cust.digits}
                      className="bg-slate-900 text-white"
                    >
                      {cust.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Chat Wallpaper Thread */}
            <div className="wa-wallpaper flex-1 space-y-3 overflow-y-auto px-3.5 py-4">
              {/* Encryption / Session Pill */}
              <div className="flex justify-center">
                <span className="rounded-lg bg-[#FFF5C4]/95 px-2.5 py-1 text-center text-[10.5px] font-medium text-slate-700 shadow-xs">
                  Simulating as{" "}
                  <strong className="font-semibold">
                    {currentCustomer.shortName}
                  </strong>{" "}
                  · owns {currentCustomer.ordersHint}
                </span>
              </div>

              {messages.length === 0 && !sending && (
                <div className="mx-auto mt-10 max-w-[280px] rounded-2xl border border-slate-200/70 bg-white/90 p-4 text-center shadow-sm backdrop-blur-xs">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-emerald-50 text-[#075E54]">
                    <Phone className="h-4 w-4" />
                  </div>
                  <p className="mt-2.5 text-xs font-semibold text-slate-800">
                    Ready for Vernacular Simulation
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                    Tap any scenario pill above or send a Hindi, Tamil, Bengali,
                    or English message below.
                  </p>
                </div>
              )}

              {messages.map((msg) => {
                if (msg.direction === "customer") {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#D9FDD3] px-3 py-2 text-slate-900 shadow-xs">
                        {msg.voice ? (
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#075E54] text-white">
                                <Mic className="h-3.5 w-3.5" />
                              </span>
                              <WaveformGraphic tone="wa" />
                              <span className="font-mono text-[10px] font-medium text-slate-600 tabular-nums">
                                {formatAudioDuration(msg.voice.durationMs)}
                              </span>
                            </div>
                            <p className="text-xs leading-snug text-slate-800">
                              &ldquo;{msg.voice.transcript}&rdquo;
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded-full bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-orange-700">
                                {localeDisplay(msg.voice.locale).script} ·{" "}
                                {msg.voice.locale}
                              </span>
                              {typeof msg.voice.confidence === "number" && (
                                <span
                                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                                    msg.voice.confidence >= 0.8
                                      ? "bg-emerald-600/15 text-emerald-800"
                                      : "bg-amber-500/20 text-amber-900"
                                  }`}
                                >
                                  ASR {(msg.voice.confidence * 100).toFixed(0)}%
                                </span>
                              )}
                            </div>
                          </div>
                        ) : msg.buttonClicked ? (
                          <div className="flex items-center gap-1.5 text-xs font-medium text-[#075E54]">
                            <Check className="h-3.5 w-3.5" />
                            <span>Tapped: {msg.buttonClicked.title}</span>
                          </div>
                        ) : (
                          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-900">
                            {msg.text}
                          </p>
                        )}
                        <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                          <span className="font-mono tabular-nums">
                            {formatTimeShort(msg.timestamp)}
                          </span>
                          <CheckCheck className="h-3.5 w-3.5 text-[#53BDEB]" />
                        </div>
                      </div>
                    </div>
                  );
                }

                // Incoming Bot Bubble
                const out = msg.outbound;
                const hasAudio =
                  out?.kind === "audio" ||
                  Boolean(out?.audio_transcript) ||
                  Boolean(out?.audio_duration_ms);
                const isPlaying = playingAudioId === msg.id;

                return (
                  <div key={msg.id} className="flex justify-start">
                    <div className="max-w-[88%] overflow-hidden rounded-2xl rounded-tl-sm bg-white text-slate-900 shadow-xs">
                      <div className="px-3.5 py-2.5">
                        {hasAudio && (
                          <div className="mb-2 rounded-xl border border-emerald-200/70 bg-emerald-50/70 p-2.5">
                            <div className="mb-1.5 flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/90 bg-white/90 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-[#075E54]">
                                <Volume2 className="h-2.5 w-2.5" />
                                Simulated Voice Preview
                              </span>
                              <span className="font-mono text-[9.5px] text-emerald-700/80">
                                {isPlaying ? "Playing animation..." : "Visual TTS"}
                              </span>
                            </div>
                            <div className="flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setPlayingAudioId(isPlaying ? null : msg.id)
                                }
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#075E54] text-white transition hover:bg-[#128C7E] active:scale-95"
                                aria-label={
                                  isPlaying
                                    ? "Stop TTS preview"
                                    : "Play TTS preview"
                                }
                              >
                                {isPlaying ? (
                                  <Square className="h-3 w-3 fill-current" />
                                ) : (
                                  <Play className="ml-0.5 h-3 w-3 fill-current" />
                                )}
                              </button>
                              <WaveformGraphic active={isPlaying} tone="wa" />
                              <span className="ml-auto font-mono text-[10px] font-semibold text-[#075E54] tabular-nums">
                                {formatAudioDuration(out?.audio_duration_ms)}
                              </span>
                            </div>
                            {out?.audio_transcript && (
                              <p className="mt-1.5 flex items-start gap-1 text-[11px] leading-snug text-emerald-900/90">
                                <Volume2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-700" />
                                <span>{out.audio_transcript}</span>
                              </p>
                            )}
                          </div>
                        )}

                        {out?.body && (
                          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-800">
                            {out.body}
                          </p>
                        )}

                        <div className="mt-1 flex items-center justify-between gap-3 text-[10px] text-slate-400">
                          <span className="font-mono uppercase tracking-wide">
                            {out?.kind || "text"}
                          </span>
                          <span className="font-mono tabular-nums">
                            {formatTimeShort(msg.timestamp)}
                          </span>
                        </div>
                      </div>

                      {/* Interactive WhatsApp Reply Buttons */}
                      {out?.buttons && out.buttons.length > 0 && (
                        <div className="divide-y divide-slate-100 border-t border-slate-100">
                          {out.buttons.map((btn) => (
                            <button
                              key={btn.id}
                              type="button"
                              disabled={!demoMode || sending}
                              onClick={() => void handleButtonClick(btn)}
                              className="flex w-full items-center justify-center gap-1.5 bg-white px-3 py-2.5 text-xs font-semibold text-[#075E54] transition-all hover:bg-emerald-50 active:scale-[0.99] disabled:opacity-50"
                            >
                              <span>{btn.title}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Authentic Animated 3-Dot WhatsApp Typing Indicator */}
              {sending && (
                <div className="flex justify-start">
                  <div className="inline-flex items-center gap-1.5 rounded-2xl rounded-tl-sm bg-white px-3.5 py-2.5 shadow-xs">
                    <span className="wa-typing-dot h-2 w-2 rounded-full bg-slate-400" />
                    <span className="wa-typing-dot h-2 w-2 rounded-full bg-slate-400" />
                    <span className="wa-typing-dot h-2 w-2 rounded-full bg-slate-400" />
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            {/* Bottom Composer with Segmented Text | Voice Note Sim Toggle */}
            <div className="border-t border-slate-200/80 bg-[#F0F2F5] p-3">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-slate-200/80 p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setComposerMode("text")}
                    className={`rounded-lg px-3 py-1 transition-all ${
                      composerMode === "text"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Text
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposerMode("voice")}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 transition-all ${
                      composerMode === "voice"
                        ? "bg-white text-orange-700 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <Mic className="h-3 w-3" />
                    Voice Note Sim
                  </button>
                </div>

                {composerMode === "voice" && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                      confidencePass
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-amber-200 bg-amber-50 text-amber-800"
                    }`}
                  >
                    {confidencePass
                      ? "≥ 0.80 → Pass"
                      : "< 0.80 → Clarification Guardrail"}
                  </span>
                )}
              </div>

              {composerMode === "text" ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendText();
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={textInput}
                    disabled={!demoMode}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder={
                      demoMode
                        ? "Type Hinglish, Tamil, Bengali or English..."
                        : "Sandbox composer disabled in Live Mode"
                    }
                    className="flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:bg-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={!demoMode || sending || !textInput.trim()}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#075E54] text-white shadow-sm transition-all hover:bg-[#128C7E] active:scale-95 disabled:opacity-45"
                    aria-label="Send message"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendVoice();
                  }}
                  className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-3"
                >
                  <div className="flex items-center gap-2">
                    <select
                      value={voiceLocale}
                      onChange={(e) =>
                        setVoiceLocale(e.target.value as LocaleCode)
                      }
                      aria-label="Voice note locale"
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-[11px] font-semibold text-slate-800 outline-none focus:border-indigo-400"
                    >
                      <option value="hi-IN">hi-IN हिन्दी</option>
                      <option value="ta-IN">ta-IN தமிழ்</option>
                      <option value="bn-IN">bn-IN বাংলা</option>
                      <option value="en-IN">en-IN EN</option>
                    </select>
                    <input
                      type="text"
                      value={voiceTranscript}
                      onChange={(e) => setVoiceTranscript(e.target.value)}
                      placeholder="Simulated Sarvam ASR transcript..."
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white"
                    />
                  </div>

                  {/* Interactive ASR Confidence Slider with 0.80 Threshold Marker */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-600">
                        ASR Confidence
                      </span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          confidencePass ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        {voiceConfidence.toFixed(2)}
                      </span>
                    </div>
                    <div className="relative pt-1 pb-4">
                      <input
                        type="range"
                        min={0.4}
                        max={0.99}
                        step={0.01}
                        value={voiceConfidence}
                        onChange={(e) =>
                          setVoiceConfidence(parseFloat(e.target.value))
                        }
                        className={`h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-200 ${
                          confidencePass
                            ? "accent-emerald-600"
                            : "accent-amber-600"
                        }`}
                      />
                      {/* Visual marker at 0.80 => (0.80 - 0.40) / (0.99 - 0.40) = 67.8% */}
                      <div
                        className="pointer-events-none absolute top-0 flex -translate-x-1/2 flex-col items-center"
                        style={{ left: "67.8%" }}
                      >
                        <div className="h-3.5 w-0.5 rounded-full bg-amber-600" />
                        <span className="mt-0.5 font-mono text-[9px] font-bold text-amber-700">
                          0.80
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={!demoMode || sending || !voiceTranscript.trim()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-all hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-45"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      Send Voice Note
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: DevTools-Grade Pipeline Inspector */}
        <div className="flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] xl:col-span-7">
          {/* Inspector Segmented Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setRightTab("trace")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all ${
                  rightTab === "trace"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                <Zap className="h-3.5 w-3.5 text-indigo-600" />
                Last Turn Trace
              </button>
              <button
                type="button"
                onClick={() => setRightTab("orders")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all ${
                  rightTab === "orders"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                <Package className="h-3.5 w-3.5 text-emerald-600" />
                Live Shopify Orders
                <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-700">
                  {orders.length}
                </span>
              </button>
            </div>

            {lastEventId && rightTab === "trace" && (
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-500">
                event: {lastEventId.slice(0, 18)}
              </span>
            )}
          </div>

          {/* Tab Body */}
          <div className="flex-1 overflow-y-auto p-5">
            {rightTab === "trace" ? (
              !lastTrace ? (
                <div className="flex h-full min-h-[460px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 p-8 text-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
                    <Code2 className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-slate-900">
                    Pipeline Trace Inspector
                  </h3>
                  <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                    Trigger any scenario on the left to inspect hop-by-hop
                    sub-{budgetMs}ms latency bars, guardrail verification shields, and
                    Gemini structured JSON output.
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Top 3 Micro-Stat Cards */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3.5">
                      <div className="text-[11px] font-medium text-slate-500">
                        Detected Locale
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
                            lastTrace.detected_locale === "en-IN"
                              ? "border-indigo-200 bg-indigo-50 text-indigo-700"
                              : "border-orange-200 bg-orange-50 text-orange-700"
                          }`}
                        >
                          {localeDisplay(lastTrace.detected_locale).script}
                        </span>
                        <span className="font-mono text-xs font-semibold text-slate-800">
                          {lastTrace.detected_locale}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3.5">
                      <div className="text-[11px] font-medium text-slate-500">
                        Total Turn Latency
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
                          {formatMs(lastTrace.total_ms, 0)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            lastTrace.within_budget
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-amber-200 bg-amber-50 text-amber-700"
                          }`}
                        >
                          {lastTrace.within_budget ? `<${budgetMs}ms SLA` : "Over SLA"}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3.5">
                      <div className="text-[11px] font-medium text-slate-500">
                        ASR Confidence
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        {typeof lastTrace.asr_confidence === "number" ? (
                          <>
                            <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
                              {(lastTrace.asr_confidence * 100).toFixed(0)}%
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                                lastTrace.asr_confidence >= 0.8
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700"
                              }`}
                            >
                              {lastTrace.asr_confidence >= 0.8
                                ? "Clear"
                                : "Clarify"}
                            </span>
                          </>
                        ) : (
                          <span className="font-mono text-xs text-slate-500">
                            Text / Button Turn
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Proportional Hop-by-Hop Latency Waterfall */}
                  <div className="rounded-xl border border-slate-200/90 bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold tracking-tight text-slate-900">
                        Proportional Hop-by-Hop Latency Waterfall
                      </h3>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {waterfallData.rows.length} spans
                      </span>
                    </div>

                    {/* Timeline Ruler aligned with col-span-6 track */}
                    <div className="mt-3 grid grid-cols-12 items-center gap-2 border-b border-slate-100 pb-1.5 font-mono text-[10px] text-slate-400 tabular-nums">
                      <span className="col-span-4 font-sans text-[10.5px] font-medium text-slate-500">
                        Pipeline Hop
                      </span>
                      <div className="col-span-6 flex items-center justify-between">
                        <span>0ms</span>
                        <span>{Math.round(waterfallData.scale / 2)}ms</span>
                        <span className="font-semibold text-emerald-600">
                          {budgetMs}ms SLA
                        </span>
                      </div>
                      <span className="col-span-2 text-right font-sans text-[10.5px] font-medium text-slate-500">
                        Duration
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-2">
                      {waterfallData.rows.map((hop, idx) => {
                        const leftPct = (hop.start / waterfallData.scale) * 100;
                        const widthPct = Math.max(
                          2.2,
                          (hop.duration_ms / waterfallData.scale) * 100
                        );
                        const slaPct = Math.min(
                          99,
                          (budgetMs / waterfallData.scale) * 100
                        );
                        return (
                          <div
                            key={`${hop.hop}-${idx}`}
                            className="grid grid-cols-12 items-center gap-2 text-[11px]"
                          >
                            <div className="col-span-4 truncate font-mono font-medium text-slate-700">
                              {hop.hop}
                            </div>
                            <div className="relative col-span-6 h-5 overflow-hidden rounded-md bg-slate-100">
                              <div className="pointer-events-none absolute top-0 bottom-0 left-1/2 w-px bg-slate-200/90" />
                              <div
                                className="pointer-events-none absolute top-0 bottom-0 w-px bg-emerald-500/75"
                                style={{ left: `${slaPct}%` }}
                              />
                              <div
                                className={`absolute top-1 bottom-1 rounded-sm ${getHopBarColor(
                                  hop.hop
                                )} transition-all duration-300`}
                                style={{
                                  left: `${Math.min(96, leftPct)}%`,
                                  width: `${Math.min(
                                    100 - leftPct,
                                    widthPct
                                  )}%`,
                                }}
                                title={`${hop.hop}: ${hop.duration_ms.toFixed(
                                  1
                                )}ms (${hop.outcome})`}
                              />
                            </div>
                            <div className="col-span-2 text-right font-mono font-semibold text-slate-800 tabular-nums">
                              {formatMs(hop.duration_ms, 0)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Guardrail Verification Matrix */}
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold tracking-tight text-slate-900">
                      Guardrail Verification Matrix
                    </h3>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {(lastTrace.guardrails ?? []).map((g, idx) => (
                        <div
                          key={`${g.name}-${idx}`}
                          className={`flex items-start gap-2.5 rounded-xl border p-3 ${
                            g.passed
                              ? "border-emerald-200/80 bg-emerald-50/50"
                              : "border-red-200/80 bg-red-50/60"
                          }`}
                        >
                          {g.passed ? (
                            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-mono text-[11px] font-semibold text-slate-900">
                                {g.name}
                              </span>
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                  g.passed
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-red-100 text-red-800"
                                }`}
                              >
                                {g.passed ? "Pass" : "Blocked"}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
                              {g.detail}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Structured Gemini Intent JSON */}
                  {lastTrace.intent && (
                    <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F172A] shadow-sm">
                      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <Code2 className="h-3.5 w-3.5 text-indigo-400" />
                          <span className="font-mono text-[11px] font-semibold text-slate-200">
                            Gemini Structured Intent JSON
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyJson()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700 active:scale-[0.97]"
                        >
                          {copiedJson ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Copy JSON
                            </>
                          )}
                        </button>
                      </div>
                      <JsonSyntaxView data={lastTrace.intent} />
                    </div>
                  )}
                </div>
              )
            ) : (
              /* Live Shopify Orders Tab */
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">
                    Live sandbox Shopify GraphQL state — mutations update
                    instantly after COD confirmation or returns.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleReset()}
                    disabled={!demoMode || resetting}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RotateCcw
                      className={`h-3 w-3 ${resetting ? "animate-spin" : ""}`}
                    />
                    Reset Sandbox
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  {orders.map((ord) => {
                    const isCodConfirmed = ord.tags?.includes(
                      "bhashacart-cod-confirmed"
                    );
                    const isFresh = Boolean(recentlyConfirmedOrders[ord.name]);
                    const trackingNum =
                      ord.tracking?.number ?? ord.tracking?.tracking_number;
                    const trackingCarrier =
                      ord.tracking?.company ?? ord.tracking?.carrier;

                    return (
                      <div
                        key={ord.id}
                        className={`rounded-xl border p-4 transition-all ${
                          isCodConfirmed
                            ? "border-emerald-300/90 bg-emerald-50/35 shadow-[0_0_0_3px_rgba(16,185,129,0.08)]"
                            : "border-slate-200/90 bg-white hover:border-slate-300"
                        } ${isFresh ? "ring-2 ring-emerald-400/50" : ""}`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                              {ord.name}
                            </span>
                            <span className="font-mono text-xs font-semibold text-indigo-700 tabular-nums">
                              {formatINR(ord.total_inr)}
                            </span>
                            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10.5px] text-slate-600">
                              {ord.phone}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-slate-700">
                              {ord.displayFinancialStatus}
                            </span>
                            <span className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-indigo-700">
                              {ord.displayFulfillmentStatus}
                            </span>
                          </div>
                        </div>

                        {/* Line Items */}
                        {ord.items?.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {ord.items.map((it, i) => (
                              <span
                                key={it.id ?? it.line_id ?? i}
                                className="rounded-lg border border-slate-200/80 bg-slate-50 px-2 py-1 text-[11px] text-slate-700"
                              >
                                {it.title ?? it.name ?? "Item"}{" "}
                                <span className="font-mono text-slate-400">
                                  ×{it.quantity ?? 1}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Tracking + Tags Footer */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px]">
                          {trackingNum ? (
                            <span className="inline-flex items-center gap-1.5 font-mono text-slate-600">
                              <Truck className="h-3.5 w-3.5 text-indigo-500" />
                              {trackingCarrier ?? "Courier"} · {trackingNum}
                            </span>
                          ) : (
                            <span className="text-slate-400">
                              Awaiting dispatch tracking
                            </span>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5">
                            {(ord.tags ?? []).length === 0 ? (
                              <span className="font-mono text-[10.5px] text-slate-400">
                                No tags
                              </span>
                            ) : (
                              ord.tags.map((tag) => {
                                const highlight =
                                  tag === "bhashacart-cod-confirmed";
                                return (
                                  <span
                                    key={tag}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                                      highlight
                                        ? "border-emerald-300 bg-emerald-50 text-emerald-700 shadow-[0_0_12px_rgba(5,150,105,0.28)] ring-1 ring-emerald-400/40"
                                        : "border-slate-200 bg-slate-50 text-slate-600"
                                    }`}
                                  >
                                    <Tag className="h-2.5 w-2.5" />
                                    {tag}
                                  </span>
                                );
                              })
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
