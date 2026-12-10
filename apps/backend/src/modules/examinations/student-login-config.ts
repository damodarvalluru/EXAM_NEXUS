import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { ERROR_CODES, type ExaminationStudentLoginConfig, type StudentLoginIdentifier } from '@examnexus/shared';
import type { Candidate } from '@prisma/client';
import { extractCandidateIdentifierValue, isStudentLoginIdentifier } from './result-config';

const DEFAULT_RULE = {
  minLength: 8,
  requireUppercase: true,
  requireLowercase: true,
  requireNumber: true,
  requireSymbol: true,
};

export function normalizeExaminationStudentLoginConfig(raw: unknown): ExaminationStudentLoginConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Configure the examination student login identifier and password before publishing.',
    });
  }
  const value = raw as Record<string, unknown>;
  const identifierType = value.identifierType;
  const passwordMode = value.passwordMode;
  const identifierLabel = typeof value.identifierLabel === 'string' ? value.identifierLabel.trim() : '';
  const prefix = typeof value.passwordPrefix === 'string' ? value.passwordPrefix.trim() : '';
  const suffix = typeof value.passwordSuffix === 'string' ? value.passwordSuffix.trim() : '';
  const pattern = typeof value.passwordPattern === 'string' ? value.passwordPattern.trim() : '';
  const rule = value.passwordRule && typeof value.passwordRule === 'object' && !Array.isArray(value.passwordRule)
    ? value.passwordRule as Record<string, unknown>
    : {};

  if (!isStudentLoginIdentifier(identifierType)) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Choose a supported student identifier.' });
  }
  if (identifierType === 'CUSTOM_IDENTIFIER' && !identifierLabel) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Enter the custom student identifier label.' });
  }
  if (!['EXISTING', 'PREFIX_IDENTIFIER', 'CUSTOM_PATTERN', 'CUSTOM_RULE'].includes(String(passwordMode))) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Choose a supported password mechanism.' });
  }
  if (passwordMode === 'PREFIX_IDENTIFIER' && !prefix && !suffix) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'A prefix or suffix is required for this password mechanism.' });
  }
  if (passwordMode === 'CUSTOM_PATTERN' && !hasIdentifierToken(pattern)) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'The custom password pattern must contain a supported identifier token, such as {ROLL_NUMBER}.',
    });
  }
  const minLength = Number(rule.minLength ?? DEFAULT_RULE.minLength);
  if (!Number.isInteger(minLength) || minLength < 8 || minLength > 128) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Custom password minimum length must be between 8 and 128.' });
  }
  for (const key of ['requireUppercase', 'requireLowercase', 'requireNumber', 'requireSymbol']) {
    if (rule[key] !== undefined && typeof rule[key] !== 'boolean') {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: `Invalid custom password rule: ${key}.` });
    }
  }
  return {
    identifierType: identifierType as StudentLoginIdentifier,
    identifierLabel: identifierType === 'CUSTOM_IDENTIFIER' ? identifierLabel.slice(0, 120) : null,
    passwordMode: passwordMode as ExaminationStudentLoginConfig['passwordMode'],
    passwordPrefix: prefix.slice(0, 64),
    passwordSuffix: suffix.slice(0, 64),
    passwordPattern: pattern.slice(0, 200),
    passwordRule: {
      minLength,
      requireUppercase: rule.requireUppercase !== false,
      requireLowercase: rule.requireLowercase !== false,
      requireNumber: rule.requireNumber !== false,
      requireSymbol: rule.requireSymbol !== false,
    },
    requirePasswordChangeOnFirstLogin: value.requirePasswordChangeOnFirstLogin === true,
  };
}

export function legacyExaminationStudentLoginConfig(
  identifierType: StudentLoginIdentifier,
  identifierLabel: string | null,
): ExaminationStudentLoginConfig {
  return {
    identifierType,
    identifierLabel,
    passwordMode: 'EXISTING',
    passwordPrefix: '',
    passwordSuffix: '',
    passwordPattern: '',
    passwordRule: { ...DEFAULT_RULE },
    requirePasswordChangeOnFirstLogin: false,
  };
}

