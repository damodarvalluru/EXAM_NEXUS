import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { CodeBoxInput } from '../../components/ui/CodeBoxInput';
import { useAuth } from './AuthProvider';

export function MfaPage() {
  const { challengeToken, verifyMfa, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { from?: string; isAdmin?: boolean } | null;
  const from = state?.from;
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (code.length > 0) setRecoveryCode('');
  }, [code]);

  // Navigate shortly after the authenticated state and success alert render.
  useEffect(() => {
    if (destination && status === 'authenticated') {
      const timer = window.setTimeout(() => {
        navigate(destination, { replace: true });
      }, 900);
      return () => window.clearTimeout(timer);
    }
  }, [destination, status, navigate]);

  const performVerify = useCallback(
    async (totpOverride?: string) => {
      const activeCode = (totpOverride ?? code).replace(/\D/g, '');
      const activeRecovery = recoveryCode.trim();
      if (!activeRecovery && activeCode.length > 0 && activeCode.length < 6) {
        setError(`Enter all 6 digits from your authenticator app (${activeCode.length}/6 entered).`);
        return;
      }
      if (!activeRecovery && activeCode.length === 0) {
        setError('Enter the 6-digit authenticator code or a recovery code.');
        return;
      }
      setError(null);
      setBusy(true);
      try {
        const result = await verifyMfa(
          activeRecovery ? undefined : activeCode,
          activeRecovery || undefined,
        );
        const isSuperAdmin = result.user.globalRole === 'SUPER_ADMIN';
        setSuccessMessage(
          isSuperAdmin
            ? 'Authenticator verified — successfully logged in as the application admin.'
            : 'Authenticator verified — successfully signed in.',
        );
        const roleDestination = result.user.globalRole
          ? '/admin/overview'
          : result.user.tenantRoles.includes('CANDIDATE')
            ? '/candidate/exams'
            : '/org/dashboard';
        setDestination(from ?? roleDestination);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'MFA verification failed');
      } finally {
        setBusy(false);
      }
    },
    [code, recoveryCode, verifyMfa, from],
  );

  // Keep rendering while submission is in flight or showing the success alert.
  if (!challengeToken && !busy && !destination) return <Navigate to="/login" replace />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void performVerify();
  };

  return (
    <div className="admin-login-shell">
      <div aria-hidden="true" className="pointer-events-none absolute -top-10 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full bg-brand/20 blur-3xl" />
      <div className="relative mb-6 text-center">
        <div className="admin-login-badge">
          <ShieldCheck size={28} aria-hidden="true" />
        </div>
        <p className="mt-4 text-xs font-bold uppercase tracking-[0.2em] text-brand">
          {state?.isAdmin ? 'App Admin Security Check' : 'Two-Factor Verification'}
        </p>
      </div>
      {successMessage ? (
        <div role="status" className="admin-success-toast flex-col py-8 text-center">
          <CheckCircle2 size={42} className="text-success" />
          <p className="text-base font-semibold text-ink">{successMessage}</p>
          <p className="text-xs text-muted">Redirecting to your dashboard…</p>
        </div>
      ) : (
        <Card
          title="Multi-factor verification"
          subtitle="Enter the 6-digit code from your authenticator app — verifies automatically once all 6 digits are entered."
          className="admin-login-card"
        >
          <form onSubmit={submit} className="space-y-5" noValidate>
            <CodeBoxInput
              length={6}
              variant="mfa"
              idPrefix="mfa-code"
              label="Authenticator code"
              value={code}
              onChange={(next) => {
                setCode(next);
                if (error) setError(null);
              }}
              onComplete={(completeCode) => {
                void performVerify(completeCode);
              }}
              disabled={busy}
              error={error}
              hint="6-digit time-based code from Google Authenticator, Authy, or Microsoft Authenticator."
            />
            <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-muted">
              <span className="h-px flex-1 bg-line" />
              <span>or</span>
              <span className="h-px flex-1 bg-line" />
            </div>
            <div>
              <label htmlFor="recovery" className="mb-1.5 block text-xs font-medium text-muted">
                Use a one-time recovery code
              </label>
              <input
                id="recovery"
                value={recoveryCode}
                onChange={(event) => {
                  setRecoveryCode(event.target.value);
                  setCode('');
                  setError(null);
                }}
                className="input text-sm"
                placeholder="XXXX-XXXX-XXXX-XXXX"
              />
            </div>
            <Button type="submit" className="w-full py-2.5" disabled={busy}>
              {busy ? 'Verifying authenticator code…' : 'Verify and continue'}
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
