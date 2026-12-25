import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from './AccountLinkPages';

const { publicPostMock } = vi.hoisted(() => ({ publicPostMock: vi.fn() }));

vi.mock('../../lib/api-client', () => ({
  publicPost: publicPostMock,
}));

function renderResetFlow(initialPath = '/password/forgot') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/password/forgot" element={<ForgotPasswordPage />} />
        <Route path="/password/reset" element={<ResetPasswordPage />} />
        <Route path="/login" element={<p>Sign in screen</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('mobile password reset screens', () => {
  beforeEach(() => {
    publicPostMock.mockReset();
  });

  it('lists every country code and submits the selected dial code with E.164', async () => {
    publicPostMock.mockResolvedValue({ message: 'Verification code sent.', expiresIn: 600 });
    renderResetFlow();

    const country = screen.getByLabelText('Country code') as HTMLSelectElement;
    expect(country.options.length).toBeGreaterThan(200);
    expect([...country.options].some((option) => option.textContent === 'India (+91)')).toBe(true);
    expect([...country.options].some((option) => option.textContent === 'United States (+1)')).toBe(true);

    fireEvent.change(country, { target: { value: 'IN' } });
    fireEvent.change(screen.getByLabelText('Registered mobile number'), {
      target: { value: '99129 88310' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));

    await waitFor(() =>
      expect(publicPostMock).toHaveBeenCalledWith('/auth/password/mobile/request', {
        mobile: '+919912988310',
        countryCode: '+91',
      }),
    );
    expect(await screen.findByLabelText('Digit 1 of 5')).toBeInTheDocument();
    expect(screen.getByText('Code sent to +919912988310. The 5-digit code expires in 10 minutes.')).toBeInTheDocument();
  });

  it('blocks an invalid local number before contacting the API', async () => {
    renderResetFlow();

    fireEvent.change(screen.getByLabelText('Country code'), { target: { value: 'IN' } });
    fireEvent.change(screen.getByLabelText('Registered mobile number'), {
      target: { value: '123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));

    expect(
      await screen.findByText('Enter a valid mobile number for the selected country code.'),
    ).toBeInTheDocument();
    expect(publicPostMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Digit 1 of 5')).not.toBeInTheDocument();
  });

  it('rejects a wrong OTP, then opens the password window and confirms without the old password', async () => {
    publicPostMock.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/auth/password/mobile/request') {
        return { message: 'Verification code sent.', expiresIn: 600 };
      }
      if (path === '/auth/password/mobile/verify') {
        const code = (body as { code?: string } | undefined)?.code;
        if (code !== '12345') throw new Error('Invalid or expired OTP');
        return { ticket: 'ticket-1', expiresIn: 300 };
      }
      if (path === '/auth/password/mobile/confirm') {
        return { success: true };
      }
      throw new Error(`Unexpected path ${path}`);
    });
    renderResetFlow();

    fireEvent.change(screen.getByLabelText('Country code'), { target: { value: 'US' } });
    fireEvent.change(screen.getByLabelText('Registered mobile number'), {
      target: { value: '(555) 123-4567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));

    const firstDigit = await screen.findByLabelText('Digit 1 of 5');
    const resend = screen.getByRole('button', { name: /Resend code/ });
    expect(resend).toBeDisabled();
    expect(resend).toHaveTextContent('Resend code in');

    // Paste a wrong 5-digit OTP -> auto-verifies and shows error
    fireEvent.paste(firstDigit, { clipboardData: { getData: () => '00000' } });
    expect(await screen.findByText('Invalid or expired OTP')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('New password')).not.toBeInTheDocument();

    // Paste the correct 5-digit OTP -> auto-verifies and opens reset password step
    fireEvent.paste(firstDigit, { clipboardData: { getData: () => '12345' } });

    expect(await screen.findByPlaceholderText('New password')).toBeInTheDocument();
    expect(screen.getByText('Use a strong password. Your old password is not required.')).toBeInTheDocument();
    expect(publicPostMock).toHaveBeenCalledWith('/auth/password/mobile/verify', {
      mobile: '+15551234567',
      countryCode: '+1',
      code: '12345',
    });

    fireEvent.change(screen.getByPlaceholderText('New password'), {
      target: { value: 'StrongPass1!x' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

    await waitFor(() =>
      expect(publicPostMock).toHaveBeenCalledWith('/auth/password/mobile/confirm', {
        mobile: '+15551234567',
        ticket: 'ticket-1',
        newPassword: 'StrongPass1!x',
      }),
    );
    const confirmCall = publicPostMock.mock.calls.find(
      (call) => call[0] === '/auth/password/mobile/confirm',
    );
    expect(confirmCall?.[1]).not.toHaveProperty('currentPassword');
    expect(await screen.findByText('Password reset. You can sign in now.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in with your new password' })).toBeInTheDocument();
  });

  it('keeps the password window closed when opened without an OTP ticket', () => {
    renderResetFlow('/password/reset');

    expect(screen.getByText('Verify your registered mobile number first.')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('New password')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start password reset' })).toHaveAttribute(
      'href',
      '/password/forgot',
    );
  });

  it('shows the email reset error instead of a false success when the request fails', async () => {
    publicPostMock.mockRejectedValueOnce(new Error('Too many attempts. Please try again later.'));
    renderResetFlow();

    fireEvent.change(screen.getByLabelText('Registered email address'), {
      target: { value: 'admin@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Email reset link' }));

    expect(await screen.findByText('Too many attempts. Please try again later.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email reset link' })).toBeInTheDocument();
    expect(screen.queryByText(/If the account exists, a reset link has been issued/)).not.toBeInTheDocument();
  });
});

describe('email verification link', () => {
  beforeEach(() => {
    publicPostMock.mockReset();
  });

  it('redeems a ?token= verification link automatically on arrival', async () => {
    publicPostMock.mockResolvedValue({ verified: true });
    render(
      <MemoryRouter initialEntries={['/verify-email?token=verify-123']}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(publicPostMock).toHaveBeenCalledTimes(1),
    );
    expect(publicPostMock).toHaveBeenCalledWith('/auth/verify-email', { token: 'verify-123' });
    expect(await screen.findByText('Email verified. You can sign in now.')).toBeInTheDocument();
  });
});
