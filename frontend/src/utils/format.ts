export function formatINR(amount: number | undefined | null): string {
  const safe = typeof amount === "number" && Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatNumberIN(value: number | undefined | null): string {
  const safe = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat("en-IN").format(safe);
}

export function formatMs(ms: number | undefined | null, decimals = 0): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return `${ms.toFixed(decimals)} ms`;
}

export function formatPercent(rate: number | undefined | null, decimals = 1): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "0%";
  const normalized = rate <= 1 && rate > 0 ? rate * 100 : rate;
  return `${normalized.toFixed(decimals)}%`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function localeDisplay(locale: string): { short: string; label: string; script: string } {
  switch (locale) {
    case "hi-IN":
      return { short: "hi-IN", label: "Hindi / Hinglish", script: "हिन्दी" };
    case "ta-IN":
      return { short: "ta-IN", label: "Tamil / Tanglish", script: "தமிழ்" };
    case "bn-IN":
      return { short: "bn-IN", label: "Bengali", script: "বাংলা" };
    case "en-IN":
      return { short: "en-IN", label: "English (IN)", script: "EN" };
    default:
      return { short: locale || "unknown", label: locale || "Unknown", script: locale || "—" };
  }
}

export function formatAudioDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "0:03";
  const sec = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
export const SHOPIFY_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
export const SHOPIFY_GID_RE = /^gid:\/\/shopify\/[A-Za-z]+\/[A-Za-z0-9_-]+$/;

const ENUM_LABELS: Record<string, string> = {
  // Reconciliation & action statuses
  claimed_and_completed: "Claimed & Completed",
  claimed_pending_reconcile: "Pending Reconciliation",
  pending_reconcile: "Pending Reconciliation",
  reconciled: "Reconciled",
  rejected: "Rejected",
  completed: "Completed",
  // Intents & action kinds
  check_order: "Order Tracking",
  confirm_cod: "COD Confirmation",
  request_return: "Return Request",
  faq: "Policy FAQ",
  human_handoff: "Human Handoff",
  agent_reply: "Agent Reply",
  clarify: "Clarification",
  // Handoff reasons
  provider_timeout: "Provider Timeout",
  low_asr_confidence: "Low Voice Confidence",
  ownership_mismatch: "Phone Ownership Mismatch",
  multi_item_return: "Multi-Item Return",
  user_requested_human: "Customer Requested Agent",
  faq_no_match: "Unmatched FAQ",
  // Recommended actions & RTO
  send_cod_confirmation: "Send COD Confirmation",
  follow_up: "Follow Up",
  monitor_delivery: "Monitor Delivery",
  safe_to_dispatch: "Safe to Dispatch",
  safe: "Safe",
  // Conversation & campaign statuses
  ai_handled: "AI Handled",
  needs_human: "Needs Human",
  resolved: "Resolved",
  sent: "Sent",
  queued: "Queued",
  confirmed: "Confirmed",
  skipped: "Skipped",
  failed: "Failed",
  // Tracking & fulfillment statuses
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  pre_transit: "Label Created",
  unfulfilled: "Unfulfilled",
  fulfilled: "Fulfilled",
  partially_fulfilled: "Partially Fulfilled",
};

const UPPERCASE_WORDS = new Set(["cod", "rto", "faq", "asr", "tts", "gid", "ai", "in", "sla", "hmac", "csv"]);

export function formatEnumLabel(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "—";
  const key = raw.toLowerCase().replace(/[\s-]+/g, "_");
  if (key in ENUM_LABELS) {
    return ENUM_LABELS[key];
  }
  return raw
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((word) => {
      const lower = word.toLowerCase();
      if (UPPERCASE_WORDS.has(lower)) return lower.toUpperCase();
      return lower ? lower[0].toUpperCase() + lower.slice(1) : "";
    })
    .join(" ");
}
