/** Minimum length applied to every account password (never to legacy PINs). */
export const PASSWORD_MIN_LENGTH = 12;

/**
 * Human-readable requirements rendered next to password fields. Keep this list
 * in sync with `passwordPolicyViolations` so the UI and API agree.
 */
export const PASSWORD_REQUIREMENTS = [
  `At least ${PASSWORD_MIN_LENGTH} characters`,
  'An uppercase letter',
  'A lowercase letter',
  'A number',
  'A special character',
] as const;

/**
 * Returns one phrase per unmet requirement. An empty array means the password
 * satisfies the shared policy used by registration, reset and password change.
 */
export function passwordPolicyViolations(password: string): string[] {
  const violations: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    violations.push(`be at least ${PASSWORD_MIN_LENGTH} characters long`);
  }
  if (!/[A-Z]/.test(password)) violations.push('contain an uppercase letter');
  if (!/[a-z]/.test(password)) violations.push('contain a lowercase letter');
  if (!/[0-9]/.test(password)) violations.push('contain a number');
  if (!/[^A-Za-z0-9]/.test(password)) violations.push('contain a special character');
  return violations;
}

export function isStrongPassword(password: string): boolean {
  return passwordPolicyViolations(password).length === 0;
}
