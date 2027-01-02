import { useEffect, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DEFAULT_STUDENT_LOGIN_CONFIG,
  ORGANISATION_DEPARTMENTS,
  PASSWORD_REQUIREMENTS,
  PERMISSIONS,
  isStrongPassword,
  type CandidateCredentialsResult,
  type CandidateImportPreview,
  type CandidateImportResult,
  type CandidateView,
  type ExamView,
  type MemberView,
  type OrganisationDashboard,
  type OrganisationView,
  type RoleView,
  type StudentLoginConfig,
  type StudentLoginIdentifier,
} from '@examnexus/shared';
import { FileUp, Pencil, Plus, Trash2 } from 'lucide-react';
import type { CountryCode } from 'libphonenumber-js';
import { apiDelete, apiDownloadFile, apiGet, apiPatch, apiPost, apiUrl, saveBlobAsFile } from '../../lib/api-client';
import { COUNTRY_OPTIONS, countryDialCode, detectCountry, normaliseMobile, splitPhoneNumber } from '../../lib/phone';
import { hasPermission } from '../../components/auth/PermissionGate';
import { useAuth } from '../auth/AuthProvider';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, Pagination, statusTone } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';

interface PermissionRow {
  id: string;
  key: string;
  description: string | null;
  category: string | null;
}

const IDENTIFIER_OPTIONS: Array<{ value: StudentLoginIdentifier; label: string }> = [
  { value: 'EMAIL', label: 'Email address' },
  { value: 'STUDENT_ID', label: 'Student ID' },
  { value: 'ROLL_NUMBER', label: 'Roll Number' },
  { value: 'REGISTRATION_NUMBER', label: 'Registration Number' },
  { value: 'USERNAME', label: 'Username' },
  { value: 'CANDIDATE_CODE', label: 'Candidate Code' },
  { value: 'CUSTOM_IDENTIFIER', label: 'Organisation-defined identifier' },
];

const IMPORT_TARGET_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'candidateCode', label: 'Candidate Code *' },
  { key: 'email', label: 'Email *' },
  { key: 'firstName', label: 'First Name' },
  { key: 'lastName', label: 'Last Name' },
  { key: 'fullName', label: 'Full Name (fallback)' },
  { key: 'studentId', label: 'Student ID' },
  { key: 'rollNumber', label: 'Roll Number' },
  { key: 'registrationNumber', label: 'Registration Number' },
  { key: 'username', label: 'Username' },
  { key: 'customIdentifier', label: 'Other Unique Identifier' },
  { key: 'phone', label: 'Phone' },
  { key: 'department', label: 'Department' },
  { key: 'branch', label: 'Branch' },
  { key: 'password', label: 'Password (optional)' },
];

