import { useState, type ChangeEvent, type ReactNode } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle2, FileUp } from 'lucide-react';
import type { CountryCode } from 'libphonenumber-js';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { PASSWORD_REQUIREMENTS, isStrongPassword } from '@examnexus/shared';
import { publicPost } from '../../lib/api-client';
import { COUNTRY_OPTIONS, countryDialCode, detectCountry, normaliseMobile } from '../../lib/phone';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PasswordInput } from '../../components/ui/PasswordInput';

const DOCUMENT_TYPES = [
  { value: 'REGISTRATION', label: 'Legal registration certificate' },
  { value: 'GOVERNMENT_APPROVAL', label: 'Government approval' },
  { value: 'ADDITIONAL', label: 'Supporting document' },
  { value: 'ID_PROOF', label: 'ID proof' },
  { value: 'ADDRESS_PROOF', label: 'Address proof' },
] as const;

const strongPassword = z
  .string()
  .max(200)
  .refine(isStrongPassword, 'Use 12+ characters with uppercase, lowercase, number and special character');

/** Keep these in sync with the backend DTO and the reverse-proxy body limit. */
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 24 * 1024 * 1024;

const schema = z.object({
  name: z.string().min(2).max(255),
  legalName: z.string().min(2).max(255),
  officialEmail: z.string().email(),
  registrationNumber: z.string().max(120).optional(),
  contactPhone: z.string().min(6, 'Enter your mobile number').max(32),
  website: z.string().min(3).max(500),
  totalStudents: z.coerce.number().int().min(1).max(10_000_000),
  addressLine: z.string().min(1).max(255),
  city: z.string().min(1).max(120),
  country: z.string().min(2).max(120),
  adminFirstName: z.string().min(1).max(120),
  adminLastName: z.string().min(1).max(120),
  adminPassword: strongPassword,
});

/** `z.coerce.number()` accepts text input but resolves to a number on submit. */
type FormInput = z.input<typeof schema>;
type FormValues = z.output<typeof schema>;

interface RegisterDocumentPayload {
  documentType: string;
  fileName: string;
  mimeType?: string;
  contentBase64: string;
}

interface UploadedDocument {
  documentType: string;
  file: File;
}

interface RegistrationResult {
  organisationId: string;
  slug: string;
  status: string;
  emailVerificationToken?: string;
  note?: string;
}

