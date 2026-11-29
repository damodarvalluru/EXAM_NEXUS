import type { VerificationCriterion } from '@examnexus/shared';

const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'qq.com',
  '163.com',
]);

export interface VerificationAssessment {
  riskLevel: 'LOW' | 'MODERATE' | 'HIGH';
  manualReviewRequired: boolean;
  criteria: VerificationCriterion[];
}

export interface VerificationAssessmentInput {
  name: string;
  officialEmail: string;
  registrationNumber: string | null;
  contactPhone: string | null;
  website: string | null;
  documentKeys: string[];
  adminName?: string | null;
}

function domainOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * Deterministic decision support only. It never approves or rejects an
 * organisation: it records why a human reviewer must look more closely and
 * which evidence was checked.
 */
export function assessOrganisationVerification(input: VerificationAssessmentInput): VerificationAssessment {
  const criteria: VerificationCriterion[] = [];
  const add = (key: string, passed: boolean, detail: string): void => {
    criteria.push({ key, passed, detail });
  };

  const registrationNumber = input.registrationNumber?.trim() ?? '';
  add('registration_number', Boolean(registrationNumber), 'Government registration number is present');

  const email = input.officialEmail.toLowerCase().trim();
  const emailDomain = email.split('@')[1] ?? '';
  add('official_email_domain', Boolean(emailDomain) && !PERSONAL_EMAIL_DOMAINS.has(emailDomain),
    'Official email uses a non-personal domain');

  const websiteDomain = domainOf(input.website);
  add('website_present', Boolean(websiteDomain), 'Website URL is valid');
  if (websiteDomain && emailDomain) {
    add('website_email_match', emailDomain === websiteDomain || emailDomain.endsWith(`.${websiteDomain}`),
      'Official email domain matches the organisation website');
  } else {
    add('website_email_match', false, 'Website and official email cannot be cross-checked');
  }

  const digits = (input.contactPhone ?? '').replace(/[^\d]/g, '');
  add('contact_phone', digits.length >= 8 && digits.length <= 15, 'Contact phone is a plausible international number');
  add('registration_documents', input.documentKeys.length > 0, 'At least one registration document was uploaded');
  add('admin_identity', Boolean(input.adminName?.trim()), 'Primary administrator has a full name');
  add('organisation_name', input.name.trim().length >= 3, 'Legal name is complete');

  const failed = criteria.filter((criterion) => !criterion.passed);
  const criticalFailure = failed.some((criterion) =>
    ['registration_number', 'website_email_match', 'registration_documents'].includes(criterion.key),
  );
  const riskLevel: VerificationAssessment['riskLevel'] =
    criticalFailure || failed.length >= 3 ? 'HIGH' : failed.length >= 1 ? 'MODERATE' : 'LOW';
  return {
    riskLevel,
    manualReviewRequired: riskLevel !== 'LOW',
    criteria,
  };
}
