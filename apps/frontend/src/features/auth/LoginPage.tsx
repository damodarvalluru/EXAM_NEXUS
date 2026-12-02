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
  identifier: z.string().min(3, 'Enter your registered identifier'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

type LoginValues = z.infer<typeof schema>;

function destination(user: {
  globalRole: string | null;
  tenantRoles: string[];
}): string {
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
      navigate(from ?? destination(result.user), { replace: true });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Sign-in failed');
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
    <div className="mx-auto flex max-w-md flex-col gap-4 py-10">
      <Card title="Sign in" subtitle="Organisation and candidate portal">
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor="identifier" className="mb-1 block text-xs font-medium">
              Official organisation email or username
            </label>
            <input
              id="identifier"
              autoComplete="username"
              className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
              {...register('identifier')}
            />
            {errors.identifier && <p className="mt-1 text-xs text-danger">{errors.identifier.message}</p>}
          </div>
          <div>
            <label htmlFor="password" className="mb-1 block text-xs font-medium">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
              {...register('password')}
            />
            {errors.password && <p className="mt-1 text-xs text-danger">{errors.password.message}</p>}
          </div>
          {submitError && <p className="text-xs text-danger">{submitError}</p>}
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? 'Verifying…' : 'Sign in'}
          </Button>
        </form>

        <div className="my-4 flex items-center gap-3 text-xs text-muted">
          <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
        </div>
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          onClick={onGoogle}
          disabled={!googleConfigured || googleWorking || isSubmitting}
        >
          {googleWorking ? 'Opening Google…' : 'Continue with Google'}
        </Button>
        {!googleConfigured && (
          <p className="mt-2 text-xs text-muted">
            Google sign-in is not configured for this deployment. Use your registered official email or
            username.
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <Link to="/register" className="text-brand no-underline">Register an organisation</Link>
          <Link to="/password/forgot" className="text-brand no-underline">Forgot password?</Link>
          <Link to="/verify-certificate" className="text-brand no-underline">Verify a certificate</Link>
        </div>
      </Card>
    </div>
  );
}
