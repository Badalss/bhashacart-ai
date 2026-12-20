import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  api,
  getAdminToken,
  setAdminToken,
  type SaveIntegrationsPayload,
} from "./api";
import type {
  ActionItem,
  AuthErrorKind,
  BootstrapResponse,
  Campaign,
  CampaignBatchRequest,
  ConversationMessage,
  ConversationThread,
  DeepLinkTarget,
  FaqItem,
  FaqPayload,
  FaqTestMatchRequest,
  FaqTestMatchResponse,
  HandoffItem,
  IntegrationsSnapshot,
  Locale,
  MetricsResponse,
  OverviewResponse,
  ProviderTestResult,
  SandboxOrder,
  SandboxTurnResponse,
  SseStatus,
  StoreInfo,
  StoresResponse,
  StoreUpsertPayload,
} from "./types";

export interface ToastItem {
  id: string;
  tone: "success" | "info" | "warning" | "error";
  title: string;
  description?: string;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

export interface UIContextValue {
  syncing: boolean;
  sseStatus: SseStatus;
  error: string | null;
  authError: AuthErrorKind;
  deepLink: DeepLinkTarget | null;
  setDeepLink: (target: DeepLinkTarget | null) => void;
  clearDeepLink: () => void;
  authToken: string;
  setAuthToken: (token: string | null) => void;
}

export interface SandboxBusContextValue {
  sandboxPendingScenario: string | null;
  triggerSandboxScenario: (scenarioId: string) => void;
  consumeSandboxScenario: () => string | null;
  clearSandboxPendingScenario: () => void;
}

export type ExportResource =
  | "orders"
  | "campaigns"
  | "handoffs"
  | "actions"
  | "faqs";

export interface DataStoreValue {
  hydrated: boolean;
  error: string | null;
  authError: AuthErrorKind;
  demoMode: boolean;
  overview: OverviewResponse | null;
  storesData: StoresResponse | null;
  activeStore: StoreInfo | null;
  selectedStoreId: string;
  setSelectedStoreId: (id: string) => void;
  metrics: MetricsResponse | null;
  faqs: FaqItem[];
  handoffs: HandoffItem[];
  actions: ActionItem[];
  campaigns: Campaign[];
  orders: SandboxOrder[];
  conversations: ConversationThread[];
  integrations: IntegrationsSnapshot | null;

  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;

  setDeepLink: (target: DeepLinkTarget | null) => void;
  clearDeepLink: () => void;
  setAuthToken: (token: string | null) => void;

  refreshAll: (silent?: boolean) => Promise<void>;
  refreshMetrics: () => Promise<void>;
  refreshIntegrations: () => Promise<IntegrationsSnapshot | null>;

  resolveHandoff: (eventId: string, resolutionNote: string) => Promise<void>;
  reconcileAction: (
    token: string,
    providerId: string,
    reconciliationStatus: string
  ) => Promise<void>;
  createFaq: (payload: FaqPayload) => Promise<FaqItem>;
  updateFaq: (faqId: string, payload: FaqPayload) => Promise<FaqItem>;
  deleteFaq: (faqId: string) => Promise<void>;
  testFaqMatch: (payload: FaqTestMatchRequest) => Promise<FaqTestMatchResponse>;
  launchCampaignBatch: (payload: CampaignBatchRequest) => Promise<void>;

  sendAgentReply: (
    sender: string,
    body: string,
    locale?: Locale
  ) => Promise<ConversationThread | null>;
  manualConfirmCod: (orderName: string) => Promise<SandboxOrder | null>;
  updateOrderTags: (
    orderName: string,
    addTags?: string[],
    removeTags?: string[]
  ) => Promise<SandboxOrder | null>;
  saveIntegrations: (
    payload: SaveIntegrationsPayload
  ) => Promise<IntegrationsSnapshot | null>;
  testIntegration: (
    providerId: string,
    overrides?: Record<string, string>
  ) => Promise<ProviderTestResult>;
  upsertStore: (payload: StoreUpsertPayload) => Promise<StoreInfo | null>;
  deleteStore: (phoneNumberId: string) => Promise<void>;
  getExportUrl: (resource: ExportResource, storeId?: string) => string;
  downloadExport: (resource: ExportResource, storeId?: string) => Promise<void>;

