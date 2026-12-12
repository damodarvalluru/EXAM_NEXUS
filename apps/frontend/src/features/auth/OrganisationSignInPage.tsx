import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ORGANISATION_DEPARTMENTS } from '@examnexus/shared';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from './AuthProvider';

type LoginMode = 'ORG_ADMIN' | 'ORG_USER';

export function OrganisationSignInPage() {
  const [mode, setMode] = useState<LoginMode | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [organisationSlug, setOrganisationSlug] = useState('');
  const [roleName, setRoleName] = useState('');
  const [departmentCode, setDepartmentCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();

  const submit = async () => {
    if (!mode) return;
    setError(null);
    setWorking(true);
    try {
      const result = await login(
        identifier,
        password,
        mode === 'ORG_USER' ? organisationSlug : undefined,
        {
          accountType: mode,
          ...(mode === 'ORG_USER' ? { roleName, departmentCode } : {}),
        },
      );
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from: '/org/dashboard' } });
      } else if (result.user.mustChangePassword) {
        navigate('/force-password-change', { replace: true });
      } else {
        navigate('/org/dashboard', { replace: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign-in failed');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-4 py-10">
      <div className="text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">Organisation access</p>
        <h1 className="mt-2 text-2xl font-semibold">Sign in</h1>
      </div>
      {!mode ? (
        <div className="grid gap-3">
          <Card>
            <Button className="w-full" onClick={() => setMode('ORG_ADMIN')}>Admin Login</Button>
          </Card>
          <Card>
            <Button className="w-full" variant="secondary" onClick={() => setMode('ORG_USER')}>User Login</Button>
          </Card>
        </div>
      ) : (
        <Card title={mode === 'ORG_ADMIN' ? 'Admin Login' : 'User Login'}>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block text-xs font-medium">
              Username or email
              <input
                className="input mt-1"
                autoComplete="username"
                required
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
              />
            </label>
            <label className="block text-xs font-medium">
              Password
              <input
                className="input mt-1"
                type="password"
                autoComplete="current-password"
                minLength={8}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {mode === 'ORG_USER' && (
              <>
                <label className="block text-xs font-medium">
                  Organisation slug
                  <input
                    className="input mt-1"
                    autoComplete="organization"
                    required
                    value={organisationSlug}
                    onChange={(event) => setOrganisationSlug(event.target.value)}
                  />
                </label>
                <label className="block text-xs font-medium">
                  Assigned role
                  <input
                    className="input mt-1"
                    required
                    placeholder="For example, EVALUATOR"
                    value={roleName}
                    onChange={(event) => setRoleName(event.target.value)}
                  />
                </label>
                <label className="block text-xs font-medium">
                  Department
                  <select
                    className="input mt-1"
                    required
                    value={departmentCode}
                    onChange={(event) => setDepartmentCode(event.target.value)}
                  >
                    <option value="">Select department</option>
                    {ORGANISATION_DEPARTMENTS.map((department) => (
                      <option key={department.code} value={department.code}>{department.name}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {error && <p className="rounded-lg border border-danger/20 bg-danger/5 p-2 text-xs text-danger">{error}</p>}
            <Button className="w-full" type="submit" disabled={working}>
              {working ? 'Verifying…' : 'Sign in'}
            </Button>
          </form>
          <button
            type="button"
            className="mt-3 text-xs font-medium text-brand hover:underline"
            onClick={() => { setMode(null); setError(null); }}
          >
            Back to sign-in options
          </button>
        </Card>
      )}
    </div>
  );
}
