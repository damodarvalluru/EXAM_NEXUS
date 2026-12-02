import { assessOrganisationVerification } from './verification-policy';

const complete = {
  name: 'Exam Academy',
  legalName: 'Exam Academy Private Limited',
  officialEmail: 'office@examacademy.example',
  registrationNumber: 'REG-1234',
  contactPhone: '+15551234567',
  website: 'https://examacademy.example',
  totalStudents: 450,
  documentKeys: ['REGISTRATION_1', 'GOVERNMENT_APPROVAL_1', 'ADDITIONAL_1'],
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

  it('requires legal registration, government approval and supporting evidence separately', () => {
    const assessment = assessOrganisationVerification({
      ...complete,
      documentKeys: ['REGISTRATION_1'],
    });
    expect(assessment.riskLevel).toBe('HIGH');
    expect(assessment.manualReviewRequired).toBe(true);
    expect(assessment.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'registration_documents', passed: true }),
        expect.objectContaining({ key: 'government_approval_documents', passed: false }),
        expect.objectContaining({ key: 'supporting_documents', passed: false }),
      ]),
    );
  });

  it('records legal name and student population as verification evidence', () => {
    const assessment = assessOrganisationVerification({ ...complete, legalName: '', totalStudents: 0 });
    expect(assessment.manualReviewRequired).toBe(true);
    expect(assessment.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'legal_name', passed: false }),
        expect.objectContaining({ key: 'total_students', passed: false }),
      ]),
    );
  });

  it('uses deterministic criteria only and records every check', () => {
    const assessment = assessOrganisationVerification({ ...complete, name: 'X', contactPhone: null });
    expect(assessment.criteria.map((criterion) => criterion.key)).toEqual([
      'registration_number',
      'official_email_domain',
      'website_present',
      'website_email_match',
      'contact_phone',
      'legal_name',
      'total_students',
      'registration_documents',
      'government_approval_documents',
      'supporting_documents',
      'admin_identity',
      'organisation_name',
    ]);
  });
});
