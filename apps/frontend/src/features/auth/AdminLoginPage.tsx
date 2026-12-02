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
      setSubmitError(error instanceof Error ? error.message : 'Admin sign-in failed');
    }
  };

  return (
    <div className="mx-auto max-w-md py-10">
      <Card
        title="Super Admin sign in"
        subtitle={isPin ? 'PIN authentication — no email required' : 'Password authentication — no email required'}
      >
        <div className="mb-6 flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand">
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
            className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
              isPin ? 'border-line bg-surface-2 text-muted hover:border-brand/40' : 'border-brand bg-brand/10 text-brand'
            }`}
          >
            Password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isPin}
            onClick={() => switchMethod('pin')}
            className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
              isPin ? 'border-brand bg-brand/10 text-brand' : 'border-line bg-surface-2 text-muted hover:border-brand/40'
            }`}
          >
            PIN
          </button>
        </div>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor={inputId} className="mb-1 block text-xs font-medium">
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
              className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
            />
            {isPin ? (
              <>
                <p className="mt-1 text-xs text-muted">{PIN_REQUIREMENTS.join(' · ')}</p>
                <p className="mt-2 text-xs text-muted">
                  PIN sign-in uses the same Super Admin permissions, session security, rate limits and
                  audit controls as password sign-in. Sensitive actions still require step-up
                  authentication.
                </p>
              </>
            ) : (
              <p className="mt-1 text-xs text-muted">
                Passwords may contain letters, numbers and special characters.
              </p>
            )}
          </div>
          {submitError && <p className="text-xs text-danger">{submitError}</p>}
          <Button type="submit" className="w-full">
            Sign in
          </Button>
        </form>
        <div className="mt-4 flex items-center justify-between gap-2 text-xs text-muted">
          <Link to="/" className="inline-flex items-center gap-1 text-brand no-underline">
            <ArrowRight size={14} className="rotate-180" /> Back to home
          </Link>
          <Link to="/login" className="text-brand no-underline">
            Organisation sign in
          </Link>
        </div>
      </Card>
    </div>
  );
}
