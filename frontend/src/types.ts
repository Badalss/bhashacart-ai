export type NavTab =
  | "overview"
  | "conversations"
  | "sandbox"
  | "campaigns"
  | "faqs"
  | "handoffs"
  | "telemetry"
  | "integrations";

export type LocaleCode = "hi-IN" | "ta-IN" | "bn-IN" | "en-IN";
export type Locale = LocaleCode;

export type SseStatus = "connected" | "reconnecting" | "offline";

export type AuthErrorKind = "unauthorized" | "admin_token_missing" | null;

export interface StoreInfo {
  store_id?: string;
  id?: string;
  name?: string;
  display_name?: string;
  domain?: string;
  shop_domain?: string;
  phone_number_id?: string;
  phone_id?: string;
  whatsapp_number?: string;
  locale?: string;
  locale_default?: string;
  cod_template?: string;
  cod_template_language?: string;
  cod_gateways?: string[];
  is_default?: boolean;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface StoreUpsertPayload {
  store_id?: string;
  phone_number_id: string;
  display_name?: string;
  name?: string;
  shop_domain?: string;
  domain?: string;
  whatsapp_number?: string;
  shopify_token?: string;
  wa_token?: string;
  shopify_access_token?: string;
  whatsapp_token?: string;
  locale?: LocaleCode | string;
  cod_template?: string;
  cod_template_language?: string;
  cod_gateways?: string[];
}

export interface QueueStats {
  depth: number;
  workers: number;
  status: string;
  oldest_age_ms: number;
}

export interface LanguageBreakdownItem {
  locale: string;
  label: string;
  count: number;
  share: number;
}

export interface RecentEvent {
  event_id: string;
  channel: string;
  locale: string;
  intent_kind: string;
  outcome: string;
  latency_ms: number;
  created_at: string;
}

export interface OverviewResponse {
  demo_mode: boolean;
  store: StoreInfo;
  kpis: {
    cod_confirmed_count: number;
    cod_sent_count: number;
    cod_confirmation_rate: number;
    estimated_rto_saved_inr: number;
    open_handoffs: number;
    pending_reconciliations: number;
    faq_count: number;
    warm_p95_ms: number;
    budget_ms: number;
  };
  queues: {
    high_priority_chat: QueueStats;
    bulk_cod_verification: QueueStats;
  };
  language_breakdown: LanguageBreakdownItem[];
  recent_events: RecentEvent[];
}

export interface StoresReadiness {
  valkey: string | boolean | Record<string, unknown>;
  postgres: string | boolean | Record<string, unknown>;
  gemini_model: string | boolean | Record<string, unknown>;
  asr_provider: string | boolean | Record<string, unknown>;
  tts_provider: string | boolean | Record<string, unknown>;
  otel_exporter: string | boolean | Record<string, unknown>;
  [key: string]: unknown;
}

export interface StoresResponse {
  demo_mode: boolean;
  stores: StoreInfo[];
  readiness: StoresReadiness;
}

export interface WarmPathTarget {
  hop: string;
  label: string;
  target_ms: number;
}

export interface MetricHop {
  hop: string;
  count: number;
  errors: number;
  p50_ms: number;
  p95_ms: number;
  avg_ms: number;
  max_ms: number;
  target_ms?: number | null;
}

export interface MetricsResponse {
  budget_ms: number;
  warm_path_targets: WarmPathTarget[];
  hops: MetricHop[];
  total_count?: number;
}

export interface FaqItem {
  faq_id: string;
  store_id: string;
  locale: string;
  topic: string;
  question: string;
  answer: string;
  embedding_model: string;
  cached: boolean;
}

export interface FaqsResponse {
  faqs: FaqItem[];
}

export interface FaqPayload {
  store_id?: string;
  locale: string;
  topic: string;
  question: string;
  answer: string;
}

export interface FaqTestMatchRequest {
  store_id?: string;
  locale: string;
  topic: string;
  query: string;
}

export interface FaqTestMatchResponse {
  matched: boolean;
  answer: string | null;
  score: number;
  runner_up_score: number | null;
  threshold: number;
  min_margin: number;
  cache_hit: boolean;
  rejected_reason: string | null;
}

export interface HandoffItem {
  store_id: string;
  event_id: string;
  sender: string;
  reason: string;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface HandoffsResponse {
  handoffs: HandoffItem[];
}

export interface ActionItem {
  store_id: string;
  token: string;
  kind: string;
  order_id: string;
  line_id: string | null;
  provider_id: string | null;
  created_at: string;
  completed_at: string | null;
  reconciliation_status: string;
}

export interface ActionsResponse {
  actions: ActionItem[];
}

export interface CampaignItem {
  order_name: string;
  recipient: string;
  status: string;
  opted_in: boolean;
  updated_at: string;
}

export interface Campaign {
  campaign_id: string;
  store_id: string;
  created_at: string;
  total: number;
  sent: number;
  confirmed: number;
  skipped: number;
  items: CampaignItem[];
}

export interface CampaignsResponse {
  campaigns: Campaign[];
}

export interface CampaignBatchRequest {
  store_id?: string;
  campaign_id: string;
  items: Array<{
    order_name: string;
    recipient: string;
    opted_in: boolean;
  }>;
}

export interface SandboxOrderItem {
  id?: string;
  line_id?: string;
  title?: string;
  name?: string;
  quantity?: number;
  price_inr?: number;
  [key: string]: unknown;
}

export interface SandboxOrderTracking {
  carrier?: string;
  company?: string;
  number?: string;
  tracking_number?: string;
  status?: string;
  eta?: string;
  url?: string;
  [key: string]: unknown;
}

export interface SandboxOrder {
  id: string;
  name: string;
  phone: string;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  paymentGatewayNames: string[];
  tags: string[];
  items: SandboxOrderItem[];
  total_inr: number;
  tracking: SandboxOrderTracking | null;
  shipping_city?: string;
  city?: string;
  province?: string;
  created_at?: string;
  item_count?: number;
  cod_eligible?: boolean;
  returnable_count?: number;
  owned_by_demo_customer?: boolean;
  rto_risk_score?: number;
  rto_risk_level?: "low" | "medium" | "high";
  rto_risk_factors?: string[];
  recommended_action?: string;
}

export interface SandboxOrdersResponse {
  orders: SandboxOrder[];
}

export interface OutboundButton {
  id: string;
  title: string;
}

export interface OutboundMessage {
  kind: string;
  body: string;
  buttons?: OutboundButton[];
  audio_duration_ms?: number | null;
  audio_transcript?: string | null;
}

export interface TraceGuardrail {
  name: string;
  passed: boolean;
  detail: string;
}

export interface TraceHop {
  hop: string;
  duration_ms: number;
  outcome: string;
}

export interface PipelineTrace {
  detected_locale: string;
  asr_confidence?: number | null;
  intent: Record<string, unknown> | null;
  guardrails: TraceGuardrail[];
  hops: TraceHop[];
  total_ms: number;
  within_budget: boolean;
}

export interface SandboxTurnResponse {
  event_id: string;
  outbound: OutboundMessage[];
  trace: PipelineTrace;
  orders: SandboxOrder[];
}

export interface ConversationMessage {
  id: string;
  direction: "inbound" | "outbound" | string;
  channel: "text" | "voice" | "button" | "agent" | string;
  locale: string;
  body: string;
  transcript?: string | null;
  intent?: string | null;
  latency_ms?: number | null;
  created_at: string;
}

export interface ConversationThread {
  sender: string;
  customer_name: string;
  locale: string;
  status: "ai_handled" | "needs_human" | "resolved" | string;
  last_intent: string;
  order_names: string[];
  unread_count: number;
  updated_at: string;
  messages: ConversationMessage[];
}

export interface ConversationsResponse {
  conversations: ConversationThread[];
}

export interface IntegrationField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  configured: boolean;
  value_preview: string;
  placeholder: string;
  options?: string[];
  store_field?: string;
}

export interface IntegrationProvider {
  id: string;
  name: string;
  category: string;
  description: string;
  docs_url: string;
  required_for_live: boolean;
  status: "configured" | "partial" | "missing" | string;
  fields: IntegrationField[];
}

export interface GoLiveChecklistStep {
  id: string;
  title: string;
  description: string;
  done: boolean;
  provider: string;
}

export interface IntegrationsSnapshot {
  mode: "demo" | "live" | string;
  go_live_ready: boolean;
  configured_count: number;
  total_count: number;
  completion_pct: number;
  checklist: GoLiveChecklistStep[];
  providers: IntegrationProvider[];
}

export interface ProviderTestResult {
  provider: string;
  ok: boolean;
  mode: string;
  latency_ms: number;
  summary: string;
  details: Record<string, unknown>;
}

export interface WebhookDiagnostics {
  callback_url: string;
  verify_endpoint: string;
  graph_version: string;
  verify_token_configured: boolean;
  verify_token_preview: string;
  app_secret_configured: boolean;
  app_secret_preview: string;
  subscribed_fields: string[];
  phone_number_id: string;
  hmac_header: string;
  steps: string[];
}

export interface WebhookHmacTestResult {
  ok: boolean;
  signature_preview: string;
  payload_bytes: number;
  verified: boolean;
  using_configured_secret: boolean;
  algorithm: string;
  header: string;
  provided_signature?: string | null;
}

export interface DeepLinkTarget {
  tab: NavTab;
  kind: "order" | "handoff" | "faq" | "conversation" | "provider";
  id: string;
}

export interface BootstrapResponse {
  overview: OverviewResponse;
  stores: StoresResponse;
  metrics: MetricsResponse;
  faqs: FaqItem[];
  handoffs: HandoffItem[];
  actions: ActionItem[];
  campaigns: Campaign[];
  orders: SandboxOrder[];
  conversations?: ConversationThread[];
  integrations?: IntegrationsSnapshot;
}
