import type { ReactNode } from 'react';

interface CardProps {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
}

export function Card({ title, subtitle, children, className = '' }: CardProps) {
  return (
    <section
      className={`rounded-2xl border border-line/80 bg-surface/90 p-5 shadow-card backdrop-blur-sm transition-all duration-200 ${className}`}
    >
      {(title || subtitle) && (
        <header className="mb-4">
          {title && <h2 className="text-sm font-semibold tracking-wide text-ink">{title}</h2>}
          {subtitle && <p className="mt-1 text-xs leading-relaxed text-muted">{subtitle}</p>}
        </header>
      )}
      {children}
    </section>
  );
}
