import type { ReactNode } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";

export function SkeletonCard({ className = "h-28" }: { className?: string }) {
  return (
    <div
      className={`surface-card relative overflow-hidden rounded-xl p-5 ${className}`}
    >
      <div className="animate-pulse space-y-3">
        <div className="h-2.5 w-24 rounded-full bg-slate-200/80" />
        <div className="h-7 w-32 rounded-lg bg-slate-200/70" />
        <div className="h-2.5 w-44 rounded-full bg-slate-100" />
      </div>
    </div>
  );
}

export function SkeletonRow({ columns = 4 }: { columns?: number }) {
  return (
    <div className="flex animate-pulse items-center gap-4 border-b border-slate-100 px-4 py-3.5 last:border-b-0">
      {Array.from({ length: columns }).map((_, idx) => (
        <div
          key={idx}
          className={`h-3 rounded-full bg-slate-200/75 ${
            idx === 0 ? "w-28" : idx === columns - 1 ? "ml-auto w-16" : "flex-1"
          }`}
        />
      ))}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200/90 bg-red-50/80 px-4 py-3 text-sm text-red-700 shadow-xs">
      <div className="flex items-center gap-2.5">
        <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
        <span className="font-medium">{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 shadow-2xs transition hover:bg-red-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300/90 bg-slate-50/60 px-6 py-12 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200/90 bg-white text-indigo-600 shadow-xs">
        {icon}
      </div>
      <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
      <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
        {description}
      </p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
