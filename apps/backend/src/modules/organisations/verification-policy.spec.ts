import { assessOrganisationVerification } from './verification-policy';

const complete = {
  name: 'Exam Academy',
  officialEmail: 'office@examacademy.example',
  registrationNumber: 'REG-1234',
  contactPhone: '+15551234567',
  website: 'https://examacademy.example',
  documentKeys: ['REGISTRATION_1'],
  adminName: 'Ada Admin',
};

describe('assessOrganisationVerification', () => {
  it('returns low risk with no manual review when evidence is complete', () => {
    const assessment = assessOrganisationVerification(complete);
    expect(assessment.riskLevel).toBe('LOW');
    expect(assessment.manualReviewRequired).toBe(false);
    expect(assessment.criteria.every((criterion) => criterion.passed)).toBe(true);
  });

  it('flags personal email domains and mismatched websites for manual review', () => {
    const assessment = assessOrganisationVerification({
      ...complete,
      officialEmail: 'owner@gmail.com',
      website: 'https://other.example',
    });
    expect(assessment.riskLevel).toBe('HIGH');
    expect(assessment.manualReviewRequired).toBe(true);
    expect(assessment.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'official_email_domain', passed: false }),
        expect.objectContaining({ key: 'website_email_match', passed: false }),
      ]),
    );
  });

  it('flags a missing registration document as high risk even when other fields pass', () => {
    const assessment = assessOrganisationVerification({ ...complete, documentKeys: [] });
    expect(assessment.riskLevel).toBe('HIGH');
    expect(assessment.manualReviewRequired).toBe(true);
  });

  it('uses deterministic criteria only and records every check', () => {
    const assessment = assessOrganisationVerification({ ...complete, name: 'X', contactPhone: null });
    expect(assessment.criteria.map((criterion) => criterion.key)).toEqual([
      'registration_number',
      'official_email_domain',
      'website_present',
      'website_email_match',
      'contact_phone',
      'registration_documents',
      'admin_identity',
      'organisation_name',
    ]);
  });
});
