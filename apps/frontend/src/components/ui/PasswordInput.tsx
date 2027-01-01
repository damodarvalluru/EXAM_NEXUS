import { forwardRef, useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  toggleLabel?: string;
}

/**
 * Reusable password/secret input with an accessible Show/Hide toggle.
 * Toggling visibility changes only the input `type` attribute, preserving
 * the entered value, validation, and react-hook-form refs intact.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  { className = 'input', toggleLabel = 'password', disabled, ...props },
  ref,
) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative w-full">
      <input
        {...props}
        ref={ref}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={`${className} pr-10`}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label={visible ? `Hide ${toggleLabel}` : `Show ${toggleLabel}`}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
        className="absolute inset-y-0 right-0 flex items-center justify-center px-3 text-muted transition hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
      >
        {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </button>
    </div>
  );
});
