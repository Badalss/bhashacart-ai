import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
} from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  MessageCircle,
  Mic,
  Phone,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store as StoreIcon,
  Trash2,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { useConsoleStore, useUIStore } from "../store";
import type { NavTab } from "../types";
import { SHOPIFY_DOMAIN_RE, formatMs, localeDisplay } from "../utils/format";

export interface IntegrationsViewProps {
  onNavigate?: (tab: NavTab) => void;
}

interface ProbeResultState {
  provider: string;
  ok: boolean;
  mode: string;
  latency_ms: number;
  summary: string;
  details?: Record<string, unknown>;
}

interface WebhookDiagnosticsState {
  callback_url: string;
  verify_endpoint?: string;
  graph_version?: string;
  verify_token_configured: boolean;
  verify_token_preview?: string;
  app_secret_configured: boolean;
  app_secret_preview?: string;
  subscribed_fields: string[];
  phone_number_id?: string;
  hmac_header?: string;
  steps: string[];
}

interface WebhookHmacTestState {
  ok: boolean;
  signature_preview: string;
  payload_bytes: number;
  verified: boolean;
  using_configured_secret: boolean;
  algorithm?: string;
  header?: string;
}

interface StoreModalForm {
  phone_number_id: string;
  name: string;
  domain: string;
  locale: string;
  cod_template: string;
  shopify_token: string;
  wa_token: string;
}

const SAMPLE_WEBHOOK_PAYLOAD = JSON.stringify(
  {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "105829104829102",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "918045619200",
                phone_number_id: "919876500001",
              },
              messages: [
                {
                  from: "919876543210",
                  id: "wamid.HBgMOTE5ODc2NTQzMjEwFQIAERgSM0E5",
                  timestamp: "1740000000",
                  type: "text",
                  text: { body: "Bhaiya order #1042 ka status batao" },
                },
              ],
            },
          },
        ],
      },
    ],
  },
  null,
  2
);

const PROVIDER_META: Record<
  string,
  {
    icon: ComponentType<{ className?: string }>;
    accentBg: string;
    accentText: string;
    categoryLabel: string;
  }
> = {
  shopify: {
    icon: ShoppingBag,
    accentBg: "bg-emerald-50",
    accentText: "text-emerald-600",
    categoryLabel: "Commerce",
  },
  whatsapp: {
    icon: MessageCircle,
    accentBg: "bg-teal-50",
    accentText: "text-teal-700",
    categoryLabel: "Messaging",
  },
  gemini: {
    icon: Sparkles,
    accentBg: "bg-indigo-50",
    accentText: "text-indigo-600",
    categoryLabel: "AI & Embeddings",
  },
  voice: {
    icon: Mic,
    accentBg: "bg-orange-50",
    accentText: "text-orange-600",
    categoryLabel: "Indic Voice",
  },
  supabase: {
    icon: Database,
    accentBg: "bg-emerald-50",
    accentText: "text-emerald-700",
    categoryLabel: "Database",
  },
  valkey: {
    icon: Layers,
    accentBg: "bg-amber-50",
    accentText: "text-amber-700",
    categoryLabel: "Dual-Lane Queue",
  },
  observability: {
    icon: Activity,
    accentBg: "bg-slate-100",
    accentText: "text-slate-700",
    categoryLabel: "Security & OTel",
  },
};

const EMPTY_STORE_FORM: StoreModalForm = {
  phone_number_id: "",
  name: "",
  domain: "",
  locale: "hi-IN",
  cod_template: "cod_confirmation",
  shopify_token: "",
  wa_token: "",
};

const LOCALE_OPTIONS = [
  { code: "hi-IN", label: "Hindi / Hinglish (हिन्दी)" },
  { code: "ta-IN", label: "Tamil / Tanglish (தமிழ்)" },
  { code: "bn-IN", label: "Bengali (বাংলা)" },
  { code: "en-IN", label: "English (IN)" },
];

function extractStringProp(obj: unknown, keys: string[], fallback = ""): string {
  if (!obj || typeof obj !== "object") return fallback;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return fallback;
}

function normalizePhoneDigits(raw: string): string {
  return raw.replace(/[^0-9]/g, "");
}

function extractEnvTemplate(res: unknown): { content: string; filename: string } {
  if (typeof res === "string") {
    return { content: res, filename: ".env.bhashacart" };
  }
  if (res && typeof res === "object") {
    const rec = res as Record<string, unknown>;
    const content =
      typeof rec.content === "string"
        ? rec.content
        : typeof rec.template === "string"
          ? rec.template
          : typeof rec.env === "string"
            ? rec.env
            : "";
    const filename =
      typeof rec.filename === "string" && rec.filename.trim()
        ? rec.filename.trim()
        : ".env.bhashacart";
    return { content, filename };
  }
  return { content: "", filename: ".env.bhashacart" };
}

function getErrorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function ProviderStatusPill({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  if (normalized === "configured") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        Configured
      </span>
    );
  }
  if (normalized === "partial") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/80 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        Partial
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
      Not Configured
    </span>
  );
}

function ProbeResultPill({ result }: { result: ProbeResultState }) {
  const modeLower = (result.mode || "").toLowerCase();
  if (result.ok && modeLower === "live_probe") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/90 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 tabular-nums">
        <CheckCircle2 className="h-3 w-3 text-emerald-600" />
        Connected · {formatMs(result.latency_ms, 0)}
      </span>
    );
  }
  if (result.ok) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-700 tabular-nums">
        <Zap className="h-3 w-3 text-amber-600" />
        Demo Shim · {formatMs(result.latency_ms, 0)}
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-[230px] items-center gap-1.5 truncate rounded-full border border-rose-200/90 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
      <AlertCircle className="h-3 w-3 shrink-0 text-rose-600" />
      <span className="truncate">{result.summary || "Connection failed"}</span>
    </span>
  );
}

