import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
}

const variants: Record<Variant, string> = {
  primary:
    'bg-[linear-gradient(135deg,#2563eb_0%,#4f46e5_100%)] text-white shadow-[0_4px_14px_rgba(37,99,235,0.30)] hover:-translate-y-0.5 hover:shadow-[0_8px_22px_rgba(37,99,235,0.38)] hover:brightness-[1.03] active:translate-y-0',
  secondary:
    'border border-line bg-surface/80 text-ink shadow-sm hover:-translate-y-0.5 hover:border-brand/25 hover:bg-surface hover:shadow-md active:translate-y-0',
  ghost: 'text-muted hover:bg-surface-2/80 hover:text-ink',
};

export function Button({ variant = 'primary', className = '', ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`}
    />
  );
}
