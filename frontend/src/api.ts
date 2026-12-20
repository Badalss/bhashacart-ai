import type {
  ActionsResponse,
  BootstrapResponse,
  CampaignBatchRequest,
  CampaignsResponse,
  ConversationMessage,
  ConversationsResponse,
  ConversationThread,
  FaqItem,
  FaqPayload,
  FaqsResponse,
  FaqTestMatchRequest,
  FaqTestMatchResponse,
  HandoffsResponse,
  IntegrationsSnapshot,
  Locale,
  MetricsResponse,
  OverviewResponse,
  ProviderTestResult,
  SandboxOrder,
  SandboxOrdersResponse,
  SandboxTurnResponse,
  StoreInfo,
  StoresResponse,
  StoreUpsertPayload,
  WebhookDiagnostics,
  WebhookHmacTestResult,
} from "./types";

const ADMIN_TOKEN_STORAGE_KEY = "bhashacart_admin_token";
const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export function getAdminToken(): string {
  try {
    return window.localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function setAdminToken(token: string | null): void {
  try {
    const clean = (token ?? "").trim();
    if (clean) {
      window.localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (private mode / restricted environments)
  }
}

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  responseType?: "json" | "text";
}

const inflightGets = new Map<string, Promise<unknown>>();

function withQuery(
  path: string,
  params?: Record<string, string | number | boolean | undefined | null>
): string {
  if (!params) return path;
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      sp.set(key, String(value));
    }
  }
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}

