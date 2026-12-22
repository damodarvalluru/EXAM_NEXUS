import type { ButtonHTMLAttributes } from 'react';
import { Loader2 } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  loading?: boolean;
}

const variants: Record<Variant, string> = {
  primary:
    'bg-[linear-gradient(135deg,#2563eb_0%,#4f46e5_100%)] text-white shadow-[0_4px_14px_rgba(37,99,235,0.28)] hover:-translate-y-0.5 hover:shadow-[0_8px_22px_rgba(37,99,235,0.36)] hover:brightness-[1.04] active:translate-y-0',
  secondary:
    'border border-line bg-surface text-ink shadow-xs hover:-translate-y-0.5 hover:border-brand/30 hover:bg-surface-2/60 hover:shadow-sm active:translate-y-0',
  outline:
    'border border-brand/35 bg-transparent text-brand hover:bg-brand/[0.06] active:bg-brand/10',
  ghost: 'text-muted hover:bg-surface-2/85 hover:text-ink',
  danger:
    'bg-danger text-white shadow-[0_4px_12px_rgba(239,68,68,0.24)] hover:-translate-y-0.5 hover:brightness-105 active:translate-y-0',
};

export function Button({
  variant = 'primary',
  loading = false,
  disabled,
  children,
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-55 ${variants[variant]} ${className}`}
    >
      {loading && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
