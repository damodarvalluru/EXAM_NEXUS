/**
 * Super Admin PINs are numeric secrets. They are deliberately separate from
 * passwords, which support letters, numbers and special characters.
 */
export const PIN_MIN_LENGTH = 6;
export const PIN_MAX_LENGTH = 12;

export const PIN_PATTERN = new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`);

export const PIN_REQUIREMENTS = [
  `${PIN_MIN_LENGTH}-${PIN_MAX_LENGTH} digits`,
  'Digits only (0-9)',
] as const;

/** True when the value is a PIN made only of ASCII digits within the allowed length. */
export function isValidPin(value: string): boolean {
  return PIN_PATTERN.test(value);
}