function CandidateStatusCell({ value, onSave }: { value: string; onSave: (status: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="flex items-center gap-1">
      <input
        className="input max-w-[110px] py-1 text-xs"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button variant="secondary" disabled={draft === value} onClick={() => onSave(draft)}>Save</Button>
    </div>
  );
}

function fileToBase64(file: File): Promise<{ fileName: string; mimeType: string; contentBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result);
      resolve({ fileName: file.name, mimeType: file.type || 'application/octet-stream', contentBase64: value.slice(value.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function TenantDashboardPage() {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const query = useQuery({
    queryKey: ['tenant', 'dashboard'],
    queryFn: ({ signal }) => apiGet<OrganisationDashboard>('/organisations/me/dashboard', { signal }),
  });
  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  if (query.isLoading || !query.data) return <LoadingRows count={8} />;
  const { organisation, counts, roleDistribution, recentExaminations } = query.data;
  const metrics: Array<{ label: string; value: number; to: string; perm: string | string[] }> = [
    { label: 'Active users', value: counts.activeUsers, to: '/org/users', perm: PERMISSIONS.ORG_USERS_READ },
    { label: 'Candidates', value: counts.candidates, to: '/org/candidates', perm: PERMISSIONS.ORG_CANDIDATES_READ },
    { label: 'Examinations', value: counts.examinations, to: '/org/examinations', perm: PERMISSIONS.ORG_EXAMINATIONS_MANAGE },
    { label: 'Live examinations', value: counts.liveExaminations, to: '/org/live-monitoring', perm: PERMISSIONS.ORG_LIVE_MONITORING },
    { label: 'Question banks', value: counts.questionBanks ?? 0, to: '/org/question-bank', perm: PERMISSIONS.ORG_QUESTION_BANK_READ },
    { label: 'Active questions', value: counts.questions ?? 0, to: '/org/question-bank', perm: PERMISSIONS.ORG_QUESTION_BANK_READ },
    { label: 'Attempts', value: counts.attempts, to: '/org/live-monitoring', perm: PERMISSIONS.ORG_LIVE_MONITORING },
    { label: 'Published results', value: counts.publishedResults ?? 0, to: '/org/results', perm: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE] },
    { label: 'Pending evaluation', value: counts.pendingEvaluations ?? 0, to: '/org/evaluation/advanced', perm: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE] },
    { label: 'Active result links', value: counts.activeResultLinks ?? 0, to: '/org/results', perm: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE] },
    { label: 'Connected integrations', value: counts.connectedIntegrations, to: '/org/integrations', perm: PERMISSIONS.ORG_INTEGRATIONS_READ },
  ].filter((item) => hasPermission(permissions, item.perm));

  const moduleLinks: Array<{ label: string; to: string; perm: string | string[]; desc: string }> = [
    { label: 'Results & Excel Export', to: '/org/results', perm: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE], desc: 'View all results, export .xlsx & manage 27-day links' },
    { label: 'Examinations', to: '/org/examinations', perm: PERMISSIONS.ORG_EXAMINATIONS_MANAGE, desc: 'Create, attach questions, publish & schedule tests' },
    { label: 'Question Bank', to: '/org/question-bank', perm: PERMISSIONS.ORG_QUESTION_BANK_READ, desc: 'Manage & import Word/Excel question banks' },
    { label: 'Candidates', to: '/org/candidates', perm: PERMISSIONS.ORG_CANDIDATES_READ, desc: 'Register, bulk import & issue portal credentials' },
    { label: 'Student Notifications', to: '/org/notifications', perm: PERMISSIONS.ORG_DASHBOARD_READ, desc: 'Review enrolment requests and student access issues' },
    { label: 'Live Monitoring', to: '/org/live-monitoring', perm: PERMISSIONS.ORG_LIVE_MONITORING, desc: 'Track live attempts & server clocks' },
    { label: 'Evaluation Queue', to: '/org/evaluation/advanced', perm: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE], desc: 'Review subjective answers & scores' },
    { label: 'Result Approval', to: '/org/results/approval', perm: PERMISSIONS.ORG_EVALUATION_MANAGE, desc: 'Approve, rank & publish results' },
    { label: 'Result Settings', to: '/org/results/settings', perm: [PERMISSIONS.ORG_EVALUATION_MANAGE, PERMISSIONS.ORG_PROFILE_MANAGE, PERMISSIONS.ORG_RESULTS_DISPLAY_MANAGE], desc: 'Configure student result visibility & grades' },
    { label: 'Reports & Export', to: '/org/reports', perm: PERMISSIONS.ORG_REPORTS_READ, desc: 'Analytics & CSV exports' },
    { label: 'Certificates', to: '/org/certificates', perm: PERMISSIONS.ORG_CERTIFICATES_MANAGE, desc: 'Issue & verify certificates' },
    { label: 'Org Profile & Login', to: '/org/profile', perm: PERMISSIONS.ORG_PROFILE_MANAGE, desc: 'Branding & student login configuration' },
    { label: 'Add Users', to: '/org/users', perm: PERMISSIONS.ORG_USERS_READ, desc: 'Invite team members & manage roles' },
    { label: 'Integrations & API', to: '/org/integrations', perm: PERMISSIONS.ORG_INTEGRATIONS_READ, desc: 'Webhooks, connectors & CSV sync' },
  ].filter((item) => hasPermission(permissions, item.perm));

  return (
    <div className="space-y-5">
      <PageHeader
        title={organisation.name}
        subtitle={`${organisation.slug} · ${organisation.status}`}
        action={organisation.logoKey ? (
          <img
            className="h-12 w-12 rounded-xl border border-line object-cover"
            src={`${apiUrl(`/organisations/${encodeURIComponent(organisation.id)}/logo`)}?v=${encodeURIComponent(organisation.logoKey)}`}
            alt={`${organisation.name} profile`}
          />
        ) : undefined}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {metrics.map((item) => (
          <Link key={item.label} to={item.to} className="block no-underline">
            <Card className="overview-glow-card h-full transition duration-2 ease-expo hover:-translate-y-0.5 hover:border-brand/40">
              <p className="text-xs uppercase tracking-wide text-muted">{item.label}</p>
              <p className="mt-2 text-2xl font-semibold text-ink">{item.value}</p>
            </Card>
          </Link>
        ))}
      </div>

      {moduleLinks.length > 0 && (
        <Card className="overview-glow-card" title="Organisation modules" subtitle="Quick navigation across active workspace modules.">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {moduleLinks.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="rounded-xl border border-line bg-surface-2/40 p-3 no-underline transition hover:border-brand hover:bg-brand/5"
              >
                <p className="text-sm font-semibold text-ink">{item.label}</p>
                <p className="mt-1 text-xs text-muted">{item.desc}</p>
              </Link>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overview-glow-card" title="Role distribution">
          {roleDistribution.length === 0 ? <EmptyState message="No role assignments yet." /> : (
            <div className="space-y-2">
              {roleDistribution.map((row) => (
                <div key={row.role} className="flex justify-between text-sm"><span>{row.role}</span><strong>{row.count}</strong></div>
              ))}
            </div>
          )}
        </Card>
        <Card className="overview-glow-card" title="Recent examinations">
          {recentExaminations.length === 0 ? <EmptyState message="No examinations recorded." /> : (
            <div className="space-y-2">
              {recentExaminations.map((exam) => (
                <div key={exam.id} className="flex items-center justify-between text-sm">
                  <span>{exam.title}</span>
                  <Badge tone={statusTone(exam.status)}>{exam.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export function TenantProfilePage() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['tenant', 'profile'],
    queryFn: ({ signal }) => apiGet<OrganisationView>('/organisations/me/profile', { signal }),
  });
  const loginConfigQuery = useQuery({
    queryKey: ['tenant', 'student-login-config'],
    queryFn: ({ signal }) => apiGet<StudentLoginConfig>('/organisations/me/student-login-config', { signal }),
  });

  const [form, setForm] = useState({ name: '', contactPhone: '', website: '', primaryColour: '' });
  const [contactCountry, setContactCountry] = useState<CountryCode>(() => detectCountry());
  const [loginConfig, setLoginConfig] = useState<StudentLoginConfig>(DEFAULT_STUDENT_LOGIN_CONFIG);
  const [documentType, setDocumentType] = useState('ADDITIONAL');
  const [file, setFile] = useState<File | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!query.data) return;
    const split = splitPhoneNumber(query.data.contactPhone);
    setContactCountry(split.country);
    setForm({
      name: query.data.name ?? '',
      contactPhone: split.nationalNumber,
      website: query.data.website ?? '',
      primaryColour: query.data.primaryColour ?? '',
    });
  }, [query.data]);

  useEffect(() => {
    if (loginConfigQuery.data) setLoginConfig(loginConfigQuery.data);
  }, [loginConfigQuery.data]);

  const save = useMutation({
    mutationFn: () => {
      let normalisedPhone: string | undefined;
      if (form.contactPhone.trim()) {
        const parsed = normaliseMobile(contactCountry, form.contactPhone);
        if (!parsed) {
          throw new Error('Enter a valid contact mobile number for the selected country code.');
        }
        normalisedPhone = parsed;
      }
      return apiPatch('/organisations/me', {
        name: form.name || undefined,
        contactPhone: normalisedPhone,
        contactCountryCode: normalisedPhone ? countryDialCode(contactCountry) : undefined,
        website: form.website || undefined,
        primaryColour: form.primaryColour || undefined,
      });
    },
    onSuccess: async () => { setError(null); setMessage('Organisation profile updated.'); await queryClient.invalidateQueries({ queryKey: ['tenant'] }); },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Update failed'),
  });

  const saveLoginConfig = useMutation({
    mutationFn: () => apiPatch<StudentLoginConfig>('/organisations/me/student-login-config', loginConfig),
    onSuccess: async (updated) => {
      setLoginConfig(updated);
      setError(null);
      setMessage('Student login configuration saved.');
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'student-login-config'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Could not update student login configuration'),
  });

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a document first');
      const payload = await fileToBase64(file);
      return apiPost('/organisations/me/documents', { documentType, ...payload });
    },
    onSuccess: async () => { setError(null); setMessage('Verification document stored.'); setFile(null); await queryClient.invalidateQueries({ queryKey: ['tenant'] }); },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Upload failed'),
  });

  const uploadLogo = useMutation({
    mutationFn: async () => {
      if (!logoFile) throw new Error('Choose a profile image first');
      if (logoFile.size > 2 * 1024 * 1024) throw new Error('Profile images must be 2 MB or smaller');
      const { mimeType, contentBase64 } = await fileToBase64(logoFile);
      return apiPost<OrganisationView>('/organisations/me/logo', { mimeType, contentBase64 });
    },
    onSuccess: async () => {
      setLogoFile(null);
      setError(null);
      setMessage('Organisation profile image updated.');
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'profile'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Profile image upload failed'),
  });

  const removeLogo = useMutation({
    mutationFn: () => apiDelete<OrganisationView>('/organisations/me/logo'),
    onSuccess: async () => {
      setError(null);
      setMessage('Organisation profile image removed.');
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'profile'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Could not remove profile image'),
  });

  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  if (query.isLoading || !query.data) return <LoadingRows count={4} />;
  const organisation = query.data;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Organisation profile & settings"
        subtitle="Branding, contact details, and student authentication configuration."
        action={<Link to="/org/results/settings" className="text-sm text-brand no-underline">Result display settings ↗</Link>}
      />
      {message && <p className="rounded-lg border border-success/30 bg-success/10 p-3 text-xs text-success">{message}</p>}
      {error && <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">{error}</p>}
      <Card title="Details" subtitle={`Organisation slug for student sign-in: ${organisation.slug}`}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {organisation.logoKey ? (
            <img
              className="h-16 w-16 rounded-xl border border-line object-cover"
              src={`${apiUrl(`/organisations/${encodeURIComponent(organisation.id)}/logo`)}?v=${encodeURIComponent(organisation.logoKey)}`}
              alt={`${organisation.name} profile`}
            />
          ) : <div className="grid h-16 w-16 place-items-center rounded-xl border border-line text-xs text-muted">No image</div>}
          <div className="space-y-2">
            <input
              aria-label="Organisation profile image"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => setLogoFile(event.target.files?.[0] ?? null)}
            />
            <div className="flex gap-2">
              <Button variant="secondary" disabled={!logoFile || uploadLogo.isPending} onClick={() => uploadLogo.mutate()}>
                {uploadLogo.isPending ? 'Uploading…' : organisation.logoKey ? 'Replace image' : 'Upload image'}
              </Button>
              {organisation.logoKey && (
                <Button variant="ghost" disabled={removeLogo.isPending} onClick={() => removeLogo.mutate()}>
                  Remove image
                </Button>
              )}
            </div>
            <p className="text-xs text-muted">JPEG, PNG, or WebP; maximum 2 MB.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" placeholder="Organisation name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          <input className="input" value={organisation.officialEmail} disabled />
          <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <select
              aria-label="Country code"
              className="input"
              value={contactCountry}
              onChange={(event) => setContactCountry(event.target.value as CountryCode)}
            >
              {COUNTRY_OPTIONS.map((option) => (
                <option key={option.code} value={option.code}>{option.label}</option>
              ))}
            </select>
            <input className="input" type="tel" placeholder="Contact phone" value={form.contactPhone} onChange={(event) => setForm({ ...form, contactPhone: event.target.value })} />
          </div>
          <input className="input" placeholder="Website" value={form.website} onChange={(event) => setForm({ ...form, website: event.target.value })} />
          <input className="input" placeholder="Primary colour (#RRGGBB)" value={form.primaryColour} onChange={(event) => setForm({ ...form, primaryColour: event.target.value })} />
        </div>
        <Button className="mt-3" disabled={save.isPending} onClick={() => save.mutate()}>Save profile</Button>
      </Card>

      <Card title="Student login configuration" subtitle="Choose which identifiers students can use to log in and how passwords are provisioned.">
        <div className="space-y-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-muted">Primary student identifier
              <select
                className="input w-full"
                value={loginConfig.primaryIdentifier}
                onChange={(event) => {
                  const next = event.target.value as StudentLoginIdentifier;
                  setLoginConfig((current) => ({
                    ...current,
                    primaryIdentifier: next,
                    allowedIdentifiers: current.allowedIdentifiers.includes(next)
                      ? current.allowedIdentifiers
                      : [next, ...current.allowedIdentifiers],
                  }));
                }}
              >
                {IDENTIFIER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
            <p className="self-end text-xs text-muted">
              Examination passwords are configured per exam before publishing. Temporary passwords are never generated.
            </p>
          </div>
          <div>
            <p className="mb-2 text-xs font-medium text-muted">Allowed login identifiers</p>
            <div className="flex flex-wrap gap-3">
              {IDENTIFIER_OPTIONS.map((opt) => (
                <label key={opt.value} className="flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={loginConfig.allowedIdentifiers.includes(opt.value)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setLoginConfig((current) => {
                        const next = checked
                          ? [...new Set([...current.allowedIdentifiers, opt.value])]
                          : current.allowedIdentifiers.filter((item) => item !== opt.value);
                        return {
                          ...current,
                          allowedIdentifiers: next.length ? next : [current.primaryIdentifier],
                        };
                      });
                    }}
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={loginConfig.requirePasswordChangeOnFirstLogin}
              onChange={(event) => setLoginConfig({ ...loginConfig, requirePasswordChangeOnFirstLogin: event.target.checked })}
            />
            Require students to change configured passwords on first login
          </label>
          <Button disabled={saveLoginConfig.isPending} onClick={() => saveLoginConfig.mutate()}>
            {saveLoginConfig.isPending ? 'Saving…' : 'Save student login settings'}
          </Button>
        </div>
      </Card>

      <Card title="Verification documents">
        <div className="flex flex-wrap items-center gap-2">
          <select className="input max-w-[240px]" value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
            {['ADDITIONAL', 'REGISTRATION', 'ID_PROOF', 'ADDRESS_PROOF'].map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
          <input type="file" onChange={(event: ChangeEvent<HTMLInputElement>) => setFile(event.target.files?.[0] ?? null)} className="text-xs" />
          <Button disabled={upload.isPending || !file} onClick={() => upload.mutate()}><FileUp size={15} /> Upload</Button>
        </div>
      </Card>
    </div>
  );
}

export function TenantUsersPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [departmentForm, setDepartmentForm] = useState({ name: '', code: '' });
  const [editingDepartmentId, setEditingDepartmentId] = useState<string | null>(null);
  const [editDepartmentDraft, setEditDepartmentDraft] = useState({ name: '', code: '' });
  const [departmentError, setDepartmentError] = useState<string | null>(null);
  const [departmentNotice, setDepartmentNotice] = useState<string | null>(null);
  const [setupMode, setSetupMode] = useState<'PASSWORD' | 'INVITE'>('PASSWORD');
  const [invitePhoneCountry, setInvitePhoneCountry] = useState<CountryCode>(() => detectCountry());
  const [invite, setInvite] = useState({
    email: '',
    username: '',
    firstName: '',
    lastName: '',
    phone: '',
    departmentCode: '',
    designation: '',
    roleNames: [] as string[],
    password: '',
    mustChangePassword: true,
    status: 'ACTIVE' as 'ACTIVE' | 'INACTIVE',
  });
  const [memberDrafts, setMemberDrafts] = useState<Record<string, {
    firstName: string;
    lastName: string;
    phone: string;
    departmentCode: string;
    designation: string;
  }>>({});
  const [inviteResult, setInviteResult] = useState<{
    userId: string;
    inviteToken?: string;
    notificationStatus: 'SENT' | 'QUEUED' | 'FAILED';
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const users = useQuery({
    queryKey: ['tenant', 'users', page, search],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search) params.set('search', search);
      return apiGet<{ items: MemberView[]; total: number }>(`/organisations/me/users?${params.toString()}`, { signal });
    },
  });
  const roles = useQuery({
    queryKey: ['tenant', 'roles'],
    queryFn: ({ signal }) => apiGet<RoleView[]>('/organisations/me/roles', { signal }),
  });
  const departments = useQuery({
    queryKey: ['tenant', 'departments'],
    queryFn: ({ signal }) =>
      apiGet<Array<{ id: string; code: string; name: string; memberCount?: number }>>('/organisations/me/departments', { signal }),
  });

  const invalidate = async () => queryClient.invalidateQueries({ queryKey: ['tenant', 'users'] });
  const invalidateDepartments = async () =>
    queryClient.invalidateQueries({ queryKey: ['tenant', 'departments'] });

  const createDepartmentMutation = useMutation({
    mutationFn: (payload: { name: string; code?: string }) =>
      apiPost<{ id: string; code: string; name: string }>('/organisations/me/departments', payload),
    onSuccess: async (created) => {
      setDepartmentError(null);
      setDepartmentNotice(`Department "${created.name}" (${created.code}) added.`);
      setDepartmentForm({ name: '', code: '' });
      await invalidateDepartments();
    },
    onError: (cause) => setDepartmentError(cause instanceof Error ? cause.message : 'Department creation failed'),
  });
  const updateDepartmentMutation = useMutation({
    mutationFn: ({ id, name, code }: { id: string; name: string; code: string }) =>
      apiPatch<{ id: string; code: string; name: string }>(`/organisations/me/departments/${id}`, { name, code }),
    onSuccess: async () => {
      setDepartmentError(null);
      setDepartmentNotice('Department updated.');
      setEditingDepartmentId(null);
      await Promise.all([invalidateDepartments(), invalidate()]);
    },
    onError: (cause) => setDepartmentError(cause instanceof Error ? cause.message : 'Department update failed'),
  });
  const deleteDepartmentMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/organisations/me/departments/${id}`),
    onSuccess: async () => {
      setDepartmentError(null);
      setDepartmentNotice('Department removed.');
      await invalidateDepartments();
    },
    onError: (cause) => setDepartmentError(cause instanceof Error ? cause.message : 'Could not delete department'),
  });
  useEffect(() => {
    if (!users.data) return;
    setMemberDrafts((current) => {
      const next = { ...current };
      for (const member of users.data.items) {
        if (!next[member.userId]) {
          next[member.userId] = {
            firstName: member.firstName ?? '',
            lastName: member.lastName ?? '',
            phone: member.phone ?? '',
            departmentCode: member.departmentCode ?? '',
            designation: member.designation ?? '',
          };
        }
      }
      return next;
    });
  }, [users.data]);
  const inviteMutation = useMutation({
    mutationFn: () => {
      const normalisedPhone = normaliseMobile(invitePhoneCountry, invite.phone);
      if (!normalisedPhone) {
        throw new Error('Enter a valid mandatory mobile number for the selected country code.');
      }
      return apiPost<{
        userId: string;
        inviteToken?: string;
        notificationStatus: 'SENT' | 'QUEUED' | 'FAILED';
      }>('/organisations/me/users', {
        email: invite.email,
        ...(invite.username.trim() ? { username: invite.username.trim() } : {}),
        firstName: invite.firstName,
        lastName: invite.lastName,
        phone: normalisedPhone,
        phoneCountryCode: countryDialCode(invitePhoneCountry),
        departmentCode: invite.departmentCode,
        designation: invite.designation,
        roleNames: invite.roleNames,
        ...(setupMode === 'PASSWORD'
          ? {
              password: invite.password,
              mustChangePassword: invite.mustChangePassword,
              status: invite.status,
            }
          : {}),
      });
    },
    onSuccess: async (result) => {
      setError(null);
      setInviteResult(result);
      setInvite({
        email: '',
        username: '',
        firstName: '',
        lastName: '',
        phone: '',
        departmentCode: '',
        designation: '',
        roleNames: [],
        password: '',
        mustChangePassword: true,
        status: 'ACTIVE',
      });
      await Promise.all([invalidate(), invalidateDepartments()]);
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'User creation failed'),
  });
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => apiPost(`/organisations/me/users/${id}/status`, { status }),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Status update failed'),
  });
  const rolesMutation = useMutation({
    mutationFn: ({ id, roleNames }: { id: string; roleNames: string[] }) => apiPost(`/organisations/me/users/${id}/roles`, { roleNames }),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Role assignment failed'),
  });
  const profileMutation = useMutation({
    mutationFn: ({ id, values }: { id: string; values: typeof memberDrafts[string] }) => {
      const payload = {
        firstName: values.firstName,
        lastName: values.lastName,
        departmentCode: values.departmentCode,
        designation: values.designation,
        ...(values.phone.trim() ? { phone: values.phone.trim() } : {}),
      };
      return apiPatch(`/organisations/me/users/${id}`, payload);
    },
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'User update failed'),
  });

  if (users.isError || roles.isError || departments.isError) {
    return <ErrorBanner error={users.error ?? roles.error ?? departments.error} onRetry={() => {
      void users.refetch();
      void roles.refetch();
      void departments.refetch();
    }} />;
  }
  const departmentList = departments.data ?? [];
  const existingDeptCodes = new Set(departmentList.map((dept) => dept.code.toUpperCase()));
  const missingStandardDepartments = ORGANISATION_DEPARTMENTS.filter(
    (dept) => !existingDeptCodes.has(dept.code),
  );
  const directPasswordValid = setupMode !== 'PASSWORD' || isStrongPassword(invite.password);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Add Users & Departments"
        subtitle="Step 1: Add your organisation departments. Step 2: Add and manage users under those departments."
      />

      <Card
        title="Step 1 — Add & manage departments"
        subtitle="Create departments for your organisation first so users can be assigned to them."
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              className="input sm:col-span-2"
              placeholder="Department name (e.g. Evaluation Department)"
              value={departmentForm.name}
              onChange={(event) => setDepartmentForm({ ...departmentForm, name: event.target.value })}
            />
            <input
              className="input"
              placeholder="Code (optional, e.g. EVALUATION)"
              value={departmentForm.code}
              onChange={(event) => setDepartmentForm({ ...departmentForm, code: event.target.value })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={createDepartmentMutation.isPending || !departmentForm.name.trim()}
              onClick={() =>
                createDepartmentMutation.mutate({
                  name: departmentForm.name.trim(),
                  ...(departmentForm.code.trim() ? { code: departmentForm.code.trim() } : {}),
                })
              }
            >
              <Plus size={15} /> Add department
            </Button>
            {missingStandardDepartments.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">Quick-add standard department:</span>
                {missingStandardDepartments.map((dept) => (
                  <Button
                    key={dept.code}
                    variant="secondary"
                    disabled={createDepartmentMutation.isPending}
                    onClick={() => createDepartmentMutation.mutate({ name: dept.name, code: dept.code })}
                  >
                    + {dept.name}
                  </Button>
                ))}
              </div>
            )}
          </div>
          {departmentNotice && <p className="text-xs text-success">{departmentNotice}</p>}
          {departmentError && <p className="text-xs text-danger">{departmentError}</p>}

          {departmentList.length === 0 ? (
            <EmptyState message="No departments configured yet. Add your first department above before adding users." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line bg-surface-2 uppercase tracking-wide text-muted">
                    <th className="p-2.5">Department name</th>
                    <th className="p-2.5">Code</th>
                    <th className="p-2.5">Members</th>
                    <th className="p-2.5">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {departmentList.map((dept) => (
                    <tr key={dept.id} className="border-b border-line/60 last:border-0">
                      <td className="p-2.5">
                        {editingDepartmentId === dept.id ? (
                          <input
                            className="input py-1 text-xs"
                            value={editDepartmentDraft.name}
                            onChange={(e) => setEditDepartmentDraft({ ...editDepartmentDraft, name: e.target.value })}
                          />
                        ) : (
                          <span className="font-medium">{dept.name}</span>
                        )}
                      </td>
                      <td className="p-2.5 font-mono">
                        {editingDepartmentId === dept.id ? (
                          <input
                            className="input py-1 text-xs"
                            value={editDepartmentDraft.code}
                            onChange={(e) => setEditDepartmentDraft({ ...editDepartmentDraft, code: e.target.value })}
                          />
                        ) : (
                          dept.code
                        )}
                      </td>
                      <td className="p-2.5">{dept.memberCount ?? 0}</td>
                      <td className="p-2.5">
                        {editingDepartmentId === dept.id ? (
                          <div className="flex gap-1.5">
                            <Button
                              variant="secondary"
                              disabled={updateDepartmentMutation.isPending}
                              onClick={() => updateDepartmentMutation.mutate({ id: dept.id, ...editDepartmentDraft })}
                            >
                              Save
                            </Button>
                            <Button variant="ghost" onClick={() => setEditingDepartmentId(null)}>Cancel</Button>
                          </div>
                        ) : (
                          <div className="flex gap-1.5">
                            <Button
                              variant="ghost"
                              onClick={() => {
                                setEditingDepartmentId(dept.id);
                                setEditDepartmentDraft({ name: dept.name, code: dept.code });
                              }}
                            >
                              <Pencil size={13} /> Edit
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={deleteDepartmentMutation.isPending || (dept.memberCount ?? 0) > 0}
                              title={(dept.memberCount ?? 0) > 0 ? 'Reassign users before deleting' : 'Delete department'}
                              onClick={() => deleteDepartmentMutation.mutate(dept.id)}
                            >
                              <Trash2 size={13} /> Delete
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      <Card
        title="Step 2 — Add user under an organisation department"
        subtitle="Assign a department added in Step 1, designation, role/permissions, and credentials or invitation link."
      >
        {departmentList.length === 0 && (
          <p className="mb-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
            Add at least one department in Step 1 before creating or inviting department users.
          </p>
        )}
        <div className="mb-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant={setupMode === 'PASSWORD' ? 'primary' : 'secondary'}
            onClick={() => setSetupMode('PASSWORD')}
          >
            Create active user with password
          </Button>
          <Button
            type="button"
            variant={setupMode === 'INVITE' ? 'primary' : 'secondary'}
            onClick={() => setSetupMode('INVITE')}
          >
            Send account invitation link
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" placeholder="Email *" value={invite.email} onChange={(event) => setInvite({ ...invite, email: event.target.value })} />
          <input className="input" placeholder="Username (optional)" value={invite.username} onChange={(event) => setInvite({ ...invite, username: event.target.value })} />
          <input className="input" placeholder="First name *" value={invite.firstName} onChange={(event) => setInvite({ ...invite, firstName: event.target.value })} />
          <input className="input" placeholder="Last name *" value={invite.lastName} onChange={(event) => setInvite({ ...invite, lastName: event.target.value })} />
          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <select
              aria-label="User mobile country code"
              className="input"
              value={invitePhoneCountry}
              onChange={(event) => setInvitePhoneCountry(event.target.value as CountryCode)}
            >
              {COUNTRY_OPTIONS.map((option) => (
                <option key={option.code} value={option.code}>{option.label}</option>
              ))}
            </select>
            <input
              className="input"
              type="tel"
              required
              placeholder="Mobile number * (required for OTP & notifications)"
              value={invite.phone}
              onChange={(event) => setInvite({ ...invite, phone: event.target.value })}
            />
          </div>
          <input className="input" placeholder="Designation *" value={invite.designation} onChange={(event) => setInvite({ ...invite, designation: event.target.value })} />
          <select className="input" value={invite.departmentCode} onChange={(event) => setInvite({ ...invite, departmentCode: event.target.value })}>
            <option value="">Select organisation department *</option>
            {departmentList.map((department) => <option key={department.id} value={department.code}>{department.name}</option>)}
          </select>
          {setupMode === 'PASSWORD' && (
            <>
              <PasswordInput
                toggleLabel="initial password"
                autoComplete="new-password"
                placeholder="Initial password *"
                value={invite.password}
                onChange={(event) => setInvite({ ...invite, password: event.target.value })}
              />
              <select
                className="input"
                value={invite.status}
                onChange={(event) => setInvite({ ...invite, status: event.target.value as 'ACTIVE' | 'INACTIVE' })}
              >
                <option value="ACTIVE">Account status: ACTIVE</option>
                <option value="INACTIVE">Account status: INACTIVE</option>
              </select>
            </>
          )}
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-muted">Assigned role(s) & permissions (Ctrl/Cmd + click for multiple)</label>
            <select
              className="input min-h-24 w-full"
              multiple
              value={invite.roleNames}
              onChange={(event) => setInvite({ ...invite, roleNames: Array.from(event.target.selectedOptions).map((option) => option.value) })}
            >
              {(roles.data ?? [])
                .filter((role) => role.name !== 'CANDIDATE')
                .map((role) => (
                  <option key={role.id} value={role.name}>
                    {role.name} ({role.permissions.length} permissions)
                  </option>
                ))}
            </select>
          </div>
        </div>
        {setupMode === 'PASSWORD' && (
          <div className="mt-2 space-y-1">
            <p className="text-[11px] text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={invite.mustChangePassword}
                onChange={(event) => setInvite({ ...invite, mustChangePassword: event.target.checked })}
              />
              Require user to change password on first login
            </label>
          </div>
        )}
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        {inviteResult && (
          <div className="mt-2 rounded-lg border border-success/30 bg-success/10 p-2 text-xs text-success">
            {setupMode === 'PASSWORD'
              ? <>User created (<code className="font-mono">{inviteResult.userId}</code>). They can now sign in via User Login under your selected organisation and department.</>
              : <>Invitation {inviteResult.notificationStatus.toLowerCase()} for user <code className="font-mono">{inviteResult.userId}</code>.
                {inviteResult.inviteToken && (
                  <span> Accept link: <Link className="underline" to={`/invitations/accept?token=${encodeURIComponent(inviteResult.inviteToken)}`}>/invitations/accept?token={inviteResult.inviteToken}</Link></span>
                )}</>}
          </div>
        )}
        <Button
          className="mt-3"
          disabled={
            inviteMutation.isPending ||
            departmentList.length === 0 ||
            !invite.email ||
            !invite.firstName.trim() ||
            !invite.lastName.trim() ||
            !invite.phone.trim() ||
            !invite.designation.trim() ||
            !invite.departmentCode ||
            invite.roleNames.length === 0 ||
            !directPasswordValid
          }
          onClick={() => inviteMutation.mutate()}
        >
          <Plus size={15} /> {setupMode === 'PASSWORD' ? 'Add user' : 'Send invitation'}
        </Button>
      </Card>
      <Card>
        <input className="input mb-4 max-w-xs" placeholder="Search members" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
        {users.isLoading || !users.data ? <LoadingRows /> : users.data.items.length === 0 ? <EmptyState message="No members found." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b border-line text-xs uppercase tracking-wide text-muted"><th className="py-2">User</th><th className="py-2">Department & designation</th><th className="py-2">Roles</th><th className="py-2">Status</th><th className="py-2">Joined</th></tr></thead>
              <tbody>
                {users.data.items.map((member) => (
                  <tr key={member.id} className="border-b border-line/60 last:border-0">
                    <td className="py-3"><p className="font-medium">{member.email ?? member.userId}</p><p className="text-xs text-muted">{member.firstName} {member.lastName}</p>{member.phone && <p className="font-mono text-[11px] text-muted">{member.phone}</p>}</td>
                    <td className="py-3">
                      {(() => {
                        const draft = memberDrafts[member.userId] ?? {
                          firstName: member.firstName ?? '',
                          lastName: member.lastName ?? '',
                          phone: member.phone ?? '',
                          departmentCode: member.departmentCode ?? '',
                          designation: member.designation ?? '',
                        };
                        const updateDraft = (changes: Partial<typeof draft>) =>
                          setMemberDrafts((current) => ({
                            ...current,
                            [member.userId]: { ...draft, ...changes },
                          }));
                        return (
                          <div className="space-y-1">
                            <select className="input max-w-[220px] py-1 text-xs" value={draft.departmentCode} onChange={(event) => updateDraft({ departmentCode: event.target.value })}>
                              <option value="">Select department</option>
                              {(departments.data ?? []).map((department) => <option key={department.id} value={department.code}>{department.name}</option>)}
                            </select>
                            <input className="input max-w-[220px] py-1 text-xs" aria-label={`Designation for ${member.email}`} value={draft.designation} onChange={(event) => updateDraft({ designation: event.target.value })} />
                            <input className="input max-w-[220px] py-1 text-xs" type="tel" placeholder="Mobile (+91...)" aria-label={`Mobile for ${member.email}`} value={draft.phone} onChange={(event) => updateDraft({ phone: event.target.value })} />
                            <div className="flex gap-1">
                              <input className="input max-w-[105px] py-1 text-xs" aria-label={`First name for ${member.email}`} value={draft.firstName} onChange={(event) => updateDraft({ firstName: event.target.value })} />
                              <input className="input max-w-[105px] py-1 text-xs" aria-label={`Last name for ${member.email}`} value={draft.lastName} onChange={(event) => updateDraft({ lastName: event.target.value })} />
                            </div>
                            <Button
                              variant="secondary"
                              disabled={profileMutation.isPending || !draft.departmentCode || !draft.designation.trim()}
                              onClick={() => profileMutation.mutate({ id: member.userId, values: draft })}
                            >
                              Save profile
                            </Button>
                          </div>
                        );
                      })()}
                    </td>
                    <td className="py-3">
                      <select
                        className="input max-w-[220px] py-1 text-xs"
                        multiple
                        value={member.roles}
                        onChange={(event) => rolesMutation.mutate({ id: member.userId, roleNames: Array.from(event.target.selectedOptions).map((option) => option.value) })}
                      >
                        {(roles.data ?? []).map((role) => <option key={role.id} value={role.name}>{role.name}</option>)}
                      </select>
                    </td>
                    <td className="py-3">
                      <select className="input max-w-[140px] py-1 text-xs" value={member.status} onChange={(event) => statusMutation.mutate({ id: member.userId, status: event.target.value })}>
                        {['ACTIVE', 'INACTIVE', 'SUSPENDED'].map((value) => <option key={value} value={value}>{value}</option>)}
                      </select>
                    </td>
                    <td className="py-3 text-xs text-muted">{member.joinedAt ? new Date(member.joinedAt).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-4"><Pagination page={page} pageSize={20} total={users.data.total} onChange={setPage} /></div>
          </div>
        )}
      </Card>
    </div>
  );
}

export function TenantRolesPage() {
  const queryClient = useQueryClient();
  const [newRole, setNewRole] = useState({ name: '', description: '', permissions: [] as string[] });
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState({ name: '', description: '', permissions: [] as string[] });
  const [error, setError] = useState<string | null>(null);
  const roles = useQuery({ queryKey: ['tenant', 'roles'], queryFn: ({ signal }) => apiGet<RoleView[]>('/organisations/me/roles', { signal }) });
  const permissions = useQuery({ queryKey: ['tenant', 'permissions'], queryFn: ({ signal }) => apiGet<PermissionRow[]>('/organisations/me/permissions', { signal }) });
  const invalidate = async () => queryClient.invalidateQueries({ queryKey: ['tenant', 'roles'] });
  const create = useMutation({
    mutationFn: () => apiPost('/organisations/me/roles', newRole),
    onSuccess: async () => { setError(null); setNewRole({ name: '', description: '', permissions: [] }); await invalidate(); },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Role creation failed'),
  });
  const update = useMutation({
    mutationFn: () => apiPatch(`/organisations/me/roles/${editingRoleId}`, editRole),
    onSuccess: async () => { setError(null); setEditingRoleId(null); await invalidate(); },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Role update failed'),
  });
  const remove = useMutation({ mutationFn: (id: string) => apiDelete(`/organisations/me/roles/${id}`), onSuccess: invalidate });

  if (roles.isError || permissions.isError) return <ErrorBanner error={roles.error ?? permissions.error} onRetry={() => { void roles.refetch(); void permissions.refetch(); }} />;
  const tenantPermissions = (permissions.data ?? []).filter((p) => p.key.startsWith('org.'));

  return (
    <div className="space-y-5">
      <PageHeader title="Organisation roles" subtitle="Real tenant roles and the permissions assigned to them." />
      <Card title="Create role">
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" placeholder="Role name" value={newRole.name} onChange={(event) => setNewRole({ ...newRole, name: event.target.value })} />
          <input className="input" placeholder="Description" value={newRole.description} onChange={(event) => setNewRole({ ...newRole, description: event.target.value })} />
        </div>
        <div className="mt-3 max-h-52 overflow-y-auto rounded-lg border border-line p-3">
          {tenantPermissions.map((permission) => (
            <label key={permission.id} className="flex items-start gap-2 py-1 text-xs">
              <input
                type="checkbox"
                checked={newRole.permissions.includes(permission.key)}
                onChange={(event) => setNewRole({
                  ...newRole,
                  permissions: event.target.checked ? [...newRole.permissions, permission.key] : newRole.permissions.filter((key) => key !== permission.key),
                })}
              />
              <span><strong className="font-mono">{permission.key}</strong> — {permission.description}</span>
            </label>
          ))}
        </div>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        <Button className="mt-3" disabled={create.isPending || !newRole.name} onClick={() => create.mutate()}>Create role</Button>
      </Card>

      {editingRoleId && (
        <Card title="Edit custom role">
          <div className="grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Role name" value={editRole.name} onChange={(e) => setEditRole({ ...editRole, name: e.target.value })} />
            <input className="input" placeholder="Description" value={editRole.description} onChange={(e) => setEditRole({ ...editRole, description: e.target.value })} />
          </div>
          <div className="mt-3 max-h-52 overflow-y-auto rounded-lg border border-line p-3">
            {tenantPermissions.map((permission) => (
              <label key={permission.id} className="flex items-start gap-2 py-1 text-xs">
                <input
                  type="checkbox"
                  checked={editRole.permissions.includes(permission.key)}
                  onChange={(event) => setEditRole({
                    ...editRole,
                    permissions: event.target.checked ? [...editRole.permissions, permission.key] : editRole.permissions.filter((key) => key !== permission.key),
                  })}
                />
                <span><strong className="font-mono">{permission.key}</strong> — {permission.description}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <Button disabled={update.isPending || !editRole.name} onClick={() => update.mutate()}>Save role</Button>
            <Button variant="ghost" onClick={() => setEditingRoleId(null)}>Cancel</Button>
          </div>
        </Card>
      )}

      <Card>
        {roles.isLoading || !roles.data ? <LoadingRows /> : roles.data.length === 0 ? <EmptyState message="No roles seeded." /> : (
          <div className="space-y-2">
            {roles.data.map((role) => (
              <div key={role.id} className="flex items-center justify-between gap-3 rounded-lg border border-line p-3">
                <div>
                  <p className="text-sm font-medium">{role.name} <Badge tone={role.isSystem ? 'success' : 'neutral'}>{role.isSystem ? 'System' : 'Custom'}</Badge></p>
                  <p className="text-xs text-muted">{role.description ?? 'No description'} · {role.memberCount} members · {role.permissions.length} permissions</p>
                </div>
                {!role.isSystem && (
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setEditingRoleId(role.id);
                        setEditRole({ name: role.name, description: role.description ?? '', permissions: role.permissions });
                      }}
                    >
                      <Pencil size={15} />
                    </Button>
                    <Button variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(role.id)}><Trash2 size={15} /></Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

export function TenantCandidatesPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [candidate, setCandidate] = useState({
    candidateCode: '',
    studentId: '',
    rollNumber: '',
    registrationNumber: '',
    username: '',
    customIdentifier: '',
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    examinationIds: [] as string[],
    generateCredentials: false,
    password: '',
  });
  const [phoneCountry, setPhoneCountry] = useState<CountryCode>(() => detectCountry());
  const [importFile, setImportFile] = useState<{ fileName: string; contentBase64: string } | null>(null);
  const [preview, setPreview] = useState<CandidateImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [importOptions, setImportOptions] = useState({
    duplicateStrategy: 'SKIP' as 'SKIP' | 'FAIL' | 'UPDATE',
    examinationIds: [] as string[],
    generateCredentials: false,
    requirePasswordChange: true,
    sendEmail: true,
  });
  const [importResult, setImportResult] = useState<CandidateImportResult | null>(null);
  const [issuedCredential, setIssuedCredential] = useState<CandidateCredentialsResult | null>(null);
  const [credentialCandidate, setCredentialCandidate] = useState<CandidateView | null>(null);
  const [credentialPassword, setCredentialPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const requestId = searchParams.get('requestId');
    const candidateId = searchParams.get('candidateId');
    const rollNumber = searchParams.get('rollNumber');
    const name = searchParams.get('name') ?? '';
    const email = searchParams.get('email') ?? '';
    const studentId = searchParams.get('studentId') ?? '';
    const registrationNumber = searchParams.get('registrationNumber') ?? '';
    const username = searchParams.get('username') ?? '';
    const candidateCode = searchParams.get('candidateCode') ?? '';
    const customIdentifier = searchParams.get('customIdentifier') ?? '';
    const examId = searchParams.get('examinationId');
    if (!requestId && !candidateId && !rollNumber && !name) return;
    const parts = name.trim().split(/\s+/).filter(Boolean);
    const firstName = parts.shift() ?? '';
    const lastName = parts.join(' ');
    setNotice(
      requestId
        ? `Student request ${requestId} loaded.${candidateId ? ' Matching candidate was found.' : ' No matching candidate record was found; create the student record and issue portal credentials.'}`
        : null,
    );
    if (candidateId || rollNumber || candidateCode || email) {
      setSearch(candidateId ?? rollNumber ?? candidateCode ?? email);
    }
    setCandidate((current) => ({
      ...current,
      firstName: current.firstName || firstName,
      lastName: current.lastName || lastName,
      email: current.email || email,
      rollNumber: current.rollNumber || rollNumber || '',
      studentId: current.studentId || studentId,
      registrationNumber: current.registrationNumber || registrationNumber,
      username: current.username || username,
      candidateCode: current.candidateCode || candidateCode,
      customIdentifier: current.customIdentifier || customIdentifier,
      examinationIds: examId && !current.examinationIds.includes(examId) ? [...current.examinationIds, examId] : current.examinationIds,
    }));
  }, [searchParams]);

  const candidates = useQuery({
    queryKey: ['tenant', 'candidates', page, search],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search) params.set('search', search);
      return apiGet<{ items: CandidateView[]; total: number }>(`/organisations/me/candidates?${params.toString()}`, { signal });
    },
  });
  const exams = useQuery({
    queryKey: ['examinations', 'published-for-candidates'],
    queryFn: ({ signal }) => apiGet<{ items: ExamView[]; total: number }>('/examinations?pageSize=100', { signal }),
  });

  const publishedExams = (exams.data?.items ?? []).filter((e) => Boolean(e.publishedAt));

  const create = useMutation({
    mutationFn: () => {
      let normalisedPhone: string | undefined;
      if (candidate.phone.trim()) {
        const parsed = normaliseMobile(phoneCountry, candidate.phone);
        if (!parsed) {
          throw new Error('Enter a valid phone number for the selected country code.');
        }
        normalisedPhone = parsed;
      }
      return apiPost<CandidateView>('/organisations/me/candidates', {
        candidateCode: candidate.candidateCode,
        studentId: candidate.studentId || undefined,
        rollNumber: candidate.rollNumber || undefined,
        registrationNumber: candidate.registrationNumber || undefined,
        username: candidate.username || undefined,
        customIdentifier: candidate.customIdentifier || undefined,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email,
        phone: normalisedPhone,
        examinationIds: candidate.examinationIds.length ? candidate.examinationIds : undefined,
        generateCredentials: candidate.generateCredentials,
        ...(candidate.generateCredentials ? { password: candidate.password } : {}),
      });
    },
    onSuccess: async () => {
      setError(null);
      setNotice('Candidate registered.');
      setCandidate({
        candidateCode: '',
        studentId: '',
        rollNumber: '',
        registrationNumber: '',
        username: '',
        customIdentifier: '',
        firstName: '',
        lastName: '',
        email: '',
        phone: '',
        examinationIds: [],
        generateCredentials: false,
        password: '',
      });
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'candidates'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Candidate creation failed'),
  });

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => apiPost(`/organisations/me/candidates/${id}/status`, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tenant', 'candidates'] }),
  });

  const issueCredentials = useMutation({
    mutationFn: ({ item, password }: { item: CandidateView; password: string }) =>
      apiPost<CandidateCredentialsResult>(
        item.portalEnabled
          ? `/examinations/candidates/${item.id}/credentials/reset`
          : `/examinations/candidates/${item.id}/credentials`,
        {
          email: item.portalEmail ?? item.email,
          username: item.username ?? undefined,
          password,
          mustChangePassword: true,
          sendEmail: true,
        },
      ),
    onSuccess: async (result) => {
      setError(null);
      setIssuedCredential(result);
      setCredentialPassword('');
      setCredentialCandidate(null);
      setNotice(`Password updated for ${result.email}. It was not included in the notification.`);
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'candidates'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Credential generation failed'),
  });

  const previewMutation = useMutation({
    mutationFn: async (file: File) => {
      const payload = await fileToBase64(file);
      setImportFile(payload);
      setImportResult(null);
      return apiPost<CandidateImportPreview>('/organisations/me/candidates/import/preview', {
        fileName: payload.fileName,
        contentBase64: payload.contentBase64,
      });
    },
    onSuccess: (data) => {
      setError(null);
      setPreview(data);
      setMapping(data.suggestedMapping);
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Could not preview spreadsheet'),
  });

  const importMutation = useMutation({
    mutationFn: () =>
      apiPost<CandidateImportResult>('/organisations/me/candidates/import', {
        fileName: importFile!.fileName,
        contentBase64: importFile!.contentBase64,
        mapping,
        duplicateStrategy: importOptions.duplicateStrategy,
        examinationIds: importOptions.examinationIds,
        generateCredentials: importOptions.generateCredentials,
        requirePasswordChange: importOptions.requirePasswordChange,
        sendEmail: importOptions.sendEmail,
      }),
    onSuccess: async (result) => {
      setError(null);
      setImportResult(result);
      setNotice(`Bulk import finished: ${result.importedCount} imported, ${result.updatedCount} updated, ${result.skippedCount} skipped, ${result.failedCount} failed.`);
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'candidates'] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Bulk import failed'),
  });

  if (candidates.isError) return <ErrorBanner error={candidates.error} onRetry={() => void candidates.refetch()} />;

  const downloadExcelTemplate = async () => {
    try {
      const file = await apiDownloadFile('/organisations/me/candidates/import/template', {
        defaultFileName: 'examnexus-bulk-student-import-template.xlsx',
      });
      saveBlobAsFile(file.blob, file.fileName);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to download Excel template');
    }
  };

  const downloadTemplate = () => {
    downloadTextFile(
      'examnexus-candidates-template.csv',
      'candidateCode,studentId,rollNumber,registrationNumber,username,firstName,lastName,email,phone\nCAND-001,STU-1001,ROLL-01,REG-2026-01,alex.doe,Alex,Doe,alex.doe@example.com,+15551234567\n',
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Candidates" subtitle="Register candidates, bulk import Excel/CSV sheets, assign exams, and issue portal credentials." />
      {notice && <p className="rounded-lg border border-success/30 bg-success/10 p-3 text-xs text-success">{notice}</p>}
      {error && <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">{error}</p>}

      {issuedCredential && (
        <Card title="Portal account updated">
          <div className="space-y-1 text-xs">
            <p>Email: <code className="font-mono">{issuedCredential.email}</code></p>
            <p className="text-muted">Notification status: {issuedCredential.emailNotificationStatus ?? 'QUEUED'} · First-login password change: {issuedCredential.mustChangePassword ? 'Required' : 'Optional'}</p>
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Register candidate">
          <div className="grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Candidate code *" value={candidate.candidateCode} onChange={(event) => setCandidate({ ...candidate, candidateCode: event.target.value })} />
            <input className="input" type="email" placeholder="Email *" value={candidate.email} onChange={(event) => setCandidate({ ...candidate, email: event.target.value })} />
            <input className="input" placeholder="First name *" value={candidate.firstName} onChange={(event) => setCandidate({ ...candidate, firstName: event.target.value })} />
            <input className="input" placeholder="Last name *" value={candidate.lastName} onChange={(event) => setCandidate({ ...candidate, lastName: event.target.value })} />
            <input className="input" placeholder="Student ID (optional)" value={candidate.studentId} onChange={(event) => setCandidate({ ...candidate, studentId: event.target.value })} />
            <input className="input" placeholder="Roll Number (optional)" value={candidate.rollNumber} onChange={(event) => setCandidate({ ...candidate, rollNumber: event.target.value })} />
            <input className="input" placeholder="Registration Number (optional)" value={candidate.registrationNumber} onChange={(event) => setCandidate({ ...candidate, registrationNumber: event.target.value })} />
            <input className="input" placeholder="Username (optional)" value={candidate.username} onChange={(event) => setCandidate({ ...candidate, username: event.target.value })} />
            <input className="input" placeholder="Other unique ID (optional)" value={candidate.customIdentifier} onChange={(event) => setCandidate({ ...candidate, customIdentifier: event.target.value })} />
            <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <select
                aria-label="Candidate phone country code"
                className="input"
                value={phoneCountry}
                onChange={(event) => setPhoneCountry(event.target.value as CountryCode)}
              >
                {COUNTRY_OPTIONS.map((option) => (
                  <option key={option.code} value={option.code}>{option.label}</option>
                ))}
              </select>
              <input className="input" type="tel" placeholder="Phone (optional)" value={candidate.phone} onChange={(event) => setCandidate({ ...candidate, phone: event.target.value })} />
            </div>
            {publishedExams.length > 0 && (
              <select
                className="input"
                multiple
                value={candidate.examinationIds}
                onChange={(e) => setCandidate({ ...candidate, examinationIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
              >
                {publishedExams.map((exam) => (
                  <option key={exam.id} value={exam.id}>{exam.title}</option>
                ))}
              </select>
            )}
          </div>
          <label className="mt-3 flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={candidate.generateCredentials}
              onChange={(e) => setCandidate({ ...candidate, generateCredentials: e.target.checked })}
            />
            Create a portal account with a unique password
          </label>
          {candidate.generateCredentials && (
            <div className="mt-3 space-y-1">
              <PasswordInput
                className="input w-full"
                toggleLabel="candidate password"
                placeholder="Unique candidate password"
                value={candidate.password}
                onChange={(event) => setCandidate({ ...candidate, password: event.target.value })}
              />
              <p className="text-[11px] text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
              <p className="text-[11px] text-muted">
                This individual password is used for candidate portal and examination login. Where an exam
                uses a prefix or pattern default, this password takes priority.
              </p>
            </div>
          )}
          <Button className="mt-3" disabled={create.isPending || !candidate.candidateCode || !candidate.email || (candidate.generateCredentials && !isStrongPassword(candidate.password))} onClick={() => create.mutate()}>
            Register candidate
          </Button>
        </Card>

        <Card title="Bulk Excel / CSV candidate import" subtitle="Upload .xlsx, .xls or .csv, map columns, validate duplicates, and assign exams.">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex flex-1 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line bg-surface-2/50 p-3 text-xs text-muted hover:bg-surface-2">
                <FileUp size={16} className="text-brand" />
                <span>{importFile ? importFile.fileName : 'Upload .csv, .xlsx, or .xls file'}</span>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  className="hidden"
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    const f = event.target.files?.[0];
                    if (f) previewMutation.mutate(f);
                    event.target.value = '';
                  }}
                />
              </label>
              <Button variant="secondary" onClick={() => void downloadExcelTemplate()}>Download Excel template (.xlsx)</Button>
              <Button variant="ghost" onClick={downloadTemplate}>Download CSV</Button>
            </div>
            <p className="text-[11px] text-muted">
              Already have an exam attendance sheet? Upload and enroll matched students directly from{' '}
              <Link to="/org/attendance" className="font-medium text-brand underline">Exam Attendance</Link>.
            </p>

            {preview && (
              <div className="space-y-3 rounded-xl border border-line bg-surface-2/40 p-3 text-xs">
                <p className="font-semibold">Detected {preview.totalRows} row(s) · Map spreadsheet columns</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {IMPORT_TARGET_FIELDS.map((field) => (
                    <label key={field.key} className="space-y-1">
                      <span className="text-muted">{field.label}</span>
                      <select
                        className="input w-full py-1 text-xs"
                        value={mapping[field.key] ?? ''}
                        onChange={(e) => setMapping({ ...mapping, [field.key]: e.target.value })}
                      >
                        <option value="">(Not mapped)</option>
                        {preview.headers.map((header) => (
                          <option key={header} value={header}>{header}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-muted">Duplicate handling</span>
                    <select
                      className="input w-full py-1 text-xs"
                      value={importOptions.duplicateStrategy}
                      onChange={(e) => setImportOptions({ ...importOptions, duplicateStrategy: e.target.value as 'SKIP' | 'FAIL' | 'UPDATE' })}
                    >
                      <option value="SKIP">Skip existing candidates</option>
                      <option value="UPDATE">Update existing candidates</option>
                      <option value="FAIL">Report existing candidates as errors</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted">Associate with published exam(s)</span>
                    <select
                      className="input w-full py-1 text-xs"
                      multiple
                      value={importOptions.examinationIds}
                      onChange={(e) => setImportOptions({ ...importOptions, examinationIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
                    >
                      {publishedExams.map((exam) => <option key={exam.id} value={exam.id}>{exam.title}</option>)}
                    </select>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={importOptions.generateCredentials}
                      onChange={(e) => setImportOptions({ ...importOptions, generateCredentials: e.target.checked })}
                    />
                    Enable candidate portal login for imported rows
                  </label>
                  {importOptions.generateCredentials && (
                    <div className="space-y-2 pl-5">
                      <p className="text-[11px] text-muted">
                        Map a unique Password column for each candidate. Shared or generated passwords are not allowed.
                      </p>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={importOptions.requirePasswordChange}
                          onChange={(e) => setImportOptions({ ...importOptions, requirePasswordChange: e.target.checked })}
                        />
                        Force password change on first login
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={importOptions.sendEmail}
                          onChange={(e) => setImportOptions({ ...importOptions, sendEmail: e.target.checked })}
                        />
                        Send credential notification emails
                      </label>
                    </div>
                  )}
                </div>

                <Button
                  disabled={
                    importMutation.isPending ||
                    importOptions.examinationIds.length === 0 ||
                    (importOptions.generateCredentials && !mapping.password)
                  }
                  onClick={() => importMutation.mutate()}
                >
                  {importMutation.isPending ? 'Importing…' : `Import ${preview.totalRows} candidate(s)`}
                </Button>
                {importOptions.examinationIds.length === 0 && (
                  <p className="text-[11px] font-medium text-warning">
                    Select at least one published examination above before importing students.
                  </p>
                )}
              </div>
            )}

            {importResult && (
              <div className="space-y-2 rounded-xl border border-line bg-surface-2/40 p-3 text-xs">
                <p className="font-semibold">
                  Imported {importResult.importedCount} · Updated {importResult.updatedCount} · Skipped {importResult.skippedCount} · Errors {importResult.failedCount}
                </p>
                {importResult.errors.length > 0 && (
                  <div className="max-h-28 overflow-y-auto rounded border border-danger/30 bg-danger/5 p-2 text-danger">
                    {importResult.errors.map((err, idx) => (
                      <p key={idx}>Row {err.row} ({err.identifier}): {err.reason}</p>
                    ))}
                  </div>
                )}
                {importResult.credentials.length > 0 && (
                  <p className="text-muted">
                    Portal accounts updated for {importResult.credentials.length} candidate(s). Passwords are not included in exports or emails.
                  </p>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>

      <Card>
        {credentialCandidate && (
          <div className="mb-4 max-w-xl rounded-lg border border-line bg-surface-2/40 p-3">
            <p className="mb-2 text-sm font-medium">
              Set an individual password for {credentialCandidate.firstName} {credentialCandidate.lastName}
            </p>
            <PasswordInput
              className="input w-full"
              toggleLabel="candidate password"
              autoComplete="new-password"
              placeholder="Unique candidate password"
              value={credentialPassword}
              onChange={(event) => setCredentialPassword(event.target.value)}
            />
            <p className="mt-1 text-[11px] text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
            <div className="mt-2 flex gap-2">
              <Button
                disabled={issueCredentials.isPending || !isStrongPassword(credentialPassword)}
                onClick={() => issueCredentials.mutate({ item: credentialCandidate, password: credentialPassword })}
              >
                Save password
              </Button>
              <Button variant="ghost" onClick={() => setCredentialCandidate(null)}>Cancel</Button>
            </div>
          </div>
        )}
        <input className="input mb-4 max-w-xs" placeholder="Search candidates" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
        {candidates.isLoading || !candidates.data ? <LoadingRows /> : candidates.data.items.length === 0 ? <EmptyState message="No candidates found." /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                  <th className="py-2">Code / Identifiers</th>
                  <th className="py-2">Name</th>
                  <th className="py-2">Email</th>
                  <th className="py-2">Portal</th>
                  <th className="py-2">Exams</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {candidates.data.items.map((item) => (
                  <tr key={item.id} className="border-b border-line/60 last:border-0">
                    <td className="py-2 text-xs">
                      <p className="font-mono font-medium">{item.candidateCode}</p>
                      <p className="text-[11px] text-muted">
                        {[
                          item.studentId ? `SID: ${item.studentId}` : null,
                          item.rollNumber ? `Roll: ${item.rollNumber}` : null,
                          item.registrationNumber ? `Reg: ${item.registrationNumber}` : null,
                          item.username ? `@${item.username}` : null,
                        ].filter(Boolean).join(' · ') || '—'}
                      </p>
                    </td>
                    <td className="py-2">{item.firstName} {item.lastName}</td>
                    <td className="py-2 text-xs text-muted">{item.email}</td>
                    <td className="py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={item.portalEnabled ? 'success' : 'neutral'}>
                          {item.portalEnabled ? (item.mustChangePassword ? 'Change required' : 'Active') : 'Disabled'}
                        </Badge>
                        <Button variant="ghost" disabled={issueCredentials.isPending} onClick={() => {
                          setCredentialCandidate(item);
                          setCredentialPassword('');
                        }}>
                          {item.portalEnabled ? 'Set password' : 'Enable'}
                        </Button>
                      </div>
                    </td>
                    <td className="py-2 text-xs text-muted">{item.assignedExamIds?.length ?? 0} assigned</td>
                    <td className="py-2">
                      <CandidateStatusCell
                        value={item.status}
                        onSave={(status) => setStatus.mutate({ id: item.id, status })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-4"><Pagination page={page} pageSize={20} total={candidates.data.total} onChange={setPage} /></div>
          </div>
        )}
      </Card>
    </div>
  );
}
