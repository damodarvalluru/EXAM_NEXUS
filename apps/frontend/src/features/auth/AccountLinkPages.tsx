import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { CountryCode } from 'libphonenumber-js';
import { PASSWORD_REQUIREMENTS, isStrongPassword } from '@examnexus/shared';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { CodeBoxInput } from '../../components/ui/CodeBoxInput';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { publicPost } from '../../lib/api-client';
import { COUNTRY_OPTIONS, countryDialCode, detectCountry, normaliseMobile } from '../../lib/phone';
import { useAuth } from './AuthProvider';

function useAction() {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, success: string): Promise<unknown | null> => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const result = await action();
      const detail = result && typeof result === 'object' && 'message' in result ? String((result as { message: unknown }).message) : null;
      setMessage(detail ?? success);
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed');
      return null;
    } finally {
      setBusy(false);
    }
  };
  const clearFeedback = () => {
    setError(null);
    setMessage(null);
  };
  return { error, message, busy, run, clearFeedback };
}

function Feedback({ error, message }: { error: string | null; message: string | null }) {
  return (
    <>
      {error && <p className="text-xs text-danger">{error}</p>}
      {message && <p className="text-xs text-success">{message}</p>}
    </>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get('token') ?? '');
  const { error, message, busy, run } = useAction();
  const autoVerified = useRef(false);
  const verify = (value: string) =>
    void run(() => publicPost('/auth/verify-email', { token: value }), 'Email verified. You can sign in now.');

  useEffect(() => {
    const linkToken = params.get('token');
    if (!linkToken || autoVerified.current) return;
    autoVerified.current = true;
    verify(linkToken);
    // A verification link is redeemed once on arrival; manual retry stays available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    verify(token);
  };
  return (
    <div className="mx-auto max-w-md py-10">
      <Card title="Verify email" subtitle="Use the token issued by the registration or verification API.">
        <form onSubmit={submit} className="space-y-3">
          <input className="input" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Verification token" />
          <Feedback error={error} message={message} />
          <Button type="submit" disabled={busy || !token} className="w-full">{busy ? 'Verifying…' : 'Verify email'}</Button>
        </form>
      </Card>
    </div>
  );
}

export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get('token') ?? '');
  const [password, setPassword] = useState('');
  const { error, message, busy, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => publicPost('/organisations/invitations/accept', { token, password }),
      'Invitation accepted. You can sign in with your new password.',
    );
  };
  return (
    <div className="mx-auto max-w-md py-10">
      <Card title="Accept invitation" subtitle="Set a strong password to activate your account.">
        <form onSubmit={submit} className="space-y-3">
          <input className="input" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Invitation token" />
          <PasswordInput toggleLabel="new password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="New password" />
          <p className="text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
          <Feedback error={error} message={message} />
          <Button type="submit" disabled={busy || !token || !isStrongPassword(password)} className="w-full">{busy ? 'Activating…' : 'Accept invitation'}</Button>
        </form>
      </Card>
    </div>
  );
}

const RESEND_SECONDS = 60;

