import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  kind: 'success' | 'error' | 'info';
  text: string;
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-start gap-3 px-4 py-3 bg-white border rounded-lg shadow-sm text-sm transition-all ${
            t.kind === 'error'
              ? 'border-[#FECACA] text-[#991B1B]'
              : t.kind === 'success'
              ? 'border-[#BBF7D0] text-[#166534]'
              : 'border-slate-200 text-[#0F172A]'
          }`}
        >
          {t.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#DC2626]" />
          ) : t.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[#16A34A]" />
          ) : (
            <Info className="w-4 h-4 mt-0.5 shrink-0 text-[#1D4ED8]" />
          )}
          <span className="flex-1 leading-snug">{t.text}</span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            className="text-slate-400 hover:text-slate-700 transition-colors p-0.5 shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