function readFile(file: File, documentType: string): Promise<RegisterDocumentPayload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve({
        documentType,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        contentBase64: result.slice(result.indexOf(',') + 1),
      });
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function OrganisationRegistrationPage() {
  const [contactCountry, setContactCountry] = useState<CountryCode>(() => detectCountry());
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [documentType, setDocumentType] = useState<string>('REGISTRATION');
  const [result, setResult] = useState<RegistrationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const {
    register,
    handleSubmit,
    setError: setFieldError,
    formState: { errors },
  } = useForm<FormInput, unknown, FormValues>({ resolver: zodResolver(schema), mode: 'onBlur' });

  const addDocuments = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).slice(0, 5 - documents.length);
    const oversized = files.find((file) => file.size > MAX_DOCUMENT_BYTES);
    if (oversized) {
      setError(`${oversized.name} exceeds the 10 MB per-file limit`);
      event.target.value = '';
      return;
    }
    const totalBytes = [...documents.map((document) => document.file.size), ...files.map((file) => file.size)]
      .reduce((sum, size) => sum + size, 0);
    if (totalBytes > (MAX_REQUEST_BYTES * 3) / 4) {
      setError('The selected documents are too large. Keep the total upload under 18 MB.');
      event.target.value = '';
      return;
    }
    setError(null);
    setDocuments((current) => [
      ...current,
      ...files.map((file) => ({ documentType, file })),
    ]);
    event.target.value = '';
  };

  const updateDocumentType = (index: number, value: string) => {
    setDocuments((current) =>
      current.map((document, position) => (position === index ? { ...document, documentType: value } : document)),
    );
  };

  const submit = handleSubmit(async (values) => {
    setError(null);
    const normalisedPhone = normaliseMobile(contactCountry, values.contactPhone);
    if (!normalisedPhone) {
      setFieldError('contactPhone', {
        type: 'manual',
        message: 'Enter a valid mobile number for the selected country code.',
      });
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: values.name,
        legalName: values.legalName,
        officialEmail: values.officialEmail,
        registrationNumber: values.registrationNumber || undefined,
        contactPhone: normalisedPhone,
        contactCountryCode: countryDialCode(contactCountry),
        website: values.website,
        totalStudents: values.totalStudents,
        address: {
          line: values.addressLine,
          city: values.city,
          country: values.country,
        },
        admin: {
          password: values.adminPassword,
          firstName: values.adminFirstName,
          lastName: values.adminLastName,
        },
        documents: await Promise.all(
          documents.map(({ file, documentType: type }) => readFile(file, type)),
        ),
      };
      if (JSON.stringify(payload).length > MAX_REQUEST_BYTES) {
        setError('The selected documents are too large. Keep the total upload under 18 MB.');
        return;
      }
      const response = await publicPost<RegistrationResult>('/organisations/register', payload);
      setResult(response);
    } catch (cause) {
      // fetch() rejects with a bare TypeError ("Failed to fetch") when the API
      // is unreachable, the origin is not allowed, or the connection drops.
      setError(
        cause instanceof TypeError
          ? 'Could not reach the registration API. Check that the backend is running and that this origin is allowed.'
          : cause instanceof Error
            ? cause.message
            : 'Registration failed',
      );
    } finally {
      setBusy(false);
    }
  });

  if (result) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card title="Registration submitted">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="text-success" size={22} />
            <div>
              <p className="text-sm">Organisation <strong>{result.slug}</strong> was received with status {result.status}.</p>
              <p className="mt-2 text-xs text-muted">
                Verification documents are stored against this organisation. The organisation and its administrator account become available only after document review and platform approval.
              </p>
              {result.emailVerificationToken && (
                <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-xs">
                  <p className="font-medium">Development email verification token</p>
                  <code className="mt-1 block break-all">{result.emailVerificationToken}</code>
                  <a className="mt-2 inline-block text-brand no-underline" href={`/verify-email?token=${encodeURIComponent(result.emailVerificationToken)}`}>
                    Verify administrator email
                  </a>
                </div>
              )}
              {result.note && <p className="mt-3 text-xs text-muted">{result.note}</p>}
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 py-8">
      <div>
        <h1 className="text-2xl font-semibold">Register an organisation</h1>
        <p className="mt-1 text-sm text-muted">
          Create the only organisation account. Organisation benefits unlock after document verification and platform approval.
        </p>
      </div>
      <Card title="Organisation details">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Official organisation name" error={errors.name?.message}>
              <input className="input" {...register('name')} />
            </Field>
            <Field label="Registered legal name" error={errors.legalName?.message}>
              <input className="input" {...register('legalName')} />
            </Field>
            <Field label="Total students" error={errors.totalStudents?.message}>
              <input className="input" type="number" min={1} {...register('totalStudents')} />
            </Field>
            <Field label="Official email (sign-in)" error={errors.officialEmail?.message}>
              <input className="input" type="email" autoComplete="email" {...register('officialEmail')} />
            </Field>
            <Field label="Registered mobile number (password reset)" error={errors.contactPhone?.message}>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <select
                  aria-label="Country code"
                  className="input"
                  value={contactCountry}
                  onChange={(event) => setContactCountry(event.target.value as CountryCode)}
                >
                  {COUNTRY_OPTIONS.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  type="tel"
                  autoComplete="tel-national"
                  placeholder="98765 43210"
                  {...register('contactPhone')}
                />
              </div>
            </Field>
            <Field label="Registration number" error={errors.registrationNumber?.message}>
              <input className="input" {...register('registrationNumber')} />
            </Field>
            <Field label="Website" error={errors.website?.message}>
              <input className="input" type="url" {...register('website')} />
            </Field>
            <Field label="Address line" error={errors.addressLine?.message}>
              <input className="input" {...register('addressLine')} />
            </Field>
            <Field label="City" error={errors.city?.message}>
              <input className="input" {...register('city')} />
            </Field>
            <Field label="Country" error={errors.country?.message}>
              <input className="input" {...register('country')} />
            </Field>
          </div>

          <h2 className="pt-2 text-sm font-semibold">Primary administrator</h2>
          <p className="text-xs text-muted">This account signs in with the official organisation email above.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First name" error={errors.adminFirstName?.message}>
              <input className="input" {...register('adminFirstName')} />
            </Field>
            <Field label="Last name" error={errors.adminLastName?.message}>
              <input className="input" {...register('adminLastName')} />
            </Field>
            <Field
              label="Password"
              error={errors.adminPassword?.message}
              hint={PASSWORD_REQUIREMENTS.join(' · ')}
            >
              <PasswordInput toggleLabel="password" autoComplete="new-password" {...register('adminPassword')} />
            </Field>
          </div>

          <div className="rounded-xl border border-line bg-surface-2 p-4">
            <label className="mb-2 flex items-center gap-2 text-sm font-medium">
              <FileUp size={16} /> Verification documents (max 10 MB per file, 25 MB total request)
            </label>
            <p className="mb-3 text-xs text-muted">
              Upload the legal registration certificate, government approval and at least one supporting document.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium">
                <span className="mb-1 block">Category for new files</span>
                <select className="input" value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
                  {DOCUMENT_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>{type.label}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium">
                <span className="mb-1 block">Files</span>
                <input type="file" multiple onChange={addDocuments} className="text-xs" />
              </label>
            </div>
            {documents.length > 0 && (
              <ul className="mt-3 space-y-2 text-xs text-muted">
                {documents.map(({ file, documentType: type }, index) => (
                  <li key={`${file.name}-${index}`} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{file.name}</span>
                    <select
                      className="input max-w-[220px]"
                      value={type}
                      onChange={(event) => updateDocumentType(index, event.target.value)}
                      aria-label={`Category for ${file.name}`}
                    >
                      {DOCUMENT_TYPES.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && <p className="text-xs text-danger">{error}</p>}
          <Button type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit for verification'}</Button>
        </form>
      </Card>
    </div>
  );
}

function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-danger">{error}</span>}
    </label>
  );
}
