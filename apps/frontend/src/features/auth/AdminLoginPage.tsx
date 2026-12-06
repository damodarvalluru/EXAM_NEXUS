import { useState, type FormEvent } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { PIN_MAX_LENGTH, PIN_REQUIREMENTS, isValidPin } from '@examnexus/shared';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from './AuthProvider';

type AdminMethod = 'password' | 'pin';

export function AdminLoginPage() {
  const [method, setMethod] = useState<AdminMethod>('password');
  const [secret, setSecret] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { adminLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  const isPin = method === 'pin';
  const inputId = isPin ? 'admin-pin' : 'admin-password';

  const switchMethod = (next: AdminMethod) => {
    setMethod(next);
    setSecret('');
    setSubmitError(null);
  };

  const updateSecret = (value: string) => {
    setSecret(isPin ? value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH) : value);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitError(null);
    if (!secret) {
      setSubmitError(isPin ? 'Enter your Super Admin PIN' : 'Enter your Super Admin password');
      return;
    }
    if (isPin && !isValidPin(secret)) {
      setSubmitError('PINs are digits only and must be 6-12 characters');
      return;
    }
    try {
      const result = await adminLogin(isPin ? { pin: secret } : { password: secret });
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from: from ?? '/admin/overview' }, replace: true });
        return;
      }
      navigate(from ?? '/admin/overview', { replace: true });
    } catch (error) {
      setSubmitError(
        error instanceof TypeError
          ? 'Could not reach the authentication API. Check that the backend is running and that this origin is allowed.'
          : error instanceof Error
            ? error.message
            : 'Admin sign-in failed',
      );
    }
  };

  return (
    <div className="relative mx-auto max-w-md py-10">
      <div aria-hidden="true" className="pointer-events-none absolute -top-8 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full bg-brand/15 blur-3xl" />
      <div className="relative mb-6 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[linear-gradient(135deg,#2563eb_0%,#4f46e5_100%)] text-white shadow-[0_10px_28px_rgba(37,99,235,0.35)]">
          <ShieldCheck size={24} aria-hidden="true" />
        </div>
        <p className="mt-4 text-xs font-semibold uppercase tracking-[0.18em] text-brand">Platform administration</p>
      </div>
      <Card
        title="Super Admin sign in"
        subtitle={isPin ? 'PIN authentication - no email required' : 'Password authentication - no email required'}
        className="relative overflow-hidden shadow-[0_18px_50px_rgba(15,23,42,0.10)]"
      >
        <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-brand/10 blur-2xl" />
        <div className="relative mb-6 flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand ring-1 ring-brand/10">
            <ShieldCheck size={22} aria-hidden="true" />
          </span>
          <p className="text-sm leading-6 text-muted">
            This portal is reserved for the platform administrator. Organisation accounts sign in
            separately.
          </p>
        </div>
        <div className="mb-5 grid grid-cols-2 gap-2" role="tablist" aria-label="Super Admin authentication method">
          <button
            type="button"
            role="tab"
            aria-selected={!isPin}
            onClick={() => switchMethod('password')}
            className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-all duration-200 ${
              isPin ? 'border-line bg-surface-2 text-muted hover:border-brand/40 hover:text-ink' : 'border-brand/30 bg-brand/10 text-brand shadow-sm'
            }`}
          >
            Password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isPin}
            onClick={() => switchMethod('pin')}
            className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-all duration-200 ${
              isPin ? 'border-brand/30 bg-brand/10 text-brand shadow-sm' : 'border-line bg-surface-2 text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            PIN
          </button>
        </div>
        <form onSubmit={onSubmit} className="relative space-y-4" noValidate>
          <div>
            <label htmlFor={inputId} className="mb-1.5 block text-xs font-medium text-ink">
              {isPin ? 'Super Admin PIN' : 'Super Admin password'}
            </label>
            <input
              id={inputId}
              type="password"
              inputMode={isPin ? 'numeric' : 'text'}
              autoComplete={isPin ? 'off' : 'current-password'}
              placeholder={isPin ? 'Enter your PIN' : 'Enter your password'}
              maxLength={isPin ? PIN_MAX_LENGTH : 200}
              value={secret}
              onChange={(event) => updateSecret(event.target.value)}
              className="input"
            />
            {isPin ? (
              <>
                <p className="mt-1.5 text-xs text-muted">{PIN_REQUIREMENTS.join(' · ')}</p>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  PIN sign-in uses the same Super Admin permissions, session security, rate limits and
                  audit controls as password sign-in. Sensitive actions still require step-up
                  authentication.
                </p>
              </>
            ) : (
              <p className="mt-1.5 text-xs text-muted">
                Passwords may contain letters, numbers and special characters.
              </p>
            )}
          </div>
          {submitError && <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">{submitError}</p>}
          <Button type="submit" className="w-full">
            Sign in
          </Button>
        </form>
        <div className="mt-5 flex items-center justify-between gap-2 text-xs text-muted">
          <Link to="/" className="inline-flex items-center gap-1 font-medium text-brand no-underline hover:underline">
            <ArrowRight size={14} className="rotate-180" /> Back to home
          </Link>
          <Link to="/login" className="font-medium text-brand no-underline hover:underline">
            Organisation sign in
          </Link>
        </div>
      </Card>
    </div>
  );
}
