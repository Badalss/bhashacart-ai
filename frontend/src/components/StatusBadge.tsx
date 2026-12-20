import type { ReactNode } from "react";

export type BadgeTone =
  | "emerald"
  | "amber"
  | "crimson"
  | "indigo"
  | "orange"
  | "slate"
  | "saffron"
  | "stone";

const TONE_CLASSES: Record<BadgeTone, string> = {
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  amber: "bg-amber-50 text-amber-700 border-amber-200/80",
  crimson: "bg-red-50 text-red-700 border-red-200/80",
  indigo: "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  orange: "bg-orange-50 text-orange-700 border-orange-200/80",
  slate: "bg-slate-100 text-slate-600 border-slate-200/80",
  // Backward-compatible aliases
  saffron: "bg-orange-50 text-orange-700 border-orange-200/80",
  stone: "bg-slate-100 text-slate-600 border-slate-200/80",
};

interface StatusBadgeProps {
  tone?: BadgeTone;
  mono?: boolean;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function StatusBadge({
  tone = "slate",
  mono = false,
  dot = false,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-tight tracking-tight ${
        TONE_CLASSES[tone]
      } ${mono ? "font-mono" : ""} ${className}`}
    >
      {dot && (
        <span
          className="h-1.5 w-1.5 rounded-full bg-current opacity-80"
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}

export function outcomeTone(outcome: string | undefined | null): BadgeTone {
  const val = (outcome || "").toLowerCase();
  if (
    val.includes("ok") ||
    val.includes("success") ||
    val.includes("confirmed") ||
    val.includes("matched") ||
    val.includes("resolved") ||
    val.includes("reconciled") ||
    val.includes("replied") ||
    val.includes("healthy") ||
    val.includes("sent") ||
    val.includes("completed")
  ) {
    return "emerald";
  }
  if (
    val.includes("clarify") ||
    val.includes("pending") ||
    val.includes("handoff") ||
    val.includes("uncertain") ||
    val.includes("skipped") ||
    val.includes("warn") ||
    val.includes("awaiting")
  ) {
    return "amber";
  }
  if (
    val.includes("error") ||
    val.includes("fail") ||
    val.includes("block") ||
    val.includes("reject") ||
    val.includes("denied")
  ) {
    return "crimson";
  }
  return "slate";
}
