import { buildResultScorecardPdf } from './certificate-pdf';

describe('buildResultScorecardPdf', () => {
  it('emits a valid single-page PDF containing an embedded vector QR code when verificationUrl is provided', () => {
    const pdf = buildResultScorecardPdf({
      organisationName: 'ExamNexus University',
      examinationTitle: 'Midterm Algorithms',
      candidateName: 'Ada Lovelace',
      identifierLabel: 'Roll Number',
      identifierValue: 'CS2026-001',
      publishedAt: '2026-12-29T10:00:00.000Z',
      metrics: [
        { label: 'Marks Obtained', value: '88' },
        { label: 'Total Marks', value: '100' },
        { label: 'Percentage', value: '88%' },
        { label: 'Outcome', value: 'PASSED' },
      ],
      subjects: [
        { subject: 'Graphs', questionCount: 5, marksObtained: 44, totalMarks: 50, percentage: 88 },
      ],
      verificationUrl: 'https://examnexus.example.com/results/sample-token',
    });

    const text = pdf.toString('latin1');
    expect(pdf.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(text).toContain('Official Examination Scorecard');
    expect(text).toContain('Verify This Result Online');
    // Embedded QR module squares are drawn as PDF filled rectangles (`re f`).
    expect((text.match(/ re f$/gm) ?? []).length).toBeGreaterThan(50);
    expect(text).toContain('%%EOF');
  });
});
