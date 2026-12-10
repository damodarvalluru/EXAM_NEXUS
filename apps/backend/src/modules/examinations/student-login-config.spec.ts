import {
  deriveExaminationPassword,
  normalizeExaminationStudentLoginConfig,
  passwordMatchesRule,
} from './student-login-config';

const candidate = {
  candidateCode: 'CAND-1001',
  studentId: 'STU-1001',
  rollNumber: 'ROLL-1001',
  registrationNumber: 'REG-1001',
  username: 'student1001',
  email: 'student@example.com',
  customIdentifier: 'CUSTOM-1001',
};

const baseConfig = {
  identifierType: 'ROLL_NUMBER',
  identifierLabel: null,
  passwordMode: 'PREFIX_IDENTIFIER',
  passwordPrefix: 'student_',
  passwordSuffix: '',
  passwordPattern: '',
  passwordRule: {
    minLength: 8,
    requireUppercase: true,
    requireLowercase: true,
    requireNumber: true,
    requireSymbol: true,
  },
  requirePasswordChangeOnFirstLogin: true,
};

describe('examination student login configuration', () => {
  it('derives distinct per-candidate passwords from configured identifiers', () => {
    const config = normalizeExaminationStudentLoginConfig(baseConfig);
    expect(deriveExaminationPassword(candidate, config)).toBe('student_ROLL-1001');
  });

  it('supports safe custom patterns and rejects arbitrary or unresolved tokens', () => {
    const config = normalizeExaminationStudentLoginConfig({
      ...baseConfig,
      passwordMode: 'CUSTOM_PATTERN',
      passwordPattern: 'exam_{ROLL_NUMBER}!{STUDENT_ID}',
    });
    expect(deriveExaminationPassword(candidate, config)).toBe('exam_ROLL-1001!STU-1001');
    expect(() => normalizeExaminationStudentLoginConfig({
      ...baseConfig,
      passwordMode: 'CUSTOM_PATTERN',
      passwordPattern: 'exam_{ROLL_NUMBER}!{UNSUPPORTED}',
    })).toThrow('supported identifier token');
  });

  it('applies custom password rules without evaluating organisation-provided expressions', () => {
    const config = normalizeExaminationStudentLoginConfig({
      ...baseConfig,
      passwordMode: 'CUSTOM_RULE',
    });
    expect(passwordMatchesRule('SecurePass#123', config.passwordRule)).toBe(true);
    expect(passwordMatchesRule('weakpass', config.passwordRule)).toBe(false);
  });
});