export function ForgotPasswordPage() {
  const [country, setCountry] = useState<CountryCode>(() => detectCountry());
  const [number, setNumber] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [emailValidationError, setEmailValidationError] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(false);
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'mobile' | 'otp'>('mobile');
  const [cooldown, setCooldown] = useState(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { error, message, busy, run, clearFeedback } = useAction();
  const emailReset = useAction();

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown > 0]);

  const requestCode = async (resend = false) => {
    setValidationError(null);
    const target = resend ? mobile : normaliseMobile(country, number);
    if (!target) {
      setValidationError('Enter a valid mobile number for the selected country code.');
      return;
    }
    const result = await run(
      () =>
        publicPost('/auth/password/mobile/request', {
          mobile: target,
          countryCode: countryDialCode(country),
        }),
      'Verification code sent.',
    );
    if (result) {
      setMobile(target);
      setStep('otp');
      setCode('');
      setCooldown(RESEND_SECONDS);
    }
  };

  const verifyCode = async (overrideCode?: string) => {
    const activeCode = (overrideCode ?? code).replace(/\D/g, '');
    if (activeCode.length < 5) {
      setValidationError(`Enter all 5 digits of your verification code (${activeCode.length}/5 entered).`);
      return;
    }
    setValidationError(null);
    const result = await run(
      () =>
        publicPost<{ ticket: string }>('/auth/password/mobile/verify', {
          mobile,
          countryCode: countryDialCode(country),
          code: activeCode,
        }),
      'Code verified.',
    );
    if (result && typeof result === 'object' && 'ticket' in result) {
      navigate('/password/reset', { state: { ticket: String(result.ticket), mobile } });
    }
  };

  const requestEmailReset = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setEmailValidationError('Enter a valid registered email address.');
      return;
    }
    setEmailValidationError(null);
    const result = await emailReset.run(
      () => publicPost('/auth/password/forgot', { email: trimmed }),
      'If the account exists, a reset link has been issued.',
    );
    if (result !== null) setEmailSent(true);
  };

  return (
    <div className="mx-auto max-w-md py-10">
      <Card
        title="Reset password"
        subtitle={
          step === 'mobile'
            ? 'Enter the mobile number used during registration.'
            : 'Enter the 5-digit verification code sent to your mobile number and email.'
        }
      >
        {step === 'mobile' ? (
          <form onSubmit={(event) => { event.preventDefault(); void requestCode(); }} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div>
                <label htmlFor="countryCode" className="mb-1 block text-xs font-medium">Country code</label>
                <select
                  id="countryCode"
                  className="input w-full"
                  value={country}
                  onChange={(event) => {
                    setCountry(event.target.value as CountryCode);
                    setValidationError(null);
                  }}
                >
                  {COUNTRY_OPTIONS.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="mobile" className="mb-1 block text-xs font-medium">Registered mobile number</label>
                <input
                  id="mobile"
                  className="input"
                  type="tel"
                  autoComplete="tel-national"
                  value={number}
                  onChange={(event) => {
                    setNumber(event.target.value);
                    setValidationError(null);
                  }}
                  placeholder="555 123 4567"
                />
              </div>
            </div>
            <p className="text-xs text-muted">
              Select your country from all {COUNTRY_OPTIONS.length} supported regions, then enter your registered number.
              {number.trim() && normaliseMobile(country, number) ? (
                <span className="ml-1 font-mono text-ink">({normaliseMobile(country, number)})</span>
              ) : null}
            </p>
            <Feedback error={error ?? validationError} message={message} />
            <Button type="submit" disabled={busy || !number.trim()} className="w-full">{busy ? 'Sending…' : 'Send verification code'}</Button>
            <p className="text-center text-xs text-muted"><Link to="/login" className="text-brand no-underline">Back to sign in</Link></p>
          </form>
        ) : (
          <form onSubmit={(event) => { event.preventDefault(); void verifyCode(); }} className="space-y-4">
            <CodeBoxInput
              length={5}
              variant="otp"
              idPrefix="forgot-otp"
              label="5-digit verification code"
              value={code}
              onChange={(next) => {
                setCode(next);
                if (validationError) setValidationError(null);
              }}
              onComplete={(completeCode) => {
                void verifyCode(completeCode);
              }}
              disabled={busy}
              error={error ?? validationError}
              hint={`Code sent to ${mobile}. The 5-digit code expires in 10 minutes.`}
            />
            {message && <p className="text-center text-xs text-success">{message}</p>}
            <Button type="submit" disabled={busy} className="w-full">{busy ? 'Verifying…' : 'Verify code'}</Button>
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              disabled={busy || cooldown > 0}
              onClick={() => void requestCode(true)}
            >
              {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
            </Button>
            <button
              type="button"
              className="w-full text-center text-xs text-brand"
              onClick={() => { setStep('mobile'); setCode(''); setValidationError(null); clearFeedback(); }}
            >
              Use a different number
            </button>
          </form>
        )}
      </Card>
      <Card title="Reset by email" subtitle="Receive a single-use reset link at your registered email address.">
        {emailSent ? (
          <p className="text-xs text-success">{emailReset.message ?? 'If the account exists, a reset link has been issued.'}</p>
        ) : (
          <form onSubmit={(event) => void requestEmailReset(event)} className="space-y-3">
            <label htmlFor="reset-email" className="block text-xs font-medium">Registered email address</label>
            <input
              id="reset-email"
              className="input w-full"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setEmailValidationError(null);
                emailReset.clearFeedback();
              }}
              placeholder="name@organisation.com"
              required
            />
            <Feedback error={emailValidationError ?? emailReset.error} message={emailReset.message} />
            <Button type="submit" disabled={emailReset.busy || !email.trim()} className="w-full">{emailReset.busy ? 'Sending…' : 'Email reset link'}</Button>
          </form>
        )}
      </Card>
    </div>
  );
}

