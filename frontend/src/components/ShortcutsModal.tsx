import { useEffect } from "react";
import { Keyboard, X } from "lucide-react";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const NAV_SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["1"], label: "Overview Command Center" },
  { keys: ["2"], label: "Conversations & Orders" },
  { keys: ["3"], label: "WhatsApp Sandbox" },
  { keys: ["4"], label: "COD Campaigns" },
  { keys: ["5"], label: "FAQ Studio" },
  { keys: ["6"], label: "Handoffs & Ledger" },
  { keys: ["7"], label: "Latency & Telemetry" },
  { keys: ["8"], label: "Integrations & Keys" },
];

const ACTION_SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["⌘", "K"], label: "Open Command Palette (or Ctrl+K)" },
  { keys: ["R"], label: "Silent sync console data" },
  { keys: ["?"], label: "Toggle keyboard shortcuts" },
  { keys: ["Esc"], label: "Close modal, palette, or drawer" },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 px-4 py-6 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-in w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_24px_64px_-12px_rgba(15,23,42,0.32)]">
        <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/70">
              <Keyboard className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-slate-500">
                Instant 0 ms navigation across BhashaCart Console
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close keyboard shortcuts"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-5 p-5 sm:grid-cols-2">
          <div>
            <p className="mb-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Views
            </p>
            <ul className="space-y-2">
              {NAV_SHORTCUTS.map((item) => (
                <li
                  key={item.label}
                  className="flex items-center justify-between gap-2 text-xs text-slate-700"
                >
                  <span className="truncate">{item.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd
                        key={k}
                        className="inline-flex min-w-5 items-center justify-center rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shadow-2xs"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="mb-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Global Actions
            </p>
            <ul className="space-y-2">
              {ACTION_SHORTCUTS.map((item) => (
                <li
                  key={item.label}
                  className="flex items-center justify-between gap-2 text-xs text-slate-700"
                >
                  <span className="leading-snug">{item.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd
                        key={k}
                        className="inline-flex min-w-5 items-center justify-center rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shadow-2xs"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/80 px-5 py-2.5 text-[11px] text-slate-500">
          <span>Shortcuts pause automatically inside text inputs.</span>
          <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">
            ESC
          </kbd>
        </div>
      </div>
    </div>
  );
}