function hasIdentifierToken(pattern: string): boolean {
  const tokens = pattern.match(/\{[^{}]+\}/g) ?? [];
  const allowed = new Set([
    '{EMAIL}', '{STUDENT_ID}', '{ROLL_NUMBER}', '{REGISTRATION_NUMBER}',
    '{USERNAME}', '{CANDIDATE_CODE}', '{CUSTOM_IDENTIFIER}',
  ]);
  const withoutTokens = pattern.replace(/\{[^{}]+\}/g, '');
  return tokens.length > 0
    && tokens.every((token) => allowed.has(token))
    && !/[{}]/.test(withoutTokens);
}

type CandidatePasswordFields = Pick<
  Candidate,
  'candidateCode' | 'studentId' | 'rollNumber' | 'registrationNumber' | 'username' | 'email' | 'customIdentifier'
>;

function candidateValue(candidate: CandidatePasswordFields, type: string): string | null {
  return extractCandidateIdentifierValue(candidate, type);
}

export function deriveExaminationPassword(
  candidate: CandidatePasswordFields,
  config: ExaminationStudentLoginConfig,
): string {
  let result: string;
  if (config.passwordMode === 'PREFIX_IDENTIFIER') {
    const identifier = candidateValue(candidate, config.identifierType);
    if (!identifier) throw missingIdentifier(config.identifierType);
    result = `${config.passwordPrefix}${identifier}${config.passwordSuffix}`;
  } else if (config.passwordMode === 'CUSTOM_PATTERN') {
    result = config.passwordPattern.replace(/\{([A-Z_]+)\}/g, (_match, token: string) => {
      const types: Record<string, string> = {
        EMAIL: 'EMAIL',
        STUDENT_ID: 'STUDENT_ID',
        ROLL_NUMBER: 'ROLL_NUMBER',
        REGISTRATION_NUMBER: 'REGISTRATION_NUMBER',
        USERNAME: 'USERNAME',
        CANDIDATE_CODE: 'CANDIDATE_CODE',
        CUSTOM_IDENTIFIER: 'CUSTOM_IDENTIFIER',
      };
      const type = types[token];
      const value = type ? candidateValue(candidate, type) : null;
      if (!value) throw missingIdentifier(type ?? token);
      return value;
    });
  } else {
    throw new Error('A derived password was requested for a non-derived password mode.');
  }
  if (/\{[^}]*\}/.test(result)) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'The configured password pattern contains an unsupported token.' });
  }
  if (result.length < 8 || result.length > 200 || /\s/.test(result)) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'The configured password must produce a value between 8 and 200 characters with no whitespace.',
    });
  }
  return result;
}

function missingIdentifier(type: string): BadRequestException {
  return new BadRequestException({
    code: ERROR_CODES.VALIDATION_ERROR,
    message: `A candidate is missing the identifier required by the examination password configuration (${type}).`,
  });
}

export function examinationLoginConfigHash(config: ExaminationStudentLoginConfig): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

export function passwordMatchesRule(password: string, rule: ExaminationStudentLoginConfig['passwordRule']): boolean {
  return password.length >= rule.minLength
    && (!rule.requireUppercase || /[A-Z]/.test(password))
    && (!rule.requireLowercase || /[a-z]/.test(password))
    && (!rule.requireNumber || /\d/.test(password))
    && (!rule.requireSymbol || /[^A-Za-z0-9]/.test(password));
}

export function preferredExaminationPasswordHash(
  config: ExaminationStudentLoginConfig,
  credential: { passwordHash: string | null; passwordOverride: boolean },
  candidatePasswordHash: string | null,
): string | null {
  const derivedMode =
    config.passwordMode === 'PREFIX_IDENTIFIER' || config.passwordMode === 'CUSTOM_PATTERN';
  if (derivedMode && credential.passwordOverride) return credential.passwordHash;
  return candidatePasswordHash ?? credential.passwordHash;
}