  triggerSandboxScenario: (scenarioId: string) => void;
  consumeSandboxScenario: () => string | null;
  clearSandboxPendingScenario: () => void;
  sendSandboxMessage: (
    sender: string,
    text: string
  ) => Promise<SandboxTurnResponse>;
  sendSandboxVoice: (
    sender: string,
    transcript: string,
    detected_locale: string,
    confidence: number
  ) => Promise<SandboxTurnResponse>;
  sendSandboxButton: (
    sender: string,
    button_id: string,
    button_title: string
  ) => Promise<SandboxTurnResponse>;
  resetSandbox: () => Promise<void>;
}

/**
 * Backwards-compatible composite shape for `useConsoleStore()`.
 * Intentionally does NOT subscribe to ToastContext or UIContext (`syncing`/`sseStatus`),
 * so toast pops and background sync pulses never re-render heavy views.
 */
export interface ConsoleStoreValue extends DataStoreValue {
  syncing: boolean;
  toasts: ToastItem[];
  sandboxPendingScenario: string | null;
}

const ToastContext = createContext<ToastContextValue | null>(null);
const UIContext = createContext<UIContextValue | null>(null);
const SandboxBusContext = createContext<SandboxBusContextValue | null>(null);
const DataContext = createContext<DataStoreValue | null>(null);

const SSE_REFRESH_EVENTS = [
  "sandbox_turn",
  "handoff_resolved",
  "action_reconciled",
  "campaign_dispatched",
  "faq_updated",
  "order_updated",
  "conversation_updated",
  "integration_updated",
  "store_updated",
  "sandbox_reset",
] as const;

const VISIBILITY_STALE_MS = 15_000;
const SSE_DEBOUNCE_MS = 250;
const EMPTY_TOASTS: ToastItem[] = [];

function unwrapFaq(res: FaqItem | { faq: FaqItem }): FaqItem {
  return "faq" in res && res.faq ? res.faq : (res as FaqItem);
}

function unwrapOrder(
  res: ({ order?: SandboxOrder } & Partial<SandboxOrder>) | null | undefined
): SandboxOrder | null {
  if (!res) return null;
  if (res.order && typeof res.order === "object") return res.order;
  if (typeof res.name === "string" && typeof res.id === "string") {
    return res as SandboxOrder;
  }
  return null;
}

function unwrapConversation(
  res:
    | ({
        conversation?: ConversationThread;
        thread?: ConversationThread;
      } & Partial<ConversationThread>)
    | null
    | undefined
): ConversationThread | null {
  if (!res) return null;
  if (res.conversation && typeof res.conversation === "object") {
    return res.conversation;
  }
  if (res.thread && typeof res.thread === "object") {
    return res.thread;
  }
  if (typeof res.sender === "string" && Array.isArray(res.messages)) {
    return res as ConversationThread;
  }
  return null;
}

function unwrapSnapshot(
  res:
    | ({
        snapshot?: IntegrationsSnapshot;
        integrations?: IntegrationsSnapshot;
      } & Partial<IntegrationsSnapshot>)
    | null
    | undefined
): IntegrationsSnapshot | null {
  if (!res) return null;
  if (res.snapshot && Array.isArray(res.snapshot.providers)) return res.snapshot;
  if (res.integrations && Array.isArray(res.integrations.providers)) {
    return res.integrations;
  }
  if (Array.isArray(res.providers)) return res as IntegrationsSnapshot;
  return null;
}

function unwrapStore(
  res: ({ store?: StoreInfo } & Partial<StoreInfo>) | null | undefined
): StoreInfo | null {
  if (!res) return null;
  if (res.store && typeof res.store === "object") return res.store;
  if (res.store_id || res.id || res.phone_number_id) return res as StoreInfo;
  return null;
}

function normalizeOrderName(name: string): string {
  const clean = name.trim();
  return clean.startsWith("#") ? clean : `#${clean}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail || err.message || fallback;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

function classifyAuthError(err: unknown): AuthErrorKind {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 401 || err.status === 403) {
    return "unauthorized";
  }
  if (err.status === 503 && /ADMIN_API_TOKEN/i.test(err.detail || err.message)) {
    return "admin_token_missing";
  }
  return null;
}

async function fetchBootstrapWithFallback(
  storeId?: string
): Promise<Partial<BootstrapResponse>> {
  try {
    return await api.getBootstrap(storeId || undefined);
  } catch (err) {
    if (!(err instanceof ApiError) || ![404, 405, 501].includes(err.status)) {
      throw err;
    }
  }

  const sid = storeId || undefined;
  const [
    overviewRes,
    storesRes,
    metricsRes,
    faqsRes,
    handoffsRes,
    actionsRes,
    campaignsRes,
    ordersRes,
    conversationsRes,
    integrationsRes,
  ] = await Promise.allSettled([
    api.getOverview(sid),
    api.getStores(),
    api.getMetrics(),
    api.getFaqs(sid ? { store_id: sid } : undefined),
    api.getHandoffs("all", sid),
    api.getActions(sid),
    api.getCampaigns(sid),
    api.getSandboxOrders(sid),
    api.getConversations(sid),
    api.getIntegrations(sid),
  ]);

  const anyFulfilled = [
    overviewRes,
    storesRes,
    metricsRes,
    faqsRes,
    handoffsRes,
    actionsRes,
    campaignsRes,
    ordersRes,
    conversationsRes,
    integrationsRes,
  ].some((r) => r.status === "fulfilled");

  if (!anyFulfilled) {
    const firstErr =
      overviewRes.status === "rejected" ? overviewRes.reason : null;
    throw firstErr instanceof Error
      ? firstErr
      : new Error("Unable to reach BhashaCart API");
  }

  return {
    overview:
      overviewRes.status === "fulfilled" ? overviewRes.value : undefined,
    stores: storesRes.status === "fulfilled" ? storesRes.value : undefined,
    metrics: metricsRes.status === "fulfilled" ? metricsRes.value : undefined,
    faqs: faqsRes.status === "fulfilled" ? faqsRes.value.faqs : undefined,
    handoffs:
      handoffsRes.status === "fulfilled"
        ? handoffsRes.value.handoffs
        : undefined,
    actions:
      actionsRes.status === "fulfilled" ? actionsRes.value.actions : undefined,
    campaigns:
      campaignsRes.status === "fulfilled"
        ? campaignsRes.value.campaigns
        : undefined,
    orders:
      ordersRes.status === "fulfilled" ? ordersRes.value.orders : undefined,
    conversations:
      conversationsRes.status === "fulfilled"
        ? conversationsRes.value.conversations
        : undefined,
    integrations:
      integrationsRes.status === "fulfilled"
        ? integrationsRes.value
        : undefined,
  };
}

export function ConsoleStoreProvider({ children }: { children: ReactNode }) {
  // Data domain state
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [storesData, setStoresData] = useState<StoresResponse | null>(null);
  const [selectedStoreId, setSelectedStoreIdState] = useState<string>("");
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffItem[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [orders, setOrders] = useState<SandboxOrder[]>([]);
  const [conversations, setConversations] = useState<ConversationThread[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationsSnapshot | null>(
    null
  );

  // Toast domain state (isolated)
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // UI domain state (isolated)
  const [syncing, setSyncing] = useState(false);
  const [sseStatus, setSseStatus] = useState<SseStatus>(() =>
    typeof navigator !== "undefined" && navigator.onLine === false
      ? "offline"
      : "reconnecting"
  );
  const [authError, setAuthError] = useState<AuthErrorKind>(null);
  const [deepLink, setDeepLinkState] = useState<DeepLinkTarget | null>(null);
  const [authToken, setAuthTokenState] = useState<string>(() => getAdminToken());

  // Sandbox bus state (isolated)
  const [sandboxPendingScenario, setSandboxPendingScenario] = useState<
    string | null
  >(null);
  const sandboxPendingRef = useRef<string | null>(null);

  const mountedRef = useRef(true);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const inflightRefreshRef = useRef<Promise<void> | null>(null);
  const dirtyRefreshRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const sseDebounceTimerRef = useRef<number | null>(null);
  const lastSyncedAtRef = useRef<number>(0);

  const stateRef = useRef({
    overview,
    storesData,
    faqs,
    handoffs,
    actions,
    campaigns,
    orders,
    conversations,
    integrations,
    selectedStoreId,
  });
  stateRef.current = {
    overview,
    storesData,
    faqs,
    handoffs,
    actions,
    campaigns,
    orders,
    conversations,
    integrations,
    selectedStoreId,
  };

  useEffect(() => {
    mountedRef.current = true;
    const timers = toastTimersRef.current;
    return () => {
      mountedRef.current = false;
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
      if (sseDebounceTimerRef.current !== null) {
        window.clearTimeout(sseDebounceTimerRef.current);
        sseDebounceTimerRef.current = null;
      }
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    const timerId = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      if (mountedRef.current) {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }
    }, 4200);
    toastTimersRef.current.set(id, timerId);
  }, []);

  const setDeepLink = useCallback((target: DeepLinkTarget | null) => {
    setDeepLinkState(target);
  }, []);

  const clearDeepLink = useCallback(() => {
    setDeepLinkState(null);
  }, []);

  const applyBootstrap = useCallback((data: Partial<BootstrapResponse>) => {
    if (data.overview !== undefined) setOverview(data.overview);
    if (data.stores !== undefined) {
      setStoresData(data.stores);
      const list = data.stores.stores ?? [];
      if (list.length > 0) {
        const firstId = list[0].store_id ?? list[0].id ?? "";
        setSelectedStoreIdState((curr) => {
          const stillExists =
            curr &&
            list.some(
              (s) =>
                s.store_id === curr ||
                s.id === curr ||
                s.phone_number_id === curr ||
                s.phone_id === curr
            );
          const next = stillExists ? curr : firstId;
          stateRef.current.selectedStoreId = next;
          return next;
        });
      }
    }
    if (data.metrics !== undefined) setMetrics(data.metrics);
    if (data.faqs !== undefined) setFaqs(data.faqs);
    if (data.handoffs !== undefined) setHandoffs(data.handoffs);
    if (data.actions !== undefined) setActions(data.actions);
    if (data.campaigns !== undefined) setCampaigns(data.campaigns);
    if (data.orders !== undefined) setOrders(data.orders);
    if (data.conversations !== undefined) setConversations(data.conversations);
    if (data.integrations !== undefined) setIntegrations(data.integrations);
  }, []);

  const refreshAll = useCallback(
    async (silent = false): Promise<void> => {
      if (inflightRefreshRef.current) {
        dirtyRefreshRef.current = true;
        return inflightRefreshRef.current;
      }

      const run = (async () => {
        if (mountedRef.current) {
          setSyncing(true);
        }
        try {
          let currentSilent = silent;
          // Loop at most once more when coalesced dirty refreshes arrive during flight
          for (;;) {
            dirtyRefreshRef.current = false;
            const requestStoreId = stateRef.current.selectedStoreId || "";
            const seq = ++refreshSeqRef.current;
            try {
              const data = await fetchBootstrapWithFallback(
                requestStoreId || undefined
              );
              if (!mountedRef.current) return;
              if (
                seq !== refreshSeqRef.current ||
                (stateRef.current.selectedStoreId || "") !== requestStoreId
              ) {
                dirtyRefreshRef.current = true;
                currentSilent = true;
                continue;
              }
              applyBootstrap(data);
              setError(null);
              setAuthError(null);
              lastSyncedAtRef.current = Date.now();
            } catch (err) {
              if (!mountedRef.current) return;
              if (
                seq !== refreshSeqRef.current ||
                (stateRef.current.selectedStoreId || "") !== requestStoreId
              ) {
                dirtyRefreshRef.current = true;
                currentSilent = true;
                continue;
              }
              const msg = getErrorMessage(err, "Unable to reach BhashaCart API");
              const authKind = classifyAuthError(err);
              setAuthError(authKind);
              setError(msg);
              if (!currentSilent) {
                pushToast({
                  tone: "error",
                  title: authKind ? "Authentication required" : "Sync failed",
                  description: msg,
                });
              }
            } finally {
              if (mountedRef.current) {
                setHydrated(true);
              }
            }

            if (!mountedRef.current || !dirtyRefreshRef.current) {
              break;
            }
            currentSilent = true;
          }
        } finally {
          inflightRefreshRef.current = null;
          if (mountedRef.current) {
            setSyncing(false);
          }
        }
      })();

      inflightRefreshRef.current = run;
      return run;
    },
    [applyBootstrap, pushToast]
  );

  const setSelectedStoreId = useCallback(
    (id: string) => {
      refreshSeqRef.current += 1;
      stateRef.current.selectedStoreId = id;
      setSelectedStoreIdState(id);
      void refreshAll(true);
    },
    [refreshAll]
  );

  const setAuthToken = useCallback(
    (token: string | null) => {
      const clean = (token ?? "").trim();
      setAdminToken(clean || null);
      setAuthTokenState(clean);
      setAuthError(null);
      void refreshAll(true);
    },
    [refreshAll]
  );

  const refreshMetrics = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await api.getMetrics();
      if (!mountedRef.current) return;
      setMetrics(res);
    } catch (err) {
      if (!mountedRef.current) return;
      pushToast({
        tone: "error",
        title: "Metrics refresh failed",
        description: getErrorMessage(err, "Could not fetch latency telemetry"),
      });
    } finally {
      if (mountedRef.current) {
        setSyncing(false);
      }
    }
  }, [pushToast]);

  const refreshIntegrations = useCallback(async (): Promise<IntegrationsSnapshot | null> => {
    try {
      const storeId = stateRef.current.selectedStoreId || undefined;
      const snap = await api.getIntegrations(storeId);
      if (mountedRef.current) {
        setIntegrations(snap);
      }
      return snap;
    } catch (err) {
      if (mountedRef.current) {
        pushToast({
          tone: "error",
          title: "Integrations refresh failed",
          description: getErrorMessage(err, "Could not load integrations snapshot"),
        });
      }
      return null;
    }
  }, [pushToast]);

  // Initial hydration
  useEffect(() => {
    void refreshAll(true);
  }, [refreshAll]);

  // Real-time SSE EventSource subscription with 250ms debounced silent revalidation
  useEffect(() => {
    if (typeof EventSource === "undefined") {
      setSseStatus("offline");
      return;
    }

    const scheduleRefresh = () => {
      if (sseDebounceTimerRef.current !== null) {
        window.clearTimeout(sseDebounceTimerRef.current);
      }
      sseDebounceTimerRef.current = window.setTimeout(() => {
        sseDebounceTimerRef.current = null;
        if (mountedRef.current) {
          void refreshAll(true);
        }
      }, SSE_DEBOUNCE_MS);
    };

    const url = api.getStreamUrl(selectedStoreId || undefined);
    const es = new EventSource(url);

    const onConnected = () => {
      if (mountedRef.current) {
        setSseStatus("connected");
      }
    };

    es.onopen = onConnected;
    es.addEventListener("connected", onConnected);

    const onDomainEvent = () => {
      if (mountedRef.current) {
        setSseStatus("connected");
        scheduleRefresh();
      }
    };

    for (const evtName of SSE_REFRESH_EVENTS) {
      es.addEventListener(evtName, onDomainEvent);
    }

    es.onerror = () => {
      if (!mountedRef.current) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setSseStatus("offline");
      } else {
        setSseStatus("reconnecting");
      }
    };

    const onOnline = () => {
      if (mountedRef.current) {
        setSseStatus("reconnecting");
        void refreshAll(true);
      }
    };
    const onOffline = () => {
      if (mountedRef.current) {
        setSseStatus("offline");
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      es.removeEventListener("connected", onConnected);
      for (const evtName of SSE_REFRESH_EVENTS) {
        es.removeEventListener(evtName, onDomainEvent);
      }
      es.close();
      if (sseDebounceTimerRef.current !== null) {
        window.clearTimeout(sseDebounceTimerRef.current);
        sseDebounceTimerRef.current = null;
      }
    };
  }, [selectedStoreId, authToken, refreshAll]);

  // Tab visibility revalidation when returning after >15s away
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSyncedAtRef.current > VISIBILITY_STALE_MS) {
        void refreshAll(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshAll]);

  // --- Optimistic Mutations ---

  const resolveHandoff = useCallback(
    async (eventId: string, resolutionNote: string) => {
      const prevHandoffs = stateRef.current.handoffs;
      const prevOverview = stateRef.current.overview;
      const target = prevHandoffs.find((h) => h.event_id === eventId);
      const wasOpen = target ? !target.resolved_at : true;
      const nowIso = new Date().toISOString();

      setHandoffs((prev) =>
        prev.map((h) =>
          h.event_id === eventId
            ? { ...h, resolved_at: nowIso, resolution_note: resolutionNote }
            : h
        )
      );
      if (wasOpen) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                kpis: {
                  ...prev.kpis,
                  open_handoffs: Math.max(0, prev.kpis.open_handoffs - 1),
                },
              }
            : prev
        );
      }

      pushToast({
        tone: "success",
        title: "Handoff resolved",
        description: `Escalation ${eventId.slice(0, 12)} marked closed.`,
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        await api.resolveHandoff(eventId, resolutionNote, sid);
        void refreshAll(true);
      } catch (err) {
        if (mountedRef.current) {
          setHandoffs(prevHandoffs);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "Failed to resolve handoff",
            description: getErrorMessage(err, "Reverted optimistic change"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const reconcileAction = useCallback(
    async (token: string, providerId: string, reconciliationStatus: string) => {
      const prevActions = stateRef.current.actions;
      const prevOverview = stateRef.current.overview;
      const target = prevActions.find((a) => a.token === token);
      const normalizedNext = reconciliationStatus.toLowerCase();
      const wasPending = target
        ? !["reconciled", "resolved", "completed"].includes(
            target.reconciliation_status.toLowerCase()
          )
        : true;
      const isNowSettled = ["reconciled", "resolved", "completed"].includes(
        normalizedNext
      );
      const nowIso = new Date().toISOString();

      setActions((prev) =>
        prev.map((a) =>
          a.token === token
            ? {
                ...a,
                provider_id: providerId || a.provider_id,
                reconciliation_status: reconciliationStatus,
                completed_at: a.completed_at ?? nowIso,
              }
            : a
        )
      );
      if (wasPending && isNowSettled) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                kpis: {
                  ...prev.kpis,
                  pending_reconciliations: Math.max(
                    0,
                    prev.kpis.pending_reconciliations - 1
                  ),
                },
              }
            : prev
        );
      }

      pushToast({
        tone: "success",
        title: "Action reconciled",
        description: `${token.slice(0, 12)} → ${reconciliationStatus}`,
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        await api.reconcileAction(
          token,
          {
            provider_id: providerId,
            reconciliation_status: reconciliationStatus,
          },
          sid
        );
        void refreshAll(true);
      } catch (err) {
        if (mountedRef.current) {
          setActions(prevActions);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "Reconciliation failed",
            description: getErrorMessage(err, "Reverted ledger entry"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const createFaq = useCallback(
    async (payload: FaqPayload): Promise<FaqItem> => {
      const prevFaqs = stateRef.current.faqs;
      const prevOverview = stateRef.current.overview;
      const tempId = `temp-faq-${Date.now()}`;
      const storeId =
        stateRef.current.selectedStoreId ||
        prevOverview?.store?.store_id ||
        prevOverview?.store?.id ||
        "demo-store";

      const optimisticFaq: FaqItem = {
        faq_id: tempId,
        store_id: String(storeId),
        locale: payload.locale,
        topic: payload.topic,
        question: payload.question,
        answer: payload.answer,
        embedding_model: "gemini-embedding-001",
        cached: false,
      };

      setFaqs((prev) => [optimisticFaq, ...prev]);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              kpis: { ...prev.kpis, faq_count: prev.kpis.faq_count + 1 },
            }
          : prev
      );

      pushToast({
        tone: "success",
        title: "FAQ added",
        description: `${payload.locale} · ${payload.topic}`,
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.createFaq(payload, sid);
        const created = unwrapFaq(res);
        if (mountedRef.current) {
          setFaqs((prev) =>
            prev.map((f) => (f.faq_id === tempId ? created : f))
          );
        }
        void refreshAll(true);
        return created;
      } catch (err) {
        if (mountedRef.current) {
          setFaqs(prevFaqs);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "Failed to create FAQ",
            description: getErrorMessage(err, "Reverted FAQ list"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const updateFaq = useCallback(
    async (faqId: string, payload: FaqPayload): Promise<FaqItem> => {
      const prevFaqs = stateRef.current.faqs;

      setFaqs((prev) =>
        prev.map((f) => (f.faq_id === faqId ? { ...f, ...payload } : f))
      );

      pushToast({
        tone: "success",
        title: "FAQ updated",
        description: `${payload.locale} · ${payload.topic}`,
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.updateFaq(faqId, payload, sid);
        const updated = unwrapFaq(res);
        if (mountedRef.current) {
          setFaqs((prev) =>
            prev.map((f) => (f.faq_id === faqId ? updated : f))
          );
        }
        void refreshAll(true);
        return updated;
      } catch (err) {
        if (mountedRef.current) {
          setFaqs(prevFaqs);
          pushToast({
            tone: "error",
            title: "Failed to update FAQ",
            description: getErrorMessage(err, "Reverted FAQ edits"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const deleteFaq = useCallback(
    async (faqId: string) => {
      const prevFaqs = stateRef.current.faqs;
      const prevOverview = stateRef.current.overview;

      setFaqs((prev) => prev.filter((f) => f.faq_id !== faqId));
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              kpis: {
                ...prev.kpis,
                faq_count: Math.max(0, prev.kpis.faq_count - 1),
              },
            }
          : prev
      );

      pushToast({
        tone: "info",
        title: "FAQ deleted",
        description: "Removed from multilingual semantic cache.",
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        await api.deleteFaq(faqId, sid);
        void refreshAll(true);
      } catch (err) {
        if (mountedRef.current) {
          setFaqs(prevFaqs);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "Failed to delete FAQ",
            description: getErrorMessage(err, "Restored FAQ entry"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const testFaqMatch = useCallback(
    async (payload: FaqTestMatchRequest): Promise<FaqTestMatchResponse> => {
      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        return await api.testFaqMatch(payload, sid);
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Semantic match test failed",
          description: getErrorMessage(err, "Check embedding backend health"),
        });
        throw err;
      }
    },
    [pushToast]
  );

  const launchCampaignBatch = useCallback(
    async (payload: CampaignBatchRequest) => {
      const prevCampaigns = stateRef.current.campaigns;
      const prevOverview = stateRef.current.overview;
      const nowIso = new Date().toISOString();
      const optedInCount = payload.items.filter((i) => i.opted_in).length;
      const skippedCount = payload.items.length - optedInCount;
      const storeId =
        stateRef.current.selectedStoreId ||
        prevOverview?.store?.store_id ||
        prevOverview?.store?.id ||
        "demo-store";

      const optimisticCampaign: Campaign = {
        campaign_id: payload.campaign_id,
        store_id: String(storeId),
        created_at: nowIso,
        total: payload.items.length,
        sent: optedInCount,
        confirmed: 0,
        skipped: skippedCount,
        items: payload.items.map((item) => ({
          order_name: item.order_name,
          recipient: item.recipient,
          opted_in: item.opted_in,
          status: item.opted_in ? "sent" : "skipped",
          updated_at: nowIso,
        })),
      };

      setCampaigns((prev) => [
        optimisticCampaign,
        ...prev.filter((c) => c.campaign_id !== payload.campaign_id),
      ]);
      if (optedInCount > 0) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                kpis: {
                  ...prev.kpis,
                  cod_sent_count: prev.kpis.cod_sent_count + optedInCount,
                },
              }
            : prev
        );
      }

      pushToast({
        tone: "success",
        title: `Campaign "${payload.campaign_id}" launched`,
        description: `${optedInCount} sent · ${skippedCount} skipped`,
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        await api.launchCampaignBatch(payload, sid);
        void refreshAll(true);
      } catch (err) {
        if (mountedRef.current) {
          setCampaigns(prevCampaigns);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "Campaign dispatch failed",
            description: getErrorMessage(err, "Reverted optimistic batch"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  // --- New Optimistic Operations (Conversations, Orders, Integrations, Stores) ---

  const sendAgentReply = useCallback(
    async (
      sender: string,
      body: string,
      locale?: Locale
    ): Promise<ConversationThread | null> => {
      const prevConversations = stateRef.current.conversations;
      const nowIso = new Date().toISOString();
      const optimisticMsg: ConversationMessage = {
        id: `temp-agent-${Date.now()}`,
        direction: "outbound",
        channel: "agent",
        locale: locale ?? "en-IN",
        body,
        transcript: null,
        intent: "agent_reply",
        latency_ms: null,
        created_at: nowIso,
      };

      setConversations((prev) => {
        const exists = prev.some((t) => t.sender === sender);
        if (!exists) return prev;
        return prev
          .map((thread) =>
            thread.sender === sender
              ? {
                  ...thread,
                  status:
                    thread.status === "needs_human" ? "resolved" : thread.status,
                  unread_count: 0,
                  updated_at: nowIso,
                  messages: [...thread.messages, optimisticMsg],
                }
              : thread
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.sendAgentReply(sender, body, locale, sid);
        const serverThread = unwrapConversation(res);
        const serverMessage =
          res?.message ??
          (serverThread?.messages?.length === 1
            ? serverThread.messages[0]
            : undefined);

        let mergedThread: ConversationThread | null = serverThread;
        if (mountedRef.current) {
          setConversations((prev) => {
            const existing = prev.find(
              (t) =>
                t.sender === sender ||
                (serverThread ? t.sender === serverThread.sender : false)
            );
            const serverHasFullHistory = Boolean(
              serverThread &&
                (!existing ||
                  serverThread.messages.length >= existing.messages.length)
            );

            if (existing && !serverHasFullHistory) {
              const incomingMsg = serverMessage ?? optimisticMsg;
              const dedupedMessages = [
                ...existing.messages.filter(
                  (m) => m.id !== optimisticMsg.id && m.id !== incomingMsg.id
                ),
                incomingMsg,
              ];
              const nextThread: ConversationThread = {
                ...existing,
                status:
                  existing.status === "needs_human" ? "resolved" : existing.status,
                last_intent: incomingMsg.intent || existing.last_intent,
                unread_count: 0,
                updated_at: incomingMsg.created_at || nowIso,
                messages: dedupedMessages,
              };
              mergedThread = nextThread;
              return prev
                .map((t) => (t.sender === existing.sender ? nextThread : t))
                .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            }

            if (serverThread) {
              const cleanedThread: ConversationThread = {
                ...serverThread,
                messages: serverThread.messages.filter(
                  (m) => m.id !== optimisticMsg.id
                ),
              };
              mergedThread = cleanedThread;
              const exists = prev.some((t) => t.sender === cleanedThread.sender);
              const next = exists
                ? prev.map((t) =>
                    t.sender === cleanedThread.sender ? cleanedThread : t
                  )
                : [cleanedThread, ...prev];
              return next.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            }

            if (serverMessage) {
              const createdThread: ConversationThread = {
                sender,
                customer_name: `Customer +${sender.slice(-4)}`,
                locale: serverMessage.locale || locale || "en-IN",
                status: "resolved",
                last_intent: serverMessage.intent || "agent_reply",
                order_names: [],
                unread_count: 0,
                updated_at: serverMessage.created_at || nowIso,
                messages: [serverMessage],
              };
              mergedThread = createdThread;
              return [createdThread, ...prev].sort((a, b) =>
                b.updated_at.localeCompare(a.updated_at)
              );
            }

            return prev;
          });
        }
        pushToast({
          tone: "success",
          title: "Agent reply sent",
          description: `Delivered to ${sender} over WhatsApp`,
        });
        void refreshAll(true);
        return mergedThread;
      } catch (err) {
        if (mountedRef.current) {
          setConversations(prevConversations);
          pushToast({
            tone: "error",
            title: "Reply failed",
            description: getErrorMessage(err, "Could not send agent message"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const manualConfirmCod = useCallback(
    async (orderName: string): Promise<SandboxOrder | null> => {
      const prevOrders = stateRef.current.orders;
      const prevOverview = stateRef.current.overview;
      const targetName = normalizeOrderName(orderName);

      setOrders((prev) =>
        prev.map((order) => {
          if (normalizeOrderName(order.name) !== targetName) return order;
          const nextTags = order.tags.includes("bhashacart-cod-confirmed")
            ? order.tags
            : [...order.tags, "bhashacart-cod-confirmed"];
          return {
            ...order,
            tags: nextTags,
            cod_eligible: false,
            rto_risk_score: Math.min(order.rto_risk_score ?? 24, 24),
            rto_risk_level: "low",
            recommended_action: "safe_to_dispatch",
          };
        })
      );

      setOverview((prev) =>
        prev
          ? {
              ...prev,
              kpis: {
                ...prev.kpis,
                cod_confirmed_count: prev.kpis.cod_confirmed_count + 1,
              },
            }
          : prev
      );

      pushToast({
        tone: "success",
        title: `COD confirmed for ${targetName}`,
        description: "Tagged bhashacart-cod-confirmed in Shopify.",
      });

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.manualConfirmCod(orderName, sid);
        const updated = unwrapOrder(res);
        if (mountedRef.current && updated) {
          setOrders((prev) =>
            prev.map((o) =>
              normalizeOrderName(o.name) === normalizeOrderName(updated.name)
                ? updated
                : o
            )
          );
        }
        void refreshAll(true);
        return updated;
      } catch (err) {
        if (mountedRef.current) {
          setOrders(prevOrders);
          setOverview(prevOverview);
          pushToast({
            tone: "error",
            title: "COD confirmation failed",
            description: getErrorMessage(err, "Reverted optimistic order tag"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const updateOrderTags = useCallback(
    async (
      orderName: string,
      addTags: string[] = [],
      removeTags: string[] = []
    ): Promise<SandboxOrder | null> => {
      const prevOrders = stateRef.current.orders;
      const targetName = normalizeOrderName(orderName);
      const removeSet = new Set(removeTags);

      setOrders((prev) =>
        prev.map((order) => {
          if (normalizeOrderName(order.name) !== targetName) return order;
          const kept = order.tags.filter((t) => !removeSet.has(t));
          const merged = Array.from(new Set([...kept, ...addTags]));
          return { ...order, tags: merged };
        })
      );

      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.updateOrderTags(orderName, addTags, removeTags, sid);
        const updated = unwrapOrder(res);
        if (mountedRef.current && updated) {
          setOrders((prev) =>
            prev.map((o) =>
              normalizeOrderName(o.name) === normalizeOrderName(updated.name)
                ? updated
                : o
            )
          );
        }
        pushToast({
          tone: "success",
          title: `Tags updated for ${targetName}`,
          description:
            addTags.length > 0
              ? `Added: ${addTags.join(", ")}`
              : `Removed: ${removeTags.join(", ")}`,
        });
        void refreshAll(true);
        return updated;
      } catch (err) {
        if (mountedRef.current) {
          setOrders(prevOrders);
          pushToast({
            tone: "error",
            title: "Order tag update failed",
            description: getErrorMessage(err, "Reverted order tags"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const saveIntegrations = useCallback(
    async (
      payload: SaveIntegrationsPayload
    ): Promise<IntegrationsSnapshot | null> => {
      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const res = await api.saveIntegrations(payload, sid);
        const snap = unwrapSnapshot(res);
        if (mountedRef.current && snap) {
          setIntegrations(snap);
        }
        pushToast({
          tone: "success",
          title: "Integrations saved",
          description: "Credentials persisted and hot-reloaded safely.",
        });
        void refreshAll(true);
        return snap ?? (await refreshIntegrations());
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Failed to save integrations",
          description: getErrorMessage(err, "Check field validation and server logs"),
        });
        throw err;
      }
    },
    [pushToast, refreshAll, refreshIntegrations]
  );

  const testIntegration = useCallback(
    async (
      providerId: string,
      overrides?: Record<string, string>
    ): Promise<ProviderTestResult> => {
      try {
        const sid = stateRef.current.selectedStoreId || undefined;
        const result = await api.testIntegration(providerId, overrides, sid);
        pushToast({
          tone: result.ok ? "success" : "warning",
          title: result.ok
            ? `${providerId} connection verified`
            : `${providerId} check returned warnings`,
          description: result.summary,
        });
        return result;
      } catch (err) {
        pushToast({
          tone: "error",
          title: `${providerId} connection test failed`,
          description: getErrorMessage(err, "Provider probe returned an error"),
        });
        throw err;
      }
    },
    [pushToast]
  );

  const upsertStore = useCallback(
    async (payload: StoreUpsertPayload): Promise<StoreInfo | null> => {
      try {
        const res = await api.upsertStore(payload);
        const saved = unwrapStore(res);
        if (mountedRef.current && saved) {
          const savedPhone = saved.phone_number_id ?? saved.phone_id;
          const savedId = saved.store_id ?? saved.id;
          setStoresData((prev) => {
            if (!prev) return prev;
            const exists = prev.stores.some(
              (s) =>
                (savedPhone &&
                  (s.phone_number_id === savedPhone || s.phone_id === savedPhone)) ||
                (savedId && (s.store_id === savedId || s.id === savedId))
            );
            const nextStores = exists
              ? prev.stores.map((s) =>
                  (savedPhone &&
                    (s.phone_number_id === savedPhone ||
                      s.phone_id === savedPhone)) ||
                  (savedId && (s.store_id === savedId || s.id === savedId))
                    ? { ...s, ...saved }
                    : s
                )
              : [...prev.stores, saved];
            return { ...prev, stores: nextStores };
          });
        }
        pushToast({
          tone: "success",
          title: "Merchant store saved",
          description:
            saved?.name ?? payload.display_name ?? payload.phone_number_id,
        });
        void refreshAll(true);
        return saved;
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Failed to save merchant store",
          description: getErrorMessage(err, "Check store domain and Phone ID"),
        });
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const deleteStore = useCallback(
    async (phoneNumberId: string) => {
      const prevStores = stateRef.current.storesData;
      const prevSelectedId = stateRef.current.selectedStoreId;
      const remaining = (prevStores?.stores ?? []).filter(
        (s) =>
          s.phone_number_id !== phoneNumberId && s.phone_id !== phoneNumberId
      );
      const deletedStore = (prevStores?.stores ?? []).find(
        (s) =>
          s.phone_number_id === phoneNumberId || s.phone_id === phoneNumberId
      );
      const deletedWasActive = Boolean(
        deletedStore &&
          prevSelectedId &&
          (deletedStore.store_id === prevSelectedId ||
            deletedStore.id === prevSelectedId ||
            deletedStore.phone_number_id === prevSelectedId ||
            deletedStore.phone_id === prevSelectedId)
      );

      setStoresData((prev) => (prev ? { ...prev, stores: remaining } : prev));
      if (deletedWasActive) {
        const nextId = remaining[0]?.store_id ?? remaining[0]?.id ?? "";
        refreshSeqRef.current += 1;
        stateRef.current.selectedStoreId = nextId;
        setSelectedStoreIdState(nextId);
      }

      try {
        await api.deleteStore(phoneNumberId);
        pushToast({
          tone: "info",
          title: "Store removed",
          description: `Phone ID ${phoneNumberId} detached from workspace.`,
        });
        void refreshAll(true);
      } catch (err) {
        if (mountedRef.current) {
          setStoresData(prevStores);
          if (deletedWasActive) {
            refreshSeqRef.current += 1;
            stateRef.current.selectedStoreId = prevSelectedId;
            setSelectedStoreIdState(prevSelectedId);
          }
          const authKind = classifyAuthError(err);
          if (authKind) setAuthError(authKind);
          pushToast({
            tone: "error",
            title: "Could not delete store",
            description: getErrorMessage(err, "Restored merchant store"),
          });
        }
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const getExportUrl = useCallback(
    (resource: ExportResource, storeId?: string): string => {
      return api.getExportUrl(
        resource,
        storeId ?? (stateRef.current.selectedStoreId || undefined)
      );
    },
    []
  );

  const downloadExport = useCallback(
    async (resource: ExportResource, storeId?: string): Promise<void> => {
      const sid = storeId ?? (stateRef.current.selectedStoreId || undefined);
      try {
        await api.downloadExport(resource, sid);
        pushToast({
          tone: "success",
          title: "CSV export downloaded",
          description: `Saved bhashacart-${resource}.csv`,
        });
      } catch (err) {
        const authKind = classifyAuthError(err);
        if (authKind && mountedRef.current) {
          setAuthError(authKind);
        }
        pushToast({
          tone: "error",
          title: "CSV export failed",
          description: getErrorMessage(err, `Could not export ${resource} CSV`),
        });
      }
    },
    [pushToast]
  );

  // --- Sandbox Bus ---

  const triggerSandboxScenario = useCallback((scenarioId: string) => {
    sandboxPendingRef.current = scenarioId;
    setSandboxPendingScenario(scenarioId);
  }, []);

  const consumeSandboxScenario = useCallback((): string | null => {
    const current = sandboxPendingRef.current;
    sandboxPendingRef.current = null;
    setSandboxPendingScenario(null);
    return current;
  }, []);

  const clearSandboxPendingScenario = useCallback(() => {
    sandboxPendingRef.current = null;
    setSandboxPendingScenario(null);
  }, []);

  const sendSandboxMessage = useCallback(
    async (sender: string, text: string): Promise<SandboxTurnResponse> => {
      try {
        const res = await api.sendSandboxMessage({ sender, text });
        if (mountedRef.current && Array.isArray(res.orders)) {
          setOrders(res.orders);
        }
        void refreshAll(true);
        return res;
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Sandbox message failed",
          description: getErrorMessage(err, "Pipeline turn returned an error"),
        });
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const sendSandboxVoice = useCallback(
    async (
      sender: string,
      transcript: string,
      detected_locale: string,
      confidence: number
    ): Promise<SandboxTurnResponse> => {
      try {
        const res = await api.sendSandboxVoice({
          sender,
          transcript,
          detected_locale,
          confidence,
        });
        if (mountedRef.current && Array.isArray(res.orders)) {
          setOrders(res.orders);
        }
        void refreshAll(true);
        return res;
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Voice note turn failed",
          description: getErrorMessage(err, "Voice pipeline returned an error"),
        });
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const sendSandboxButton = useCallback(
    async (
      sender: string,
      button_id: string,
      button_title: string
    ): Promise<SandboxTurnResponse> => {
      try {
        const res = await api.sendSandboxButton({
          sender,
          button_id,
          button_title,
        });
        if (mountedRef.current && Array.isArray(res.orders)) {
          setOrders(res.orders);
        }
        void refreshAll(true);
        return res;
      } catch (err) {
        pushToast({
          tone: "error",
          title: "Interactive button failed",
          description: getErrorMessage(
            err,
            "Button webhook returned an error"
          ),
        });
        throw err;
      }
    },
    [pushToast, refreshAll]
  );

  const resetSandbox = useCallback(async () => {
    try {
      const res = await api.resetSandbox();
      if (
        mountedRef.current &&
        res &&
        "orders" in res &&
        Array.isArray(res.orders)
      ) {
        setOrders(res.orders);
      }
      pushToast({
        tone: "info",
        title: "Sandbox reset",
        description: "Demo Shopify orders and session state restored.",
      });
      void refreshAll(true);
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Sandbox reset failed",
        description: getErrorMessage(err, "Could not reset demo orders"),
      });
      throw err;
    }
  }, [pushToast, refreshAll]);

  const stores: StoreInfo[] = useMemo(
    () => storesData?.stores ?? (overview?.store ? [overview.store] : []),
    [storesData, overview]
  );

  const activeStore: StoreInfo | null = useMemo(() => {
    return (
      stores.find((s) => (s.store_id ?? s.id) === selectedStoreId) ??
      overview?.store ??
      stores[0] ??
      null
    );
  }, [stores, selectedStoreId, overview]);

  const demoMode = overview?.demo_mode ?? storesData?.demo_mode ?? true;

  const toastValue = useMemo<ToastContextValue>(
    () => ({ toasts, pushToast, dismissToast }),
    [toasts, pushToast, dismissToast]
  );

  const uiValue = useMemo<UIContextValue>(
    () => ({
      syncing,
      sseStatus,
      error,
      authError,
      deepLink,
      setDeepLink,
      clearDeepLink,
      authToken,
      setAuthToken,
    }),
    [
      syncing,
      sseStatus,
      error,
      authError,
      deepLink,
      setDeepLink,
      clearDeepLink,
      authToken,
      setAuthToken,
    ]
  );

  const sandboxBusValue = useMemo<SandboxBusContextValue>(
    () => ({
      sandboxPendingScenario,
      triggerSandboxScenario,
      consumeSandboxScenario,
      clearSandboxPendingScenario,
    }),
    [
      sandboxPendingScenario,
      triggerSandboxScenario,
      consumeSandboxScenario,
      clearSandboxPendingScenario,
    ]
  );

  const dataValue = useMemo<DataStoreValue>(
    () => ({
      hydrated,
      error,
      authError,
      demoMode,
      overview,
      storesData,
      activeStore,
      selectedStoreId,
      setSelectedStoreId,
      metrics,
      faqs,
      handoffs,
      actions,
      campaigns,
      orders,
      conversations,
      integrations,
      pushToast,
      dismissToast,
      setDeepLink,
      clearDeepLink,
      setAuthToken,
      refreshAll,
      refreshMetrics,
      refreshIntegrations,
      resolveHandoff,
      reconcileAction,
      createFaq,
      updateFaq,
      deleteFaq,
      testFaqMatch,
      launchCampaignBatch,
      sendAgentReply,
      manualConfirmCod,
      updateOrderTags,
      saveIntegrations,
      testIntegration,
      upsertStore,
      deleteStore,
      getExportUrl,
      downloadExport,
      triggerSandboxScenario,
      consumeSandboxScenario,
      clearSandboxPendingScenario,
      sendSandboxMessage,
      sendSandboxVoice,
      sendSandboxButton,
      resetSandbox,
    }),
    [
      hydrated,
      error,
      authError,
      demoMode,
      overview,
      storesData,
      activeStore,
      selectedStoreId,
      setSelectedStoreId,
      metrics,
      faqs,
      handoffs,
      actions,
      campaigns,
      orders,
      conversations,
      integrations,
      pushToast,
      dismissToast,
      setDeepLink,
      clearDeepLink,
      setAuthToken,
      refreshAll,
      refreshMetrics,
      refreshIntegrations,
      resolveHandoff,
      reconcileAction,
      createFaq,
      updateFaq,
      deleteFaq,
      testFaqMatch,
      launchCampaignBatch,
      sendAgentReply,
      manualConfirmCod,
      updateOrderTags,
      saveIntegrations,
      testIntegration,
      upsertStore,
      deleteStore,
      getExportUrl,
      downloadExport,
      triggerSandboxScenario,
      consumeSandboxScenario,
      clearSandboxPendingScenario,
      sendSandboxMessage,
      sendSandboxVoice,
      sendSandboxButton,
      resetSandbox,
    ]
  );

  return (
    <DataContext.Provider value={dataValue}>
      <UIContext.Provider value={uiValue}>
        <SandboxBusContext.Provider value={sandboxBusValue}>
          <ToastContext.Provider value={toastValue}>
            {children}
          </ToastContext.Provider>
        </SandboxBusContext.Provider>
      </UIContext.Provider>
    </DataContext.Provider>
  );
}

export function useToasts(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToasts must be used within ConsoleStoreProvider");
  }
  return ctx;
}

export function useUIStore(): UIContextValue {
  const ctx = useContext(UIContext);
  if (!ctx) {
    throw new Error("useUIStore must be used within ConsoleStoreProvider");
  }
  return ctx;
}

export function useSandboxBus(): SandboxBusContextValue {
  const ctx = useContext(SandboxBusContext);
  if (!ctx) {
    throw new Error("useSandboxBus must be used within ConsoleStoreProvider");
  }
  return ctx;
}

export function useDataStore(): DataStoreValue {
  const ctx = useContext(DataContext);
  if (!ctx) {
    throw new Error("useDataStore must be used within ConsoleStoreProvider");
  }
  return ctx;
}

export function useConsoleStore(): ConsoleStoreValue {
  const data = useDataStore();
  const { sandboxPendingScenario } = useSandboxBus();
  return useMemo<ConsoleStoreValue>(
    () => ({
      ...data,
      syncing: false,
      toasts: EMPTY_TOASTS,
      sandboxPendingScenario,
    }),
    [data, sandboxPendingScenario]
  );
}
