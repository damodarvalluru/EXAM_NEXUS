import { useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { PIN_MAX_LENGTH, PIN_REQUIREMENTS, isValidPin } from '@examnexus/shared';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from './AuthProvider';

type AdminMethod = 'password' | 'pin';

export function AdminLoginPage() {
  const [method, setMethod] = useState<AdminMethod>('password');
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [successAlert, setSuccessAlert] = useState<string | null>(null);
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
    setSubmitting(true);
    try {
      const result = await adminLogin(isPin ? { pin: secret } : { password: secret });
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from: from ?? '/admin/overview', isAdmin: true }, replace: true });
        return;
      }
      setSuccessAlert('Successfully signed in as the application admin.');
      window.setTimeout(() => {
        navigate(from ?? '/admin/overview', { replace: true });
      }, 650);
    } catch (error) {
      setSubmitError(
        error instanceof TypeError
          ? 'Could not reach the authentication API. Check that the backend is running and that this origin is allowed.'
          : error instanceof Error
            ? error.message
            : 'Admin sign-in failed',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-login-shell">
      <div aria-hidden="true" className="pointer-events-none absolute -top-12 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-brand/20 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-8 right-0 h-44 w-44 rounded-full bg-indigo-500/15 blur-3xl" />
      <div className="relative mb-6 text-center">
        <div className="admin-login-badge">
          <ShieldCheck size={28} aria-hidden="true" />
        </div>
        <p className="mt-4 text-xs font-bold uppercase tracking-[0.22em] text-brand">Platform Administration</p>
        <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-ink">App Admin Portal</h1>
      </div>
      {successAlert && (
        <div role="status" className="admin-success-toast mb-4">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>{successAlert}</span>
        </div>
      )}
      <Card
        title="Super Admin sign in"
        subtitle={isPin ? 'PIN authentication — press Enter to verify' : 'Password authentication — press Enter to verify'}
        className="admin-login-card"
      >
        <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-brand/10 blur-2xl" />
        <div className="relative mb-6 flex items-center gap-3 rounded-2xl border border-brand/15 bg-brand/[0.04] p-3.5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand ring-1 ring-brand/15">
            <ShieldCheck size={20} aria-hidden="true" />
          </span>
          <p className="text-xs leading-relaxed text-muted">
            Reserved for the platform administrator. Mandatory 6-digit authenticator-app MFA follows credential verification when enrolled.
          </p>
        </div>
        <div className="mb-5 grid grid-cols-2 gap-2" role="tablist" aria-label="Super Admin authentication method">
          <button
            type="button"
            role="tab"
            aria-selected={!isPin}
            onClick={() => switchMethod('password')}
            className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-all duration-200 ${
              isPin ? 'border-line bg-surface-2 text-muted hover:border-brand/40 hover:text-ink' : 'border-brand/35 bg-brand/10 text-brand shadow-sm'
            }`}
          >
            <Lock size={15} /> Password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isPin}
            onClick={() => switchMethod('pin')}
            className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-all duration-200 ${
              isPin ? 'border-brand/35 bg-brand/10 text-brand shadow-sm' : 'border-line bg-surface-2 text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            <KeyRound size={15} /> PIN
          </button>
        </div>
        <form onSubmit={(event) => void onSubmit(event)} className="relative space-y-4" noValidate>
          <div>
            <label htmlFor={inputId} className="mb-1.5 block text-xs font-semibold text-ink">
              {isPin ? 'Super Admin PIN' : 'Super Admin password'}
            </label>
            <div className="relative">
              <input
                id={inputId}
                type={showSecret ? 'text' : 'password'}
                inputMode={isPin ? 'numeric' : 'text'}
                autoComplete={isPin ? 'off' : 'current-password'}
                placeholder={isPin ? 'Enter your 6–12 digit PIN' : 'Enter your password'}
                maxLength={isPin ? PIN_MAX_LENGTH : 200}
                value={secret}
                onChange={(event) => updateSecret(event.target.value)}
                className="input pr-10 transition-all duration-200"
              />
              <button
                type="button"
                aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                onClick={() => setShowSecret((value) => !value)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-muted transition hover:text-ink"
              >
                {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {isPin ? (
              <>
                <p className="mt-1.5 text-xs text-muted">{PIN_REQUIREMENTS.join(' · ')}</p>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  PIN sign-in uses the same Super Admin permissions, session security, rate limits and
                  audit controls as password sign-in. Press <strong>Enter</strong> to proceed to authenticator verification.
                </p>
              </>
            ) : (
              <p className="mt-1.5 text-xs text-muted">
                Passwords may contain letters, numbers and special characters. Press <strong>Enter</strong> to verify.
              </p>
            )}
          </div>
          {submitError && (
            <p role="alert" className="rounded-xl border border-danger/25 bg-danger/[0.06] px-3.5 py-2.5 text-xs font-medium text-danger">
              {submitError}
            </p>
          )}
          <Button type="submit" className="w-full py-3 shadow-[0_8px_22px_rgba(37,99,235,0.32)] transition-all duration-200 hover:-translate-y-0.5" disabled={submitting}>
            {submitting ? 'Verifying credentials…' : 'Sign in'}
          </Button>
        </form>
        <div className="mt-6 flex items-center justify-between gap-2 border-t border-line/60 pt-4 text-xs text-muted">
          <Link to="/" className="inline-flex items-center gap-1 font-medium text-brand no-underline hover:underline">
            <ArrowRight size={14} className="rotate-180" /> Back to home
          </Link>
          <Link to="/org/sign-in" className="font-medium text-brand no-underline hover:underline">
            Organisation sign in
          </Link>
        </div>
      </Card>
    </div>
  );
}
