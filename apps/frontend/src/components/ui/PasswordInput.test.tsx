import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PasswordInput } from './PasswordInput';

describe('PasswordInput', () => {
  it('masks by default and toggles visibility without clearing the entered password', () => {
    render(<PasswordInput id="pwd" defaultValue="S3cure!Pass99" toggleLabel="password" />);
    const input = document.getElementById('pwd') as HTMLInputElement;
    const toggle = screen.getByRole('button', { name: 'Show password' });

    expect(input.type).toBe('password');
    expect(input.value).toBe('S3cure!Pass99');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(input.type).toBe('text');
    expect(input.value).toBe('S3cure!Pass99');
    const hideBtn = screen.getByRole('button', { name: 'Hide password' });
    expect(hideBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(hideBtn);
    expect(input.type).toBe('password');
    expect(input.value).toBe('S3cure!Pass99');
  });

  it('disables the toggle button when the input is disabled', () => {
    render(<PasswordInput id="pwd-disabled" disabled toggleLabel="new password" />);
    expect(screen.getByRole('button', { name: 'Show new password' })).toBeDisabled();
  });
});
