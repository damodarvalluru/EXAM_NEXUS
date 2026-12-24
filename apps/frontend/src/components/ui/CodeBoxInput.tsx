import { useEffect, useRef } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';

export interface CodeBoxInputProps {
  /** Number of single-digit boxes (6 for Authenticator MFA, 5 for SMS/Email OTP). */
  length: 5 | 6;
  value: string;
  onChange: (value: string) => void;
  /** Called automatically once all `length` digits are entered. */
  onComplete?: (code: string) => void;
  disabled?: boolean;
  error?: string | null;
  label?: string;
  hint?: string;
  idPrefix?: string;
  autoFocus?: boolean;
  variant?: 'mfa' | 'otp';
}

/**
 * Accessible multi-box numeric code entry used across ExamNexus:
 * - 6 boxes for TOTP authenticator-app MFA verification
 * - 5 boxes for SMS/Email OTP verification
 * Supports keyboard auto-advance, backspace navigation, full paste, and
 * auto-submission once the final digit is entered.
 */
export function CodeBoxInput({
  length,
  value,
  onChange,
  onComplete,
  disabled = false,
  error = null,
  label,
  hint,
  idPrefix = 'code-box',
  autoFocus = true,
  variant = length === 6 ? 'mfa' : 'otp',
}: CodeBoxInputProps) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const lastCompletedRef = useRef<string>('');
  const digits = value.replace(/\D/g, '').slice(0, length);

  useEffect(() => {
    if (autoFocus && !disabled) {
      const targetIndex = Math.min(digits.length, length - 1);
      refs.current[targetIndex]?.focus();
    }
    // Focus only on mount or when enabled again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  useEffect(() => {
    if (digits.length < length) {
      lastCompletedRef.current = '';
      return;
    }
    if (onComplete && lastCompletedRef.current !== digits && !disabled) {
      lastCompletedRef.current = digits;
      onComplete(digits);
    }
  }, [digits, length, onComplete, disabled]);

  const setDigitAt = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const nextArr = Array.from({ length }, (_, idx) => digits[idx] ?? '');
      nextArr[index] = '';
      onChange(nextArr.join(''));
      return;
    }
    if (cleaned.length > 1) {
      const pasted = cleaned.slice(0, length);
      onChange(pasted);
      refs.current[Math.min(pasted.length, length - 1)]?.focus();
      return;
    }
    const nextArr = Array.from({ length }, (_, idx) => digits[idx] ?? '');
    nextArr[index] = cleaned;
    const next = nextArr.join('').replace(/\s/g, '');
    onChange(next.slice(0, length));
    if (index < length - 1) {
      refs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace') {
      if (!digits[index] && index > 0) {
        event.preventDefault();
        const nextArr = Array.from({ length }, (_, idx) => digits[idx] ?? '');
        nextArr[index - 1] = '';
        onChange(nextArr.join(''));
        refs.current[index - 1]?.focus();
      }
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      refs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < length - 1) {
      event.preventDefault();
      refs.current[index + 1]?.focus();
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, length);
    if (!pasted) return;
    onChange(pasted);
    refs.current[Math.min(pasted.length, length - 1)]?.focus();
  };

  const Icon = variant === 'mfa' ? ShieldCheck : KeyRound;
  const incomplete = digits.length > 0 && digits.length < length;

  return (
    <div className="space-y-2.5">
      {label && (
        <label
          htmlFor={`${idPrefix}-0`}
          className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted"
        >
          <Icon size={14} className="text-brand" aria-hidden="true" />
          <span>{label}</span>
        </label>
      )}
      <div
        className={`flex items-center justify-center gap-2 sm:gap-2.5 ${error ? 'code-box-shake' : ''} ${digits.length === length ? 'code-box-complete' : ''}`}
        role="group"
        aria-label={label ?? `${length}-digit verification code`}
      >
        {Array.from({ length }, (_, index) => {
          const char = digits[index] ?? '';
          const isFilled = Boolean(char);
          return (
            <input
              key={index}
              id={`${idPrefix}-${index}`}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="text"
              inputMode="numeric"
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              maxLength={length}
              aria-label={`Digit ${index + 1} of ${length}`}
              value={char}
              disabled={disabled}
              onChange={(event) => setDigitAt(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(index, event)}
              onPaste={handlePaste}
              onFocus={(event) => event.target.select()}
              className={`code-box-input ${isFilled ? 'code-box-filled' : ''} ${error ? 'code-box-error' : ''}`}
            />
          );
        })}
      </div>
      {hint && !error && (
        <p className="text-center text-xs text-muted">{hint}</p>
      )}
      {incomplete && !error && (
        <p className="text-center text-[11px] font-medium text-warning">
          Enter all {length} digits ({digits.length}/{length} entered).
        </p>
      )}
      {error && (
        <p role="alert" className="text-center text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