async function executeRequest<T>(path: string, init?: RequestOptions): Promise<T> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    responseType = "json",
    signal: callerSignal,
    headers: callerHeaders,
    ...restInit
  } = init ?? {};

  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  const timeoutId =
    timeoutMs > 0
      ? window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  const headers = new Headers(callerHeaders);
  if (responseType === "json" && !headers.has("Content-Type") && restInit.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("Accept")) {
    headers.set(
      "Accept",
      responseType === "text" ? "text/plain, */*" : "application/json"
    );
  }
  const token = getAdminToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  try {
    const res = await fetch(path, {
      ...restInit,
      headers,
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = res.statusText;
      try {
        const payload = await res.json();
        if (typeof payload?.detail === "string") {
          detail = payload.detail;
        } else if (typeof payload?.error === "string") {
          detail = payload.error;
        } else if (payload?.detail) {
          detail = JSON.stringify(payload.detail);
        }
      } catch {
        try {
          const text = await res.text();
          if (text) detail = text;
        } catch {
          // ignore
        }
      }
      throw new ApiError(res.status, detail);
    }

    if (res.status === 204) {
      return undefined as T;
    }
    if (responseType === "text") {
      return (await res.text()) as unknown as T;
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (timedOut) {
      throw new ApiError(408, `Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}

function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const canDedup = method === "GET" && !init?.signal;
  if (!canDedup) {
    return executeRequest<T>(path, init);
  }

  const dedupKey = `${method}:${path}:${init?.responseType ?? "json"}:${getAdminToken() ? "auth" : "anon"}`;
  const existing = inflightGets.get(dedupKey);
  if (existing) {
    return existing as Promise<T>;
  }

  const promise = executeRequest<T>(path, init).finally(() => {
    inflightGets.delete(dedupKey);
  });
  inflightGets.set(dedupKey, promise);
  return promise;
}

export interface SaveIntegrationsPayload {
  store_id?: string;
  updates: Record<string, string>;
  store_updates?: Record<string, string>;
  clear_keys?: string[];
}

export type SaveIntegrationsResponse = {
  saved?: boolean;
  snapshot?: IntegrationsSnapshot;
  integrations?: IntegrationsSnapshot;
} & Partial<IntegrationsSnapshot>;

export const api = {
  getBootstrap: (storeId?: string): Promise<BootstrapResponse> =>
    request<BootstrapResponse>(
      withQuery("/api/admin/bootstrap", { store_id: storeId })
    ),

  getOverview: (storeId?: string): Promise<OverviewResponse> =>
    request<OverviewResponse>(
      withQuery("/api/admin/overview", { store_id: storeId })
    ),

  getStores: (): Promise<StoresResponse> =>
    request<StoresResponse>("/api/admin/stores"),

  upsertStore: (
    payload: StoreUpsertPayload
  ): Promise<{ store?: StoreInfo } & Partial<StoreInfo>> =>
    request<{ store?: StoreInfo } & Partial<StoreInfo>>("/api/admin/stores", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteStore: (phoneNumberId: string): Promise<{ deleted?: boolean }> =>
    request<{ deleted?: boolean }>(
      `/api/admin/stores/${encodeURIComponent(phoneNumberId)}`,
      {
        method: "DELETE",
      }
    ),

  getMetrics: (): Promise<MetricsResponse> =>
    request<MetricsResponse>("/api/admin/metrics"),

  getFaqs: (params?: {
    locale?: string;
    topic?: string;
    store_id?: string;
  }): Promise<FaqsResponse> =>
    request<FaqsResponse>(withQuery("/api/admin/faqs", params)),

  createFaq: (
    payload: FaqPayload,
    storeId?: string
  ): Promise<FaqItem | { faq: FaqItem }> => {
    const sid = storeId ?? payload.store_id;
    return request<FaqItem | { faq: FaqItem }>(
      withQuery("/api/admin/faqs", { store_id: sid }),
      {
        method: "POST",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  updateFaq: (
    faqId: string,
    payload: FaqPayload,
    storeId?: string
  ): Promise<FaqItem | { faq: FaqItem }> => {
    const sid = storeId ?? payload.store_id;
    return request<FaqItem | { faq: FaqItem }>(
      withQuery(`/api/admin/faqs/${encodeURIComponent(faqId)}`, { store_id: sid }),
      {
        method: "PUT",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  deleteFaq: (faqId: string, storeId?: string): Promise<{ deleted?: boolean }> =>
    request<{ deleted?: boolean }>(
      withQuery(`/api/admin/faqs/${encodeURIComponent(faqId)}`, { store_id: storeId }),
      { method: "DELETE" }
    ),

  testFaqMatch: (
    payload: FaqTestMatchRequest,
    storeId?: string
  ): Promise<FaqTestMatchResponse> => {
    const sid = storeId ?? payload.store_id;
    return request<FaqTestMatchResponse>(
      withQuery("/api/admin/faqs/test-match", { store_id: sid }),
      {
        method: "POST",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  getHandoffs: (
    status: "all" | "open" | "resolved" = "all",
    storeId?: string
  ): Promise<HandoffsResponse> =>
    request<HandoffsResponse>(
      withQuery("/api/admin/handoffs", { status, store_id: storeId })
    ),

  resolveHandoff: (
    eventId: string,
    resolutionNote: string,
    storeId?: string
  ): Promise<Record<string, unknown>> =>
    request<Record<string, unknown>>(
      withQuery(`/api/admin/handoffs/${encodeURIComponent(eventId)}/resolve`, {
        store_id: storeId,
      }),
      {
        method: "POST",
        body: JSON.stringify({
          resolution_note: resolutionNote,
          ...(storeId ? { store_id: storeId } : {}),
        }),
      }
    ),

  getActions: (storeId?: string): Promise<ActionsResponse> =>
    request<ActionsResponse>(
      withQuery("/api/admin/actions", { store_id: storeId })
    ),

  reconcileAction: (
    token: string,
    payload: { provider_id: string; reconciliation_status: string; store_id?: string },
    storeId?: string
  ): Promise<Record<string, unknown>> => {
    const sid = storeId ?? payload.store_id;
    return request<Record<string, unknown>>(
      withQuery(`/api/admin/actions/${encodeURIComponent(token)}/reconcile`, {
        store_id: sid,
      }),
      {
        method: "POST",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  getCampaigns: (storeId?: string): Promise<CampaignsResponse> =>
    request<CampaignsResponse>(
      withQuery("/api/admin/campaigns", { store_id: storeId })
    ),

  launchCampaignBatch: (
    payload: CampaignBatchRequest,
    storeId?: string
  ): Promise<Record<string, unknown>> => {
    const sid = storeId ?? payload.store_id;
    return request<Record<string, unknown>>(
      withQuery("/api/admin/campaigns/batch", { store_id: sid }),
      {
        method: "POST",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  getSandboxOrders: (storeId?: string): Promise<SandboxOrdersResponse> =>
    request<SandboxOrdersResponse>(
      withQuery("/api/admin/sandbox/orders", { store_id: storeId })
    ),

  sendSandboxMessage: (payload: {
    sender: string;
    text: string;
  }): Promise<SandboxTurnResponse> =>
    request<SandboxTurnResponse>("/api/admin/sandbox/message", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  sendSandboxVoice: (payload: {
    sender: string;
    transcript: string;
    detected_locale: string;
    confidence: number;
  }): Promise<SandboxTurnResponse> =>
    request<SandboxTurnResponse>("/api/admin/sandbox/voice", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  sendSandboxButton: (payload: {
    sender: string;
    button_id: string;
    button_title: string;
  }): Promise<SandboxTurnResponse> =>
    request<SandboxTurnResponse>("/api/admin/sandbox/button", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  resetSandbox: (): Promise<SandboxTurnResponse | SandboxOrdersResponse> =>
    request<SandboxTurnResponse | SandboxOrdersResponse>(
      "/api/admin/sandbox/reset",
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),

  getIntegrations: (storeId?: string): Promise<IntegrationsSnapshot> =>
    request<IntegrationsSnapshot>(
      withQuery("/api/admin/integrations", { store_id: storeId })
    ),

  saveIntegrations: (
    payload: SaveIntegrationsPayload,
    storeId?: string
  ): Promise<SaveIntegrationsResponse> => {
    const sid = storeId ?? payload.store_id;
    return request<SaveIntegrationsResponse>(
      withQuery("/api/admin/integrations", { store_id: sid }),
      {
        method: "PUT",
        body: JSON.stringify({ ...payload, ...(sid ? { store_id: sid } : {}) }),
      }
    );
  },

  testIntegration: (
    providerId: string,
    overrides?: Record<string, string>,
    storeId?: string
  ): Promise<ProviderTestResult> =>
    request<ProviderTestResult>(
      withQuery(`/api/admin/integrations/${encodeURIComponent(providerId)}/test`, {
        store_id: storeId,
      }),
      {
        method: "POST",
        body: JSON.stringify({
          overrides: overrides ?? {},
          ...(storeId ? { store_id: storeId } : {}),
        }),
      }
    ),

  getEnvTemplate: (): Promise<string> =>
    request<string>("/api/admin/integrations/env-template", {
      responseType: "text",
    }),

  getWebhookDiagnostics: (storeId?: string): Promise<WebhookDiagnostics> =>
    request<WebhookDiagnostics>(
      withQuery("/api/admin/webhooks/diagnostics", { store_id: storeId })
    ),

  testWebhookSignature: (
    payloadText: string,
    secretOverride?: string,
    signature?: string
  ): Promise<WebhookHmacTestResult> =>
    request<WebhookHmacTestResult>("/api/admin/webhooks/test-signature", {
      method: "POST",
      body: JSON.stringify({
        payload_text: payloadText,
        ...(secretOverride ? { secret_override: secretOverride } : {}),
        ...(signature ? { signature } : {}),
      }),
    }),

  getConversations: (
    storeId?: string,
    params?: { search?: string; locale?: string; status?: string }
  ): Promise<ConversationsResponse> =>
    request<ConversationsResponse>(
      withQuery("/api/admin/conversations", {
        store_id: storeId,
        search: params?.search,
        locale: params?.locale,
        status: params?.status,
      })
    ),

  sendAgentReply: (
    sender: string,
    body: string,
    locale?: Locale,
    storeId?: string
  ): Promise<
    {
      conversation?: ConversationThread;
      thread?: ConversationThread;
      message?: ConversationMessage;
    } & Partial<ConversationThread>
  > =>
    request<
      {
        conversation?: ConversationThread;
        thread?: ConversationThread;
        message?: ConversationMessage;
      } & Partial<ConversationThread>
    >(
      withQuery(`/api/admin/conversations/${encodeURIComponent(sender)}/reply`, {
        store_id: storeId,
      }),
      {
        method: "POST",
        body: JSON.stringify({
          body,
          ...(locale ? { locale } : {}),
          ...(storeId ? { store_id: storeId } : {}),
        }),
      }
    ),

  getOrders: (
    storeId?: string,
    params?: { search?: string; status?: string; risk?: string }
  ): Promise<SandboxOrdersResponse> =>
    request<SandboxOrdersResponse>(
      withQuery("/api/admin/orders", {
        store_id: storeId,
        search: params?.search,
        status: params?.status,
        risk: params?.risk,
      })
    ),

  manualConfirmCod: (
    orderName: string,
    storeId?: string
  ): Promise<{ order?: SandboxOrder } & Partial<SandboxOrder>> =>
    request<{ order?: SandboxOrder } & Partial<SandboxOrder>>(
      withQuery(`/api/admin/orders/${encodeURIComponent(orderName)}/confirm-cod`, {
        store_id: storeId,
      }),
      {
        method: "POST",
        body: JSON.stringify(storeId ? { store_id: storeId } : {}),
      }
    ),

  updateOrderTags: (
    orderName: string,
    addTags?: string[],
    removeTags?: string[],
    storeId?: string
  ): Promise<{ order?: SandboxOrder } & Partial<SandboxOrder>> =>
    request<{ order?: SandboxOrder } & Partial<SandboxOrder>>(
      withQuery(`/api/admin/orders/${encodeURIComponent(orderName)}/tags`, {
        store_id: storeId,
      }),
      {
        method: "POST",
        body: JSON.stringify({
          add_tags: addTags ?? [],
          remove_tags: removeTags ?? [],
          ...(storeId ? { store_id: storeId } : {}),
        }),
      }
    ),

  getExportUrl: (
    resource: "orders" | "campaigns" | "handoffs" | "actions" | "faqs",
    storeId?: string
  ): string =>
    withQuery(`/api/admin/export/${encodeURIComponent(resource)}`, {
      store_id: storeId,
    }),

  downloadExport: async (
    resource: "orders" | "campaigns" | "handoffs" | "actions" | "faqs",
    storeId?: string
  ): Promise<void> => {
    const url = withQuery(`/api/admin/export/${encodeURIComponent(resource)}`, {
      store_id: storeId,
    });
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DEFAULT_TIMEOUT_MS);

    const headers = new Headers({ Accept: "text/csv, */*" });
    const token = getAdminToken();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    try {
      const res = await fetch(url, {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (!res.ok) {
        let detail = res.statusText;
        try {
          const payload = await res.json();
          if (typeof payload?.detail === "string") {
            detail = payload.detail;
          } else if (typeof payload?.error === "string") {
            detail = payload.error;
          } else if (payload?.detail) {
            detail = JSON.stringify(payload.detail);
          }
        } catch {
          try {
            const errText = await res.text();
            if (errText) detail = errText;
          } catch {
            // ignore
          }
        }
        throw new ApiError(res.status, detail);
      }

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      try {
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = `bhashacart-${resource}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (timedOut) {
        throw new ApiError(
          408,
          `Export timed out after ${Math.round(DEFAULT_TIMEOUT_MS / 1000)}s`
        );
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
    }
  },

  getStreamUrl: (storeId?: string): string => {
    const token = getAdminToken();
    return withQuery("/api/admin/stream", {
      store_id: storeId,
      token: token || undefined,
    });
  },
};