export function IntegrationsView({ onNavigate }: IntegrationsViewProps) {
  const {
    overview,
    storesData,
    selectedStoreId,
    activeStore,
    integrations,
    demoMode,
    pushToast,
    saveIntegrations,
    testIntegration,
    upsertStore,
    deleteStore,
    refreshIntegrations,
    refreshAll,
  } = useConsoleStore();

  const { authToken, setAuthToken, deepLink, clearDeepLink } = useUIStore();

  const stores = useMemo(
    () => storesData?.stores ?? (overview?.store ? [overview.store] : []),
    [storesData, overview]
  );

  // Draft values keyed by env field key
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  // Dirty tracking per field key
  const [dirtyKeys, setDirtyKeys] = useState<Record<string, boolean>>({});
  // Revealed state for secret inputs
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  // Expanded/collapsed state per provider card (all expanded by default)
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>({});
  // Highlighted provider card when clicked from Go-Live checklist
  const [highlightedProvider, setHighlightedProvider] = useState<string | null>(null);
  // Probe results & in-flight states per provider
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResultState>>({});
  const [testingProviders, setTestingProviders] = useState<Record<string, boolean>>({});
  const [savingProviders, setSavingProviders] = useState<Record<string, boolean>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [downloadingEnv, setDownloadingEnv] = useState(false);

  // Webhook diagnostics & HMAC test state
  const [webhookDiag, setWebhookDiag] = useState<WebhookDiagnosticsState | null>(null);
  const [loadingWebhookDiag, setLoadingWebhookDiag] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [hmacPayload, setHmacPayload] = useState(SAMPLE_WEBHOOK_PAYLOAD);
  const [hmacSecretOverride, setHmacSecretOverride] = useState("");
  const [hmacSignature, setHmacSignature] = useState("");
  const [hmacTesting, setHmacTesting] = useState(false);
  const [hmacResult, setHmacResult] = useState<WebhookHmacTestState | null>(null);

  // Store modal state
  const [storeModalOpen, setStoreModalOpen] = useState(false);
  const [editingStorePhoneId, setEditingStorePhoneId] = useState<string | null>(null);
  const [storeForm, setStoreForm] = useState<StoreModalForm>(EMPTY_STORE_FORM);
  const [savingStore, setSavingStore] = useState(false);
  const [showModalShopifyTok, setShowModalShopifyTok] = useState(false);
  const [showModalWaTok, setShowModalWaTok] = useState(false);
  const [deletingPhoneId, setDeletingPhoneId] = useState<string | null>(null);
  const [confirmDeletePhoneId, setConfirmDeletePhoneId] = useState<string | null>(null);

  // Admin auth token utility card state
  const [tokenInput, setTokenInput] = useState(authToken || "");
  const [showAdminToken, setShowAdminToken] = useState(false);

  const providerRefs = useRef<Record<string, HTMLElement | null>>({});

  // Sync non-secret pristine fields from integrations snapshot
  useEffect(() => {
    if (!integrations?.providers) return;
    setDraftValues((prev) => {
      const next = { ...prev };
      for (const provider of integrations.providers) {
        for (const field of provider.fields) {
          if (!dirtyKeys[field.key]) {
            next[field.key] = field.secret ? "" : field.value_preview || "";
          }
        }
      }
      return next;
    });
  }, [integrations, dirtyKeys]);

  useEffect(() => {
    setTokenInput(authToken || "");
  }, [authToken]);

  // Load webhook diagnostics on mount and store switch
  const loadWebhookDiagnostics = useCallback(async () => {
    setLoadingWebhookDiag(true);
    try {
      const data = await api.getWebhookDiagnostics(selectedStoreId || undefined);
      setWebhookDiag(data as WebhookDiagnosticsState);
    } catch {
      // Non-fatal; card shows fallback instructions
    } finally {
      setLoadingWebhookDiag(false);
    }
  }, [selectedStoreId]);

  useEffect(() => {
    void loadWebhookDiagnostics();
  }, [loadWebhookDiagnostics]);

  // Esc-to-close for Store Modal
  useEffect(() => {
    if (!storeModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setStoreModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [storeModalOpen]);

  const providers = integrations?.providers ?? [];
  const checklist = integrations?.checklist ?? [];
  const completionPct = integrations?.completion_pct ?? 0;
  const configuredCount = integrations?.configured_count ?? 0;
  const totalCount = integrations?.total_count ?? providers.length;
  const goLiveReady = Boolean(integrations?.go_live_ready);
  const liveModeActive = !demoMode && integrations?.mode === "live";

  const handleFieldChange = (fieldKey: string, value: string) => {
    setDraftValues((prev) => ({ ...prev, [fieldKey]: value }));
    setDirtyKeys((prev) => ({ ...prev, [fieldKey]: true }));
  };

  const getLocalOverridesForProvider = useCallback(
    (providerId: string): Record<string, string> => {
      const provider = providers.find((p) => p.id === providerId);
      if (!provider) return {};
      const overrides: Record<string, string> = {};
      for (const field of provider.fields) {
        const val = (draftValues[field.key] ?? "").trim();
        if (dirtyKeys[field.key] && val) {
          overrides[field.key] = val;
        } else if (!field.secret && val) {
          overrides[field.key] = val;
        }
      }
      return overrides;
    },
    [providers, draftValues, dirtyKeys]
  );

  const handleTestProvider = useCallback(
    async (providerId: string) => {
      setTestingProviders((prev) => ({ ...prev, [providerId]: true }));
      try {
        const overrides = getLocalOverridesForProvider(providerId);
        const result = (await testIntegration(
          providerId,
          Object.keys(overrides).length > 0 ? overrides : undefined
        )) as ProbeResultState;
        setProbeResults((prev) => ({ ...prev, [providerId]: result }));
        return result;
      } catch (err) {
        const errorResult: ProbeResultState = {
          provider: providerId,
          ok: false,
          mode: "error",
          latency_ms: 0,
          summary: getErrorText(err, "Probe failed"),
        };
        setProbeResults((prev) => ({ ...prev, [providerId]: errorResult }));
        return errorResult;
      } finally {
        setTestingProviders((prev) => ({ ...prev, [providerId]: false }));
      }
    },
    [getLocalOverridesForProvider, testIntegration]
  );

  const handleTestAllConnections = async () => {
    if (providers.length === 0 || testingAll) return;
    setTestingAll(true);
    try {
      const settled = await Promise.all(
        providers.map((provider) => handleTestProvider(provider.id))
      );
      const passed = settled.filter((r) => r.ok).length;
      const liveCount = settled.filter(
        (r) => r.ok && r.mode === "live_probe"
      ).length;
      pushToast({
        tone: passed === settled.length ? "success" : "warning",
        title: `Probed ${settled.length} integrations`,
        description: `${liveCount} live connected · ${passed - liveCount} demo shim · ${
          settled.length - passed
        } failed`,
      });
    } finally {
      setTestingAll(false);
    }
  };

  const handleSaveProvider = async (providerId: string) => {
    const provider = providers.find((p) => p.id === providerId);
    if (!provider) return;

    const updates: Record<string, string> = {};
    for (const field of provider.fields) {
      if (!dirtyKeys[field.key]) continue;
      const raw = (draftValues[field.key] ?? "").trim();
      if (field.secret && !raw) continue;
      updates[field.key] = raw;
    }

    if (Object.keys(updates).length === 0) {
      pushToast({
        tone: "info",
        title: `No unsaved changes for ${provider.name}`,
        description: "Modify a field or enter a new API key before saving.",
      });
      return;
    }

    const isStoreBoundProvider =
      providerId === "shopify" ||
      providerId === "whatsapp" ||
      provider.fields.some((f) => Boolean(f.store_field) && Boolean(dirtyKeys[f.key]));
    const activePhoneId = normalizePhoneDigits(
      extractStringProp(activeStore, ["phone_id", "phone_number_id", "whatsapp_number"])
    );
    const storeUpdates =
      isStoreBoundProvider && activePhoneId && !updates["WHATSAPP_PHONE_NUMBER_ID"]
        ? { phone_number_id: activePhoneId }
        : undefined;

    setSavingProviders((prev) => ({ ...prev, [providerId]: true }));
    try {
      await saveIntegrations({
        updates,
        ...(storeUpdates ? { store_updates: storeUpdates } : {}),
      });
      // Clear dirty markers & secret drafts for this provider
      setDirtyKeys((prev) => {
        const next = { ...prev };
        for (const field of provider.fields) {
          delete next[field.key];
        }
        return next;
      });
      setDraftValues((prev) => {
        const next = { ...prev };
        for (const field of provider.fields) {
          if (field.secret) {
            next[field.key] = "";
          }
        }
        return next;
      });
      void loadWebhookDiagnostics();
    } catch {
      // Store already shows error toast
    } finally {
      setSavingProviders((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  const handleDownloadEnvTemplate = async () => {
    if (downloadingEnv) return;
    setDownloadingEnv(true);
    try {
      const res = await api.getEnvTemplate();
      const { content, filename } = extractEnvTemplate(res);
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename || ".env.bhashacart";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      pushToast({
        tone: "success",
        title: "Downloaded .env.bhashacart",
        description: "Secrets are safely masked; fill live keys before production deploy.",
      });
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Template download failed",
        description: getErrorText(err, "Unable to generate .env template"),
      });
    } finally {
      setDownloadingEnv(false);
    }
  };

  const handleFocusChecklistProvider = useCallback((providerId: string) => {
    setCollapsedProviders((prev) => ({ ...prev, [providerId]: false }));
    setHighlightedProvider(providerId);
    const el = providerRefs.current[providerId];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    window.setTimeout(() => {
      setHighlightedProvider((current) => (current === providerId ? null : current));
    }, 2000);
  }, []);

  useEffect(() => {
    if (deepLink?.kind === "provider" && deepLink.id) {
      handleFocusChecklistProvider(deepLink.id);
      clearDeepLink();
    }
  }, [deepLink, clearDeepLink, handleFocusChecklistProvider]);

  const handleCopyCallbackUrl = async () => {
    const url = webhookDiag?.callback_url;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      pushToast({
        tone: "info",
        title: "Callback URL copied",
        description: url,
      });
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      pushToast({
        tone: "warning",
        title: "Clipboard unavailable",
        description: "Select and copy the callback URL manually.",
      });
    }
  };

  const handleTestWebhookHmac = async () => {
    if (hmacTesting) return;
    setHmacTesting(true);
    try {
      const res = (await api.testWebhookSignature(
        hmacPayload,
        hmacSecretOverride.trim() || undefined,
        hmacSignature.trim() || undefined
      )) as WebhookHmacTestState;
      setHmacResult(res);
      pushToast({
        tone: res.verified ? "success" : "warning",
        title: res.verified ? "HMAC-SHA256 signature verified" : "HMAC verification failed",
        description: `${res.payload_bytes} bytes signed with ${
          res.using_configured_secret ? "configured Meta App Secret" : "override / demo secret"
        }.`,
      });
    } catch (err) {
      pushToast({
        tone: "error",
        title: "HMAC self-test failed",
        description: getErrorText(err, "Check webhook payload JSON"),
      });
    } finally {
      setHmacTesting(false);
    }
  };

  const openAddStoreModal = () => {
    setEditingStorePhoneId(null);
    setStoreForm(EMPTY_STORE_FORM);
    setShowModalShopifyTok(false);
    setShowModalWaTok(false);
    setStoreModalOpen(true);
  };

  const openEditStoreModal = (store: unknown) => {
    const phoneId = normalizePhoneDigits(
      extractStringProp(store, ["phone_id", "phone_number_id", "whatsapp_number"])
    );
    setEditingStorePhoneId(phoneId || null);
    setStoreForm({
      phone_number_id: phoneId,
      name: extractStringProp(store, ["name", "display_name"]),
      domain: extractStringProp(store, ["domain", "shop_domain"]),
      locale: extractStringProp(store, ["locale_default", "locale"], "hi-IN"),
      cod_template: extractStringProp(store, ["cod_template"], "cod_confirmation"),
      shopify_token: "",
      wa_token: "",
    });
    setShowModalShopifyTok(false);
    setShowModalWaTok(false);
    setStoreModalOpen(true);
  };

  const handleSubmitStoreModal = async (e: FormEvent) => {
    e.preventDefault();
    const cleanPhone = normalizePhoneDigits(storeForm.phone_number_id);
    const cleanDomain = storeForm.domain.trim().toLowerCase();
    const cleanName = storeForm.name.trim();

    if (cleanPhone.length < 5) {
      pushToast({
        tone: "warning",
        title: "Invalid Phone Number ID",
        description: "Enter the Meta WhatsApp Phone Number ID (5–30 digits).",
      });
      return;
    }
    if (!SHOPIFY_DOMAIN_RE.test(cleanDomain)) {
      pushToast({
        tone: "warning",
        title: "Invalid Shopify Domain",
        description: "Use your full .myshopify.com domain (e.g. kaveri-looms.myshopify.com).",
      });
      return;
    }

    setSavingStore(true);
    try {
      await upsertStore({
        phone_number_id: cleanPhone,
        name: cleanName || cleanDomain.split(".")[0],
        domain: cleanDomain,
        locale: storeForm.locale,
        cod_template: storeForm.cod_template.trim(),
        ...(storeForm.shopify_token.trim()
          ? { shopify_token: storeForm.shopify_token.trim() }
          : {}),
        ...(storeForm.wa_token.trim() ? { wa_token: storeForm.wa_token.trim() } : {}),
      });
      setStoreModalOpen(false);
      setStoreForm(EMPTY_STORE_FORM);
      void loadWebhookDiagnostics();
    } catch {
      // Store shows toast on failure
    } finally {
      setSavingStore(false);
    }
  };

  const handleDeleteStore = async (phoneId: string) => {
    if (stores.length <= 1 || !phoneId) return;
    setDeletingPhoneId(phoneId);
    try {
      await deleteStore(phoneId);
      setConfirmDeletePhoneId(null);
    } catch {
      // Store handles toast
    } finally {
      setDeletingPhoneId(null);
    }
  };

  const handleSaveAdminToken = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    setAuthToken(trimmed);
    pushToast({
      tone: trimmed ? "success" : "info",
      title: trimmed ? "Admin Bearer token stored" : "Admin Bearer token cleared",
      description: trimmed
        ? "Console requests now attach Authorization: Bearer for live production mode."
        : "Cleared token from browser localStorage.",
    });
    void refreshAll(false);
  };

  const handleClearAdminToken = () => {
    setTokenInput("");
    setAuthToken("");
    pushToast({
      tone: "info",
      title: "Admin Bearer token cleared",
      description: "Removed token from browser localStorage.",
    });
  };

  const activeStoreDomain = useMemo(
    () => extractStringProp(activeStore, ["domain", "shop_domain"], "your-store.myshopify.com"),
    [activeStore]
  );

  return (
    <div className="space-y-6">
      {/* 1. Hero Go-Live Readiness Banner */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-6">
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {liveModeActive ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/90 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                  Live Production Ready
                </span>
              ) : goLiveReady ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/90 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                  Keys Ready · Switch DEMO_MODE=false to Go Live
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  Demo Mode Active
                </span>
              )}

              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
                {configuredCount} / {totalCount || 7} connectors configured
              </span>

              <span className="inline-flex items-center gap-1 rounded-full border border-orange-200/80 bg-orange-50 px-2.5 py-0.5 text-[11px] font-semibold text-orange-700">
                Hot-Reload .env Studio
              </span>
            </div>

            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
                Integrations &amp; API Keys Studio
              </h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
                Plug in your Shopify Admin, Meta WhatsApp Cloud API, Google Gemini, Sarvam/Bhashini
                Indic Voice, Supabase, and Valkey credentials. Keys write atomically to{" "}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                  .env
                </code>{" "}
                and hot-reload live without restarting.
              </p>
            </div>

            {/* Readiness Progress Bar */}
            <div className="max-w-xl space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600">
                  Go-Live Readiness Score
                </span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {completionPct}%
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 p-0.5">
                <div
                  className={`h-full rounded-full transition-all duration-500 ease-out ${
                    completionPct >= 80
                      ? "bg-gradient-to-r from-emerald-500 to-teal-500"
                      : completionPct >= 40
                        ? "bg-gradient-to-r from-indigo-500 to-indigo-600"
                        : "bg-gradient-to-r from-amber-500 to-orange-500"
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, completionPct))}%` }}
                />
              </div>
            </div>
          </div>

          {/* Top-right Actions */}
          <div className="flex flex-wrap items-center gap-2.5 xl:justify-end">
            <button
              type="button"
              onClick={() => void handleDownloadEnvTemplate()}
              disabled={downloadingEnv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-xs transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60"
            >
              {downloadingEnv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
              ) : (
                <Download className="h-3.5 w-3.5 text-slate-500" />
              )}
              <span>Download .env Template</span>
            </button>

            <button
              type="button"
              onClick={() => void handleTestAllConnections()}
              disabled={testingAll || providers.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-semibold text-indigo-700 transition-all hover:border-indigo-300 hover:bg-indigo-100/80 active:scale-[0.98] disabled:opacity-60"
            >
              {testingAll ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              <span>{testingAll ? "Probing 7 Connectors..." : "Test All Connections"}</span>
            </button>

            <button
              type="button"
              onClick={openAddStoreModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-600/20 transition-all hover:bg-[#4338CA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/25 active:scale-[0.98]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Store</span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. Interactive 6-Step Go-Live Checklist Strip */}
      {checklist.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-indigo-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                6-Step Go-Live Launch Checklist
              </h2>
            </div>
            <span className="text-xs text-slate-500">
              Click any step to jump straight to its connector card
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {checklist.map((step, index) => (
              <button
                key={step.id}
                type="button"
                onClick={() => handleFocusChecklistProvider(step.provider)}
                className={`group flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-all hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.99] ${
                  step.done
                    ? "border-emerald-200/80 bg-emerald-50/40 hover:border-emerald-300"
                    : "border-slate-200/90 bg-white hover:border-indigo-200"
                }`}
              >
                <div
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                    step.done
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-amber-50 text-amber-600 ring-1 ring-amber-200/80"
                  }`}
                >
                  {step.done ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Clock className="h-3.5 w-3.5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Step {index + 1}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        step.done
                          ? "bg-emerald-100/80 text-emerald-800"
                          : "bg-amber-50 text-amber-700"
                      }`}
                    >
                      {step.done ? "Ready" : "Pending"}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs font-semibold text-slate-900 group-hover:text-indigo-700">
                    {step.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500">
                    {step.description}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 3. 7 Connector Cards Grid */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600" />
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Service Connectors &amp; API Credentials
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate("sandbox")}
                className="text-xs font-semibold text-indigo-600 transition hover:text-indigo-700"
              >
                Verify in WhatsApp Sandbox →
              </button>
            )}
            <button
              type="button"
              onClick={() => void refreshIntegrations()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-50"
            >
              <RefreshCw className="h-3 w-3" />
              Reload
            </button>
          </div>
        </div>

        {providers.length === 0 ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-64 animate-pulse rounded-2xl border border-slate-200/80 bg-white p-5"
              >
                <div className="h-5 w-44 rounded-lg bg-slate-100" />
                <div className="mt-3 h-3 w-3/4 rounded bg-slate-100" />
                <div className="mt-6 space-y-3">
                  <div className="h-9 w-full rounded-xl bg-slate-100" />
                  <div className="h-9 w-full rounded-xl bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {providers.map((provider) => {
              const meta = PROVIDER_META[provider.id] ?? {
                icon: KeyRound,
                accentBg: "bg-slate-100",
                accentText: "text-slate-700",
                categoryLabel: provider.category,
              };
              const Icon = meta.icon;
              const isCollapsed = Boolean(collapsedProviders[provider.id]);
              const isHighlighted = highlightedProvider === provider.id;
              const isTesting = Boolean(testingProviders[provider.id]);
              const isSaving = Boolean(savingProviders[provider.id]);
              const probe = probeResults[provider.id];
              const hasDirtyFields = provider.fields.some((f) => Boolean(dirtyKeys[f.key]));

              return (
                <article
                  key={provider.id}
                  ref={(el) => {
                    providerRefs.current[provider.id] = el;
                  }}
                  className={`flex flex-col rounded-2xl border bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] transition-all duration-300 ${
                    isHighlighted
                      ? "border-indigo-400 ring-4 ring-indigo-500/15"
                      : "border-slate-200/90"
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-5">
                    <div className="flex min-w-0 items-start gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${meta.accentBg} ${meta.accentText}`}
                      >
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-sm font-semibold text-slate-900">
                            {provider.name}
                          </h3>
                          <span className="rounded-md border border-slate-200/80 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                            {meta.categoryLabel}
                          </span>
                          {provider.required_for_live && (
                            <span className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              Required for Live
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-500">
                          {provider.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {provider.docs_url && (
                        <a
                          href={provider.docs_url}
                          target="_blank"
                          rel="noreferrer"
                          title={`Open ${provider.name} documentation`}
                          aria-label={`Open ${provider.name} documentation`}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedProviders((prev) => ({
                            ...prev,
                            [provider.id]: !isCollapsed,
                          }))
                        }
                        aria-label={isCollapsed ? "Expand connector" : "Collapse connector"}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                      >
                        {isCollapsed ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronUp className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Status + Probe Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 px-5 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <ProviderStatusPill status={provider.status} />
                      {hasDirtyFields && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-700">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          Unsaved edits
                        </span>
                      )}
                    </div>
                    {probe ? (
                      <ProbeResultPill result={probe} />
                    ) : (
                      <span className="font-mono text-[10.5px] text-slate-400">
                        Not probed yet
                      </span>
                    )}
                  </div>

                  {/* Fields Body */}
                  {!isCollapsed && (
                    <div className="flex-1 space-y-3.5 p-5">
                      {provider.fields.map((field) => {
                        const inputId = `field-${provider.id}-${field.key}`;
                        const currentVal = draftValues[field.key] ?? "";
                        const isRevealed = Boolean(revealedKeys[field.key]);
                        const options = field.options ?? [];

                        return (
                          <div key={field.key} className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor={inputId}
                                className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"
                              >
                                <span>{field.label}</span>
                                {field.required && (
                                  <span className="text-rose-500" aria-hidden="true">
                                    *
                                  </span>
                                )}
                              </label>
                              <div className="flex items-center gap-1.5">
                                {field.secret && field.configured && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                    <Check className="h-2.5 w-2.5" />
                                    Saved
                                  </span>
                                )}
                                <code className="font-mono text-[10px] text-slate-400">
                                  {field.key}
                                </code>
                              </div>
                            </div>

                            {options.length > 0 && options.length <= 3 ? (
                              <div
                                role="group"
                                aria-label={field.label}
                                className="grid gap-1.5 rounded-xl bg-slate-100 p-1"
                                style={{
                                  gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
                                }}
                              >
                                {options.map((opt) => {
                                  const selected =
                                    (currentVal || field.value_preview || options[0]) === opt;
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => handleFieldChange(field.key, opt)}
                                      className={`rounded-lg px-2.5 py-1.5 font-mono text-xs font-semibold transition-all ${
                                        selected
                                          ? "bg-white text-indigo-700 shadow-xs ring-1 ring-slate-200/80"
                                          : "text-slate-600 hover:text-slate-900"
                                      }`}
                                    >
                                      {opt}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : options.length > 3 ? (
                              <select
                                id={inputId}
                                value={currentVal || field.value_preview || options[0]}
                                onChange={(e) => handleFieldChange(field.key, e.target.value)}
                                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                              >
                                {options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : field.secret ? (
                              <div className="relative">
                                <input
                                  id={inputId}
                                  type={isRevealed ? "text" : "password"}
                                  autoComplete="off"
                                  spellCheck={false}
                                  value={currentVal}
                                  onChange={(e) => handleFieldChange(field.key, e.target.value)}
                                  placeholder={
                                    field.configured && field.value_preview
                                      ? `${field.value_preview} (enter new key to replace)`
                                      : field.placeholder || "Enter secret credential..."
                                  }
                                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-3 pr-10 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRevealedKeys((prev) => ({
                                      ...prev,
                                      [field.key]: !isRevealed,
                                    }))
                                  }
                                  aria-label={isRevealed ? "Hide secret" : "Show secret"}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700"
                                >
                                  {isRevealed ? (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            ) : (
                              <input
                                id={inputId}
                                type="text"
                                spellCheck={false}
                                value={currentVal}
                                onChange={(e) => handleFieldChange(field.key, e.target.value)}
                                placeholder={field.placeholder || ""}
                                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Card Footer */}
                  <div className="mt-auto border-t border-slate-100 bg-slate-50/50 px-5 py-3.5">
                    {probe && (
                      <div
                        className={`mb-3 flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                          probe.ok
                            ? probe.mode === "demo" || probe.mode === "demo_shim" || probe.mode === "demo_simulated"
                              ? "border-amber-200/80 bg-amber-50/70 text-amber-800"
                              : "border-emerald-200/80 bg-emerald-50/70 text-emerald-800"
                            : "border-rose-200/80 bg-rose-50/70 text-rose-800"
                        }`}
                      >
                        <span className="leading-relaxed">{probe.summary}</span>
                        <span className="shrink-0 font-mono font-semibold tabular-nums">
                          {formatMs(probe.latency_ms, 0)}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleTestProvider(provider.id)}
                        disabled={isTesting}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                        ) : (
                          <Zap className="h-3.5 w-3.5 text-indigo-600" />
                        )}
                        <span>{isTesting ? "Testing..." : "Test Connection"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleSaveProvider(provider.id)}
                        disabled={isSaving || !hasDirtyFields}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-[#4338CA] active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
                      >
                        {isSaving ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        <span>{isSaving ? "Saving..." : "Save Keys"}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Meta WhatsApp Webhook Setup & Live HMAC Signature Tester */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
              <Webhook className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Meta WhatsApp Webhook Setup &amp; Live HMAC-SHA256 Tester
                </h2>
                {webhookDiag?.graph_version && (
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600">
                    Graph {webhookDiag.graph_version}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Configure your Meta Developer Console callback URL and verify{" "}
                <code className="font-mono text-[11px] text-slate-700">
                  X-Hub-Signature-256
                </code>{" "}
                signing before receiving live customer messages.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadWebhookDiagnostics()}
            disabled={loadingWebhookDiag}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingWebhookDiag ? "animate-spin text-indigo-600" : ""}`}
            />
            Refresh Diagnostics
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left: Callback URL + Status + Guide */}
          <div className="space-y-4 xl:col-span-6">
            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-slate-800">
                Webhook Callback URL
              </span>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-xs text-slate-800">
                  {webhookDiag?.callback_url || `${window.location.origin}/webhooks/whatsapp`}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCallbackUrl()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="text-[10.5px] font-medium text-slate-500">Verify Token</div>
                <div className="mt-1 flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      webhookDiag?.verify_token_configured ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-900">
                    {webhookDiag?.verify_token_configured ? "Configured" : "Not Set"}
                  </span>
                </div>
                {webhookDiag?.verify_token_preview && (
                  <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                    {webhookDiag.verify_token_preview}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="text-[10.5px] font-medium text-slate-500">Meta App Secret</div>
                <div className="mt-1 flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      webhookDiag?.app_secret_configured ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-900">
                    {webhookDiag?.app_secret_configured ? "Configured" : "Demo Secret"}
                  </span>
                </div>
                {webhookDiag?.app_secret_preview && (
                  <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                    {webhookDiag.app_secret_preview}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="text-[10.5px] font-medium text-slate-500">
                  Subscribed Fields
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {(webhookDiag?.subscribed_fields ?? ["messages"]).map((field) => (
                    <span
                      key={field}
                      className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700"
                    >
                      {field}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Step-by-step Meta Developer Console guide */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-4">
              <div className="text-xs font-semibold text-slate-800">
                Meta Developer Console Setup Steps
              </div>
              <ol className="mt-2.5 space-y-2">
                {(
                  webhookDiag?.steps ?? [
                    "Open Meta App Dashboard -> WhatsApp -> Configuration -> Webhook.",
                    "Set Callback URL to your HTTPS /webhooks/whatsapp endpoint.",
                    "Enter WHATSAPP_VERIFY_TOKEN and click 'Verify and save'.",
                    "Subscribe to the 'messages' field under Webhook fields.",
                  ]
                ).map((step, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-xs text-slate-600">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-100 font-mono text-[10.5px] font-bold text-indigo-700">
                      {i + 1}
                    </span>
                    <span className="leading-relaxed">{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>

          {/* Right: Interactive HMAC-SHA256 Self-Test */}
          <div className="flex flex-col space-y-3 rounded-2xl border border-slate-200/90 bg-slate-50/60 p-4 xl:col-span-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-indigo-600" />
                <h3 className="font-display text-xs font-semibold text-slate-900">
                  Interactive HMAC-SHA256 Self-Test
                </h3>
              </div>
              <span className="font-mono text-[10.5px] text-slate-500">
                {webhookDiag?.hmac_header || "X-Hub-Signature-256"}
              </span>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="hmac-payload-input"
                className="text-[11px] font-semibold text-slate-700"
              >
                Sample Meta Webhook JSON Payload
              </label>
              <textarea
                id="hmac-payload-input"
                rows={7}
                value={hmacPayload}
                onChange={(e) => setHmacPayload(e.target.value)}
                spellCheck={false}
                className="w-full rounded-xl border border-slate-200 bg-white p-3 font-mono text-[11px] leading-relaxed text-slate-800 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="hmac-secret-override"
                className="text-[11px] font-semibold text-slate-700"
              >
                Optional Secret Override
              </label>
              <input
                id="hmac-secret-override"
                type="password"
                autoComplete="off"
                value={hmacSecretOverride}
                onChange={(e) => setHmacSecretOverride(e.target.value)}
                placeholder="Leave blank to sign with configured WHATSAPP_APP_SECRET"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="hmac-signature-input"
                className="text-[11px] font-semibold text-slate-700"
              >
                Optional X-Hub-Signature-256 to Verify
              </label>
              <input
                id="hmac-signature-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={hmacSignature}
                onChange={(e) => setHmacSignature(e.target.value)}
                placeholder="sha256=... (leave blank to compute & self-verify)"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
              />
            </div>

            <button
              type="button"
              onClick={() => void handleTestWebhookHmac()}
              disabled={hmacTesting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#4F46E5] px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-[#4338CA] active:scale-[0.99] disabled:opacity-60"
            >
              {hmacTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              <span>
                {hmacTesting ? "Computing Signature..." : "Verify HMAC-SHA256 Signature"}
              </span>
            </button>

            {hmacResult && (
              <div
                className={`space-y-2 rounded-xl border p-3.5 ${
                  hmacResult.verified
                    ? "border-emerald-200/90 bg-emerald-50/80"
                    : "border-rose-200/90 bg-rose-50/80"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      hmacResult.verified ? "text-emerald-800" : "text-rose-800"
                    }`}
                  >
                    {hmacResult.verified ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <AlertCircle className="h-4 w-4 text-rose-600" />
                    )}
                    {hmacResult.verified
                      ? "HMAC-SHA256 Verified"
                      : "Signature Verification Failed"}
                  </span>
                  <span className="rounded-full bg-white/80 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-slate-700 tabular-nums">
                    {hmacResult.payload_bytes} bytes
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-700">
                  <span className="truncate">{hmacResult.signature_preview}</span>
                  <span className="text-[10.5px] text-slate-500">
                    {hmacResult.using_configured_secret
                      ? "Using live WHATSAPP_APP_SECRET"
                      : "Using demo / override secret"}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 5. Connected Stores Manager + 6. Admin Auth Token Card */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Connected Stores Manager */}
        <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <StoreIcon className="h-4 w-4" />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Connected Shopify &amp; WhatsApp Stores{" "}
                  <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
                    {stores.length}
                  </span>
                </h2>
                <p className="text-[11px] text-slate-500">
                  Multi-tenant storefront routing keyed by Meta WhatsApp Phone Number ID
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={openAddStoreModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4338CA] active:scale-[0.98]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Store
            </button>
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {stores.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No storefronts configured yet. Click <strong>Add Store</strong> to onboard your
                first Shopify + WhatsApp tenant.
              </div>
            ) : (
              stores.map((store, idx) => {
                const storeId = extractStringProp(store, ["store_id", "id"], `store-${idx}`);
                const phoneId = normalizePhoneDigits(
                  extractStringProp(store, ["phone_id", "phone_number_id", "whatsapp_number"])
                );
                const storeName = extractStringProp(
                  store,
                  ["name", "display_name"],
                  "Shopify Storefront"
                );
                const domain = extractStringProp(
                  store,
                  ["domain", "shop_domain"],
                  activeStoreDomain
                );
                const locale = extractStringProp(store, ["locale_default", "locale"], "hi-IN");
                const codTemplate = extractStringProp(store, ["cod_template"], "—");
                const locInfo = localeDisplay(locale);
                const isSelected = storeId === selectedStoreId;
                const isConfirmingDelete = confirmDeletePhoneId === phoneId;
                const isDeleting = deletingPhoneId === phoneId;

                return (
                  <div
                    key={`${storeId}-${phoneId || idx}`}
                    className="flex flex-col gap-3 py-3.5 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {storeName}
                        </span>
                        {isSelected && (
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            Active Store
                          </span>
                        )}
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                            locale === "en-IN"
                              ? "border-indigo-200 bg-indigo-50 text-indigo-700"
                              : "border-orange-200 bg-orange-50 text-orange-700"
                          }`}
                        >
                          {locInfo.script} · {locale}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Globe2 className="h-3 w-3 text-slate-400" />
                          {domain}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3 text-slate-400" />
                          ID: {phoneId || "—"}
                        </span>
                        <span>Template: {codTemplate}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditStoreModal(store)}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700"
                      >
                        Edit
                      </button>

                      {isConfirmingDelete ? (
                        <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1">
                          <button
                            type="button"
                            onClick={() => void handleDeleteStore(phoneId)}
                            disabled={isDeleting}
                            className="text-[11px] font-semibold text-rose-700 hover:underline disabled:opacity-50"
                          >
                            {isDeleting ? "Removing..." : "Confirm"}
                          </button>
                          <span className="text-rose-300">|</span>
                          <button
                            type="button"
                            onClick={() => setConfirmDeletePhoneId(null)}
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePhoneId(phoneId)}
                          disabled={stores.length <= 1 || !phoneId}
                          title={
                            stores.length <= 1
                              ? "At least one store must remain connected"
                              : `Delete ${storeName}`
                          }
                          aria-label={`Delete ${storeName}`}
                          className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-35"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Console Admin Auth Token Utility Card */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.07)] xl:col-span-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
                  <Lock className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Console Admin Auth Token
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Live production Bearer authentication
                  </p>
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                  authToken
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 bg-slate-100 text-slate-600"
                }`}
              >
                {authToken ? "Active" : "Not Set"}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-500">
              When <code className="font-mono text-[11px] text-slate-700">DEMO_MODE=false</code>{" "}
              and <code className="font-mono text-[11px] text-slate-700">ADMIN_API_TOKEN</code> is
              configured, paste your Bearer token here so this browser authenticates every admin
              API call.
            </p>

            <form onSubmit={handleSaveAdminToken} className="space-y-3">
              <div className="relative">
                <input
                  type={showAdminToken ? "text" : "password"}
                  autoComplete="off"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste ADMIN_API_TOKEN..."
                  aria-label="Console Admin API Bearer Token"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-3 pr-10 font-mono text-xs text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
                <button
                  type="button"
                  onClick={() => setShowAdminToken((v) => !v)}
                  aria-label={showAdminToken ? "Hide admin token" : "Show admin token"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700"
                >
                  {showAdminToken ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 active:scale-[0.98]"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save to Browser
                </button>
                <button
                  type="button"
                  onClick={handleClearAdminToken}
                  disabled={!authToken && !tokenInput}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                >
                  Clear
                </button>
              </div>
            </form>
          </div>

          <div className="mt-4 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
            Stored in this browser&apos;s <code className="font-mono">localStorage</code> and sent
            via <code className="font-mono">Authorization: Bearer</code> header for API &amp; CSV
            requests.
          </div>
        </section>
      </div>

      {/* Add / Edit Store Onboarding Modal */}
      {storeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setStoreModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="store-modal-title"
            className="modal-in w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white">
                  <StoreIcon className="h-4 w-4" />
                </div>
                <div>
                  <h3
                    id="store-modal-title"
                    className="font-display text-sm font-semibold text-slate-900"
                  >
                    {editingStorePhoneId ? "Edit Storefront Tenant" : "Onboard New Shopify Store"}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Connect a Shopify Admin domain with its Meta WhatsApp Phone Number ID
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStoreModalOpen(false)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitStoreModal(e)} className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="store-phone-id"
                    className="text-xs font-semibold text-slate-800"
                  >
                    WhatsApp Phone Number ID <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="store-phone-id"
                    type="text"
                    required
                    value={storeForm.phone_number_id}
                    onChange={(e) =>
                      setStoreForm((f) => ({ ...f, phone_number_id: e.target.value }))
                    }
                    placeholder="123456789012345"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="store-name" className="text-xs font-semibold text-slate-800">
                    Store Display Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="store-name"
                    type="text"
                    required
                    value={storeForm.name}
                    onChange={(e) => setStoreForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Kaveri Looms & Botanics"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="store-domain" className="text-xs font-semibold text-slate-800">
                  Shopify Store Domain <span className="text-rose-500">*</span>
                </label>
                <input
                  id="store-domain"
                  type="text"
                  required
                  value={storeForm.domain}
                  onChange={(e) => setStoreForm((f) => ({ ...f, domain: e.target.value }))}
                  placeholder="your-brand.myshopify.com"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="store-locale" className="text-xs font-semibold text-slate-800">
                    Default Vernacular Locale
                  </label>
                  <select
                    id="store-locale"
                    value={storeForm.locale}
                    onChange={(e) => setStoreForm((f) => ({ ...f, locale: e.target.value }))}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  >
                    {LOCALE_OPTIONS.map((loc) => (
                      <option key={loc.code} value={loc.code}>
                        {loc.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="store-cod-template"
                    className="text-xs font-semibold text-slate-800"
                  >
                    COD Utility Template
                  </label>
                  <input
                    id="store-cod-template"
                    type="text"
                    value={storeForm.cod_template}
                    onChange={(e) =>
                      setStoreForm((f) => ({ ...f, cod_template: e.target.value }))
                    }
                    placeholder="cod_confirmation"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-3">
                <div className="text-[11px] font-semibold text-slate-700">
                  Optional Live API Tokens (leave blank to configure later)
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="store-shopify-token"
                    className="text-[11px] font-medium text-slate-600"
                  >
                    Shopify Admin Token
                  </label>
                  <div className="relative">
                    <input
                      id="store-shopify-token"
                      type={showModalShopifyTok ? "text" : "password"}
                      autoComplete="off"
                      value={storeForm.shopify_token}
                      onChange={(e) =>
                        setStoreForm((f) => ({ ...f, shopify_token: e.target.value }))
                      }
                      placeholder="shpat_..."
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-3 pr-9 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowModalShopifyTok((v) => !v)}
                      aria-label="Toggle Shopify token visibility"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:text-slate-700"
                    >
                      {showModalShopifyTok ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="store-wa-token"
                    className="text-[11px] font-medium text-slate-600"
                  >
                    WhatsApp Cloud API Token
                  </label>
                  <div className="relative">
                    <input
                      id="store-wa-token"
                      type={showModalWaTok ? "text" : "password"}
                      autoComplete="off"
                      value={storeForm.wa_token}
                      onChange={(e) =>
                        setStoreForm((f) => ({ ...f, wa_token: e.target.value }))
                      }
                      placeholder="EAAG..."
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-3 pr-9 font-mono text-xs text-slate-900 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowModalWaTok((v) => !v)}
                      aria-label="Toggle WhatsApp token visibility"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:text-slate-700"
                    >
                      {showModalWaTok ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => setStoreModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingStore}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4338CA] active:scale-[0.98] disabled:opacity-60"
                >
                  {savingStore ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {savingStore
                      ? "Saving Store..."
                      : editingStorePhoneId
                        ? "Update Store"
                        : "Connect Store"}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
