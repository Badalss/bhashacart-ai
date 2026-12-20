import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from "lucide-react";
import { useToasts, type ToastItem } from "../store";

const TONE_STYLES: Record<
  ToastItem["tone"],
  {
    bar: string;
    iconBg: string;
    iconColor: string;
    Icon: typeof CheckCircle2;
  }
> = {
  success: {
    bar: "bg-emerald-500",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-600",
    Icon: CheckCircle2,
  },
  info: {
    bar: "bg-indigo-500",
    iconBg: "bg-indigo-50",
    iconColor: "text-indigo-600",
    Icon: Info,
  },
  warning: {
    bar: "bg-amber-500",
    iconBg: "bg-amber-50",
    iconColor: "text-amber-600",
    Icon: AlertTriangle,
  },
  error: {
    bar: "bg-red-500",
    iconBg: "bg-red-50",
    iconColor: "text-red-600",
    Icon: XCircle,
  },
};

export function ToastStack() {
  const { toasts, dismissToast } = useToasts();

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-[368px] flex-col gap-2.5 sm:right-5 sm:bottom-5"
    >
      {toasts.map((toast) => {
        const style = TONE_STYLES[toast.tone];
        const Icon = style.Icon;
        return (
          <div
            key={toast.id}
            role="status"
            className="toast-in pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-xl border border-slate-200 bg-[#FFFFFF] py-3 pr-3 pl-4 shadow-[0_10px_28px_-10px_rgba(15,23,42,0.18),0_1px_2px_rgba(15,23,42,0.06)]"
          >
            <span
              className={`absolute inset-y-0 left-0 w-1 ${style.bar}`}
              aria-hidden="true"
            />
            <span
              className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${style.iconBg} ${style.iconColor}`}
            >
              <Icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-snug text-slate-900">
                {toast.title}
              </p>
              {toast.description && (
                <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-slate-500">
                  {toast.description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
