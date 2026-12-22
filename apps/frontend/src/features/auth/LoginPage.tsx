import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from './AuthProvider';
import { getIdTokenWithGoogle, isGoogleSignInConfigured } from './firebase';

const schema = z.object({
  identifier: z.string().min(1, 'Enter your username or email'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

type LoginValues = z.infer<typeof schema>;

function destination(user: {
  globalRole: string | null;
  tenantRoles: string[];
  mustChangePassword?: boolean;
}): string {
  if (user.mustChangePassword) return '/force-password-change';
  if (user.globalRole) return '/admin/overview';
  if (user.tenantRoles.includes('CANDIDATE')) return '/candidate/exams';
  return '/org/dashboard';
}

export function LoginPage() {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [googleWorking, setGoogleWorking] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const { user, status: authStatus, logout, login, firebaseLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const googleConfigured = isGoogleSignInConfigured();
  const isLoggedInAsAppAdmin = authStatus === 'authenticated' && Boolean(user?.globalRole);
  const from = (location.state as { from?: string } | null)?.from;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { identifier: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setSubmitError(null);
    try {
      const result = await login(values.identifier, values.password);
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from } });
        return;
      }
      if (result.user.mustChangePassword) {
        navigate('/force-password-change', { replace: true });
        return;
      }
      navigate(from ?? destination(result.user), { replace: true });
    } catch (error) {
      setSubmitError(
        error instanceof TypeError
          ? 'Could not reach the authentication API. Check that the backend is running and that this origin is allowed.'
          : error instanceof Error
            ? error.message
            : 'Sign-in failed',
      );
    }
  });

  const onGoogle = async () => {
    setSubmitError(null);
    setGoogleWorking(true);
    try {
      const idToken = await getIdTokenWithGoogle();
      const result = await firebaseLogin(idToken);
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from } });
        return;
      }
      navigate(from ?? destination(result.user), { replace: true });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Google sign-in failed');
    } finally {
      setGoogleWorking(false);
    }
  };

  return (
    <div className="relative mx-auto flex max-w-md flex-col gap-4 py-10">
      <div aria-hidden="true" className="pointer-events-none absolute -top-10 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full bg-brand/15 blur-3xl" />
      <div className="relative mb-2 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[linear-gradient(135deg,#2563eb_0%,#4f46e5_100%)] text-base font-bold text-white shadow-[0_10px_28px_rgba(37,99,235,0.35)]">
          EX
        </div>
        <p className="mt-4 text-xs font-semibold uppercase tracking-[0.18em] text-brand">Welcome back</p>
      </div>
      <Card title="Sign in" subtitle="Organisation and candidate portal" className="relative overflow-hidden shadow-[0_18px_50px_rgba(15,23,42,0.10)]">
        <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-brand/10 blur-2xl" />
        {isLoggedInAsAppAdmin && (
          <div role="alert" className="relative mb-4 rounded-xl border border-warning/35 bg-warning/10 p-3.5 text-xs text-ink">
            <p className="font-semibold text-warning">Already signed in as App Admin</p>
            <p className="mt-1 text-muted">
              Log out of your app admin session ({user?.email}) before signing in as an organisation admin or user.
            </p>
            <Button type="button" variant="secondary" className="mt-2.5 w-full" onClick={() => void logout()}>
              Logout App Admin to Continue
            </Button>
          </div>
        )}
        <form onSubmit={onSubmit} className="relative space-y-4" noValidate>
          <div>
            <label htmlFor="identifier" className="mb-1.5 block text-xs font-medium text-ink">
              Username / Email
            </label>
            <input
              id="identifier"
              autoComplete="username"
              placeholder="Enter your username or email"
              className="input"
              {...register('identifier')}
            />
            {errors.identifier && <p className="mt-1 text-xs text-danger">{errors.identifier.message}</p>}
          </div>
          <div>
            <label htmlFor="password" className="mb-1.5 block text-xs font-medium text-ink">
              Password
            </label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                className="input pr-10"
                {...register('password')}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((value) => !value)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-muted transition hover:text-ink"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {errors.password && <p className="mt-1 text-xs text-danger">{errors.password.message}</p>}
          </div>
          {submitError && <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">{submitError}</p>}
          <Button type="submit" className="w-full" disabled={isSubmitting || isLoggedInAsAppAdmin}>
            {isSubmitting ? 'Verifying...' : 'Sign in'}
          </Button>
        </form>

        <div className="my-5 flex items-center gap-3 text-xs text-muted">
          <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
        </div>
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          onClick={onGoogle}
          disabled={!googleConfigured || googleWorking || isSubmitting || isLoggedInAsAppAdmin}
        >
          {googleWorking ? 'Opening Google...' : 'Continue with Google'}
        </Button>
        {!googleConfigured && (
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Google sign-in is not configured for this deployment. Use your registered official email or
            username.
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <Link to="/org/sign-in" className="font-medium text-brand no-underline hover:underline">Organisation sign in</Link>
          <Link to="/register" className="font-medium text-brand no-underline hover:underline">Register an organisation</Link>
          <Link to="/password/forgot" className="font-medium text-brand no-underline hover:underline">Forgot password?</Link>
          <Link to="/verify-certificate" className="font-medium text-brand no-underline hover:underline">Verify a certificate</Link>
        </div>
      </Card>
    </div>
  );
}
