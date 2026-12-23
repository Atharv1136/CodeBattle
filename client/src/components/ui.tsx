import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { X, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { JOIN_CODE_ALPHABET } from '@codebattle/shared';
import { formatDuration } from '../lib/format';

/* Button */
interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'danger' | 'live';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'primary', size = 'md', className = '', type = 'button', ...props }, ref) => {
    const base =
      'inline-flex items-center justify-center gap-2 font-medium rounded-input transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-soft focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]';
    const sizes = {
      sm: 'px-3 py-1.5 text-sm min-h-[38px]',
      md: 'px-4 py-2 text-sm',
      lg: 'px-6 py-3 text-base font-semibold',
    };
    const variants = {
      primary: 'bg-primary text-white hover:brightness-110 active:scale-[0.98] shadow-sm',
      ghost: 'bg-surface-2/70 text-text border border-border hover:bg-surface-2 hover:border-primary-soft/40',
      danger: 'bg-fail/15 text-fail border border-fail/35 hover:bg-fail/25',
      live: 'bg-live/15 text-live border border-live/40 hover:bg-live/25',
    };
    return (
      <button
        ref={ref}
        type={type}
        className={`${base} ${sizes[size]} ${variants[variant]} ${className}`}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

/* Input */
interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, className = '', id, ...props }, ref) => {
    const inputId = id || props.name;
    return (
      <div className="space-y-1.5 w-full">
        {label && (
          <label htmlFor={inputId} className="block text-sm font-medium text-muted">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={`w-full min-h-[44px] rounded-input bg-surface-2 border px-3.5 py-2.5 text-text placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-primary-soft transition ${
            error ? 'border-fail' : 'border-border'
          } ${className}`}
          {...props}
        />
        {error && <p className="text-xs text-fail">{error}</p>}
      </div>
    );
  },
);
Input.displayName = 'Input';

/* 6-box room code input */
interface CodeInputProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (code: string) => void;
  idPrefix?: string;
}

export function CodeInput({ value, onChange, onComplete, idPrefix = 'join-code' }: CodeInputProps) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const chars = Array.from({ length: 6 }, (_, i) => value[i] || '');

  const sanitize = (ch: string) => {
    const upper = ch.toUpperCase();
    return JOIN_CODE_ALPHABET.includes(upper) ? upper : '';
  };

  const updateAt = (index: number, raw: string) => {
    const clean = raw.toUpperCase().split('').filter((c) => JOIN_CODE_ALPHABET.includes(c));
    if (clean.length === 0 && raw !== '') return;

    const next = [...chars];
    if (raw === '') {
      next[index] = '';
      onChange(next.join(''));
      return;
    }

    for (let i = 0; i < clean.length && index + i < 6; i++) {
      next[index + i] = clean[i];
    }
    const joined = next.join('');
    onChange(joined);
    const focusIdx = Math.min(5, index + clean.length);
    refs.current[focusIdx]?.focus();
    if (joined.length === 6 && !joined.includes(' ')) {
      onComplete?.(joined);
    }
  };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2" role="group" aria-label="6-character room code">
      {chars.map((ch, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          id={`${idPrefix}-${i}`}
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          maxLength={6}
          value={ch}
          aria-label={`Code character ${i + 1}`}
          onChange={(e) => updateAt(i, e.target.value)}
          onPaste={(e) => {
            e.preventDefault();
            const pasted = e.clipboardData.getData('text').toUpperCase().split('').map(sanitize).join('').slice(0, 6);
            if (pasted) {
              onChange(pasted);
              const target = Math.min(5, pasted.length);
              refs.current[target]?.focus();
              if (pasted.length === 6) onComplete?.(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !chars[i] && i > 0) {
              refs.current[i - 1]?.focus();
            } else if (e.key === 'ArrowLeft' && i > 0) {
              refs.current[i - 1]?.focus();
            } else if (e.key === 'ArrowRight' && i < 5) {
              refs.current[i + 1]?.focus();
            }
          }}
          className="w-10 h-11 sm:w-12 sm:h-14 text-center font-mono text-lg sm:text-xl font-semibold rounded-input bg-surface-2 border border-border text-text uppercase focus:outline-none focus:ring-2 focus:ring-live focus:border-live transition"
        />
      ))}
    </div>
  );
}

