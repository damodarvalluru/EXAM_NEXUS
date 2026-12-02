import { registerDecorator, type ValidationOptions } from 'class-validator';
import { PASSWORD_MIN_LENGTH, isStrongPassword } from '@examnexus/shared';

/**
 * Enforces the shared password policy (length, upper/lower case, number and
 * special character). Login DTOs intentionally keep their minimum-length rules
 * so legacy credentials can still sign in and rotate their password.
 */
export function IsStrongPassword(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isStrongPassword',
      target: object.constructor,
      propertyName: String(propertyName),
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && isStrongPassword(value);
        },
        defaultMessage(): string {
          return `Password must be at least ${PASSWORD_MIN_LENGTH} characters and include uppercase, lowercase, number and special characters`;
        },
      },
    });
  };
}