export function ResetPasswordPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const state = location.state as { ticket?: string; mobile?: string } | null;
  const ticket = state?.ticket ?? '';
  const mobile = state?.mobile ?? '';
  const emailToken = searchParams.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { error, message, busy, run } = useAction();

  if (!emailToken && (!ticket || !mobile)) {
    return (
      <div className="mx-auto max-w-md py-10">
        <Card title="Choose a new password" subtitle="Verify your registered mobile number first.">
          <p className="text-xs text-muted">The password-reset window opens only after a valid verification code.</p>
          <p className="mt-3 text-center text-xs"><Link to="/password/forgot" className="text-brand no-underline">Start password reset</Link></p>
        </Card>
      </div>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => emailToken
        ? publicPost('/auth/password/reset', { token: emailToken, newPassword: password })
        : publicPost('/auth/password/mobile/confirm', { mobile, ticket, newPassword: password }),
      'Password reset. You can sign in now.',
    ).then((result) => {
      if (result) setDone(true);
    });
  };

  return (
    <div className="mx-auto max-w-md py-10">
      <Card title="Choose a new password" subtitle="Use a strong password. Your old password is not required.">
        {done ? (
          <>
            <p className="text-xs text-success">{message ?? 'Password reset. You can sign in now.'}</p>
            <p className="mt-2 text-xs"><Link to="/login" className="text-brand no-underline">Sign in with your new password</Link></p>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <PasswordInput toggleLabel="new password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="New password" />
            <p className="text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
            <Feedback error={error} message={message} />
            <Button type="submit" disabled={busy || !isStrongPassword(password)} className="w-full">{busy ? 'Resetting…' : 'Reset password'}</Button>
          </form>
        )}
      </Card>
    </div>
  );
}

export function ForcePasswordChangePage() {
  const { user, firstLoginPasswordChange, logout } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    setBusy(true);
    try {
      const result = await firstLoginPasswordChange(currentPassword, newPassword);
      if (result.status === 'AUTHENTICATED') {
        const dest = result.user.globalRole
          ? '/admin/overview'
          : result.user.tenantRoles.includes('CANDIDATE')
            ? '/candidate/exams'
            : '/org/dashboard';
        navigate(dest, { replace: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Password change failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md py-10">
      <Card
        title="Change temporary password"
        subtitle={`Signed in as ${user?.email ?? 'candidate'}. Set a personal password before accessing examinations.`}
      >
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="temp-password">Temporary password</label>
            <PasswordInput
              id="temp-password"
              toggleLabel="temporary password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              placeholder="Enter current temporary password"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="new-password">New password</label>
            <PasswordInput
              id="new-password"
              toggleLabel="new password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="Choose a strong new password"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="confirm-password">Confirm new password</label>
            <PasswordInput
              id="confirm-password"
              toggleLabel="confirm new password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Re-enter new password"
            />
          </div>
          <p className="text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
          {error && <p className="text-xs text-danger">{error}</p>}
          <Button
            type="submit"
            className="w-full"
            disabled={busy || !currentPassword || !isStrongPassword(newPassword) || newPassword !== confirmPassword}
          >
            {busy ? 'Updating password…' : 'Set permanent password'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => void logout().then(() => navigate('/login', { replace: true }))}
          >
            Sign out
          </Button>
        </form>
      </Card>
    </div>
  );
}