/* Cards */
export function Card({ className = '', children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`bg-surface border border-border rounded-card p-5 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function GlassCard({ className = '', children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`glass p-6 ${className}`} {...props}>
      {children}
    </div>
  );
}

/* Badge */
export function Badge({
  tone = 'muted',
  children,
  className = '',
}: {
  tone?: 'muted' | 'primary' | 'live' | 'pass' | 'fail' | 'alert';
  children: React.ReactNode;
  className?: string;
}) {
  const styles = {
    muted: 'bg-surface-2 text-muted border-border',
    primary: 'bg-primary/15 text-primary-soft border-primary/35',
    live: 'bg-live/15 text-live border-live/35',
    pass: 'bg-pass/15 text-pass border-pass/35',
    fail: 'bg-fail/15 text-fail border-fail/35',
    alert: 'bg-alert/15 text-alert border-alert/35',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap ${styles[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

/* Modal */
export function Modal({
  open,
  title,
  onClose,
  children,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm">
      <div className={`glass w-full ${maxWidth} p-6 relative max-h-[90vh] overflow-y-auto`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex items-center justify-between gap-4 mb-4">
          <h2 className="text-xl font-display font-semibold text-text">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-2 rounded-input text-muted hover:text-text hover:bg-surface-2 transition min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* Server-authoritative countdown Timer */
export function Timer({
  endsAt,
  serverOffsetMs = 0,
  className = '',
}: {
  endsAt: string | null;
  serverOffsetMs?: number;
  className?: string;
}) {
  const [remainingMs, setRemainingMs] = useState<number | null>(() => {
    if (!endsAt) return null;
    return Math.max(0, new Date(endsAt).getTime() - (Date.now() + serverOffsetMs));
  });

  useEffect(() => {
    if (!endsAt) {
      setRemainingMs(null);
      return;
    }
    const tick = () => {
      setRemainingMs(Math.max(0, new Date(endsAt).getTime() - (Date.now() + serverOffsetMs)));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [endsAt, serverOffsetMs]);

  if (endsAt === null || remainingMs === null) {
    return (
      <span className={`font-mono tabular-nums text-sm text-muted px-2.5 py-1 rounded-input bg-surface-2 border border-border ${className}`}>
        No timer
      </span>
    );
  }

  const urgent = remainingMs <= 60_000;
  return (
    <span
      className={`font-mono tabular-nums text-sm sm:text-base font-semibold px-3 py-1 rounded-input border ${
        urgent
          ? 'bg-fail/15 text-fail border-fail/40'
          : 'bg-live/10 text-live border-live/30'
      } ${className}`}
      aria-live="polite"
    >
      {formatDuration(remainingMs)}
    </span>
  );
}

/* EmptyState & Skeleton */
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="bg-surface border border-border border-dashed rounded-card p-10 text-center flex flex-col items-center gap-3">
      <div className="w-12 h-12 rounded-2xl bg-surface-2 border border-border flex items-center justify-center text-live">
        {icon}
      </div>
      <h3 className="text-lg font-display font-semibold text-text">{title}</h3>
      <p className="text-sm text-muted max-w-md">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-input bg-surface-2 ${className}`} />;
}

/* Toast system */
type ToastTone = 'info' | 'pass' | 'fail' | 'alert';

interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

const ToastContext = createContext<{
  toast: (message: string, tone?: ToastTone) => void;
}>({ toast: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setItems((prev) => [...prev.slice(-4), { id, message, tone }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  const iconFor = (tone: ToastTone) => {
    if (tone === 'pass') return <CheckCircle2 size={16} className="text-pass shrink-0" />;
    if (tone === 'fail') return <AlertTriangle size={16} className="text-fail shrink-0" />;
    if (tone === 'alert') return <AlertTriangle size={16} className="text-alert shrink-0" />;
    return <Info size={16} className="text-live shrink-0" />;
  };

  const borderFor = (tone: ToastTone) => {
    if (tone === 'pass') return 'border-pass/40';
    if (tone === 'fail') return 'border-fail/40';
    if (tone === 'alert') return 'border-alert/50';
    return 'border-border';
  };

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={`pointer-events-auto bg-surface border ${borderFor(item.tone)} rounded-card px-4 py-3 shadow-xl flex items-start gap-2.5 text-sm text-text`}
          >
            {iconFor(item.tone)}
            <span className="flex-1">{item.message}</span>
            <button
              type="button"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
              aria-label="Dismiss notification"
              className="text-muted hover:text-text"
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
  return useContext(ToastContext);
}
