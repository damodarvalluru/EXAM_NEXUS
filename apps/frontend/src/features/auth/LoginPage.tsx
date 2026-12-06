import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from './AuthProvider';
import { getIdTokenWithGoogle, isGoogleSignInConfigured } from './firebase';

const schema = z.object({
  identifier: z.string().min(1, 'Enter your registered identifier'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  organisationSlug: z.string().optional(),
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
  const { login, firebaseLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const googleConfigured = isGoogleSignInConfigured();
  const from = (location.state as { from?: string } | null)?.from;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { identifier: '', password: '', organisationSlug: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setSubmitError(null);
    try {
      const result = await login(values.identifier, values.password, values.organisationSlug);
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
        <form onSubmit={onSubmit} className="relative space-y-4" noValidate>
          <div>
            <label htmlFor="identifier" className="mb-1.5 block text-xs font-medium text-ink">
              Email or username (or student ID / roll number)
            </label>
            <input
              id="identifier"
              autoComplete="username"
              className="input"
              {...register('identifier')}
            />
            {errors.identifier && <p className="mt-1 text-xs text-danger">{errors.identifier.message}</p>}
          </div>
          <div>
            <label htmlFor="organisationSlug" className="mb-1.5 block text-xs font-medium text-muted">
              Organisation code (optional — for Roll No. / Student ID)
            </label>
            <input
              id="organisationSlug"
              className="input"
              placeholder="e.g. demo-academy"
              {...register('organisationSlug')}
            />
          </div>
          <div>
            <label htmlFor="password" className="mb-1.5 block text-xs font-medium text-ink">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              className="input"
              {...register('password')}
            />
            {errors.password && <p className="mt-1 text-xs text-danger">{errors.password.message}</p>}
          </div>
          {submitError && <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">{submitError}</p>}
          <Button type="submit" className="w-full" disabled={isSubmitting}>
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
          disabled={!googleConfigured || googleWorking || isSubmitting}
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
          <Link to="/register" className="font-medium text-brand no-underline hover:underline">Register an organisation</Link>
          <Link to="/password/forgot" className="font-medium text-brand no-underline hover:underline">Forgot password?</Link>
          <Link to="/verify-certificate" className="font-medium text-brand no-underline hover:underline">Verify a certificate</Link>
        </div>
      </Card>
    </div>
  );
}
