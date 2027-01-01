import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { publicGet } from '../../lib/api-client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { useAuth } from './AuthProvider';
import { getIdTokenWithGoogle, isGoogleSignInConfigured } from './firebase';

type LoginMode = 'ORG_ADMIN' | 'ORG_USER';

interface ApprovedOrganisationOption {
  id: string;
  name: string;
  slug: string;
}

interface OrganisationDepartmentsResponse {
  organisationId: string;
  organisationName: string;
  organisationSlug: string;
  departments: Array<{ id: string; code: string | null; name: string }>;
  roles: Array<{ id: string; name: string }>;
}

export function OrganisationSignInPage() {
  const [mode, setMode] = useState<LoginMode | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [organisationSlug, setOrganisationSlug] = useState('');
  const [roleName, setRoleName] = useState('');
  const [departmentCode, setDepartmentCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [googleWorking, setGoogleWorking] = useState(false);
  const { user, status: authStatus, logout, login, firebaseLogin } = useAuth();
  const navigate = useNavigate();
  const googleConfigured = isGoogleSignInConfigured();
  const isLoggedInAsAppAdmin = authStatus === 'authenticated' && Boolean(user?.globalRole);

  const approvedOrgs = useQuery({
    queryKey: ['public', 'approved-organisations'],
    queryFn: ({ signal }) => publicGet<ApprovedOrganisationOption[]>('/organisations/public/approved', { signal }),
    enabled: mode === 'ORG_USER',
  });

  const orgCatalog = useQuery({
    queryKey: ['public', 'organisation-departments', organisationSlug],
    queryFn: ({ signal }) =>
      publicGet<OrganisationDepartmentsResponse>(
        `/organisations/public/${encodeURIComponent(organisationSlug)}/departments`,
        { signal },
      ),
    enabled: mode === 'ORG_USER' && Boolean(organisationSlug),
  });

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

  const onGoogle = async () => {
    setError(null);
    setGoogleWorking(true);
    try {
      const idToken = await getIdTokenWithGoogle();
      const result = await firebaseLogin(idToken);
      if (result.status === 'MFA_REQUIRED') {
        navigate('/mfa', { state: { from: '/org/dashboard' } });
      } else {
        navigate('/org/dashboard', { replace: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Google sign-in failed');
    } finally {
      setGoogleWorking(false);
    }
  };

  const departments = (orgCatalog.data?.departments ?? []).filter(
    (department): department is { id: string; code: string; name: string } => Boolean(department.code),
  );
  const roles = orgCatalog.data?.roles ?? [];

  return (
    <div className="mx-auto max-w-md space-y-4 py-10">
      <div className="text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">Organisation access</p>
        <h1 className="mt-2 text-2xl font-semibold">Sign in</h1>
      </div>
      {isLoggedInAsAppAdmin && (
        <div
          role="alert"
          className="rounded-2xl border border-warning/35 bg-warning/10 p-4 text-sm text-ink shadow-sm"
        >
          <p className="font-semibold text-warning">Already signed in as App Admin</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            You are currently logged in as <strong>{user?.email ?? 'Application Admin'}</strong> ({user?.globalRole}).
            Please log out of the app admin session before signing in as an organisation admin or staff member.
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-3 w-full"
            onClick={() => {
              void logout();
            }}
          >
            Logout App Admin to Continue
          </Button>
        </div>
      )}
      {!mode ? (
        <div className="grid gap-3">
          <Card>
            <Button className="w-full" disabled={isLoggedInAsAppAdmin} onClick={() => setMode('ORG_ADMIN')}>Admin Login</Button>
          </Card>
          <Card>
            <Button className="w-full" variant="secondary" disabled={isLoggedInAsAppAdmin} onClick={() => setMode('ORG_USER')}>Staff Login</Button>
          </Card>
        </div>
      ) : (
        <Card title={mode === 'ORG_ADMIN' ? 'Admin Login' : 'Staff Login'}>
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
              <PasswordInput
                className="input mt-1"
                toggleLabel="password"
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
                  Approved organisation
                  <select
                    className="input mt-1"
                    required
                    value={organisationSlug}
                    onChange={(event) => {
                      setOrganisationSlug(event.target.value);
                      setDepartmentCode('');
                      setRoleName('');
                    }}
                  >
                    <option value="">
                      {approvedOrgs.isLoading
                        ? 'Loading approved organisations…'
                        : 'Select approved organisation'}
                    </option>
                    {(approvedOrgs.data ?? []).map((org) => (
                      <option key={org.id} value={org.slug}>
                        {org.name} ({org.slug})
                      </option>
                    ))}
                  </select>
                </label>
                {approvedOrgs.isError && (
                  <p className="text-xs text-danger">
                    Could not load approved organisations. Check backend connectivity.
                  </p>
                )}

                {organisationSlug && (
                  <>
                    <label className="block text-xs font-medium">
                      Department
                      <select
                        className="input mt-1"
                        required
                        disabled={orgCatalog.isLoading || departments.length === 0}
                        value={departmentCode}
                        onChange={(event) => setDepartmentCode(event.target.value)}
                      >
                        <option value="">
                          {orgCatalog.isLoading
                            ? 'Loading organisation departments…'
                            : departments.length === 0
                              ? 'No departments added by this organisation yet'
                              : 'Select department'}
                        </option>
                        {departments.map((department) => (
                            <option key={department.id} value={department.code}>
                              {department.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="block text-xs font-medium">
                      Assigned role
                      <select
                        className="input mt-1"
                        required
                        disabled={orgCatalog.isLoading || roles.length === 0}
                        value={roleName}
                        onChange={(event) => setRoleName(event.target.value)}
                      >
                        <option value="">
                          {orgCatalog.isLoading
                            ? 'Loading assigned roles…'
                            : 'Select assigned role'}
                        </option>
                        {roles.map((role) => (
                          <option key={role.id} value={role.name}>
                            {role.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {orgCatalog.isError && (
                      <p className="text-xs text-danger">
                        Could not fetch departments for the selected organisation.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
            {error && <p role="alert" className="text-xs text-danger">{error}</p>}
            <Button
              type="submit"
              className="w-full"
              disabled={isLoggedInAsAppAdmin || working || (mode === 'ORG_USER' && (!organisationSlug || !departmentCode || !roleName))}
            >
              {working ? 'Signing in…' : 'Sign in'}
            </Button>
            {mode === 'ORG_ADMIN' && googleConfigured && (
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                disabled={googleWorking}
                onClick={() => void onGoogle()}
              >
                {googleWorking ? 'Connecting to Google…' : 'Continue with Google'}
              </Button>
            )}
            <div className="flex items-center justify-between text-xs text-muted">
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setMode(null);
                  setError(null);
                }}
              >
                Back to login options
              </button>
              <Link to="/password/forgot" className="text-brand no-underline">
                Forgot password?
              </Link>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
