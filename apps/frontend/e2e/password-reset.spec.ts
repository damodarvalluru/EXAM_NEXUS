import { expect, test } from '@playwright/test';
import { fail, ok, route, setupApi, waitForApiRequest } from './support';

const MOBILE = '+15551234567';
const MISMATCH_MESSAGE = 'Please enter the mobile number used during registration.';

function resetRoutes(overrides: {
  request?: (body: unknown) => ReturnType<typeof ok>;
  verify?: (body: { code?: unknown }) => ReturnType<typeof ok>;
} = {}) {
  return [
    route('POST', '/auth/password/mobile/request', ({ body }) =>
      overrides.request ? overrides.request(body) : ok({ message: 'Verification code sent.', expiresIn: 600 }),
    ),
    route('POST', '/auth/password/mobile/verify', ({ body }) => {
      const payload = body as { code?: unknown };
      return overrides.verify
        ? overrides.verify(payload)
        : payload.code === '123456'
          ? ok({ ticket: 'e2e-reset-ticket', expiresIn: 300 })
          : fail(403, 'VALIDATION_ERROR', 'Invalid or expired OTP');
    }),
    route('POST', '/auth/password/mobile/confirm', () => ok({ success: true })),
  ];
}

test('sign-in links to the mobile step and an unregistered number shows the exact message', async ({ page }) => {
  await setupApi(page, {
    user: null,
    routes: [
      route('POST', '/auth/password/mobile/request', () =>
        fail(400, 'VALIDATION_ERROR', MISMATCH_MESSAGE),
      ),
    ],
  });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(/\/password\/forgot$/);
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
  await expect(page.getByLabel('Registered mobile number')).toBeVisible();

  await page.getByLabel('Registered mobile number').fill('+15550000000');
  await page.getByRole('button', { name: 'Send verification code' }).click();

  await expect(page.getByText(MISMATCH_MESSAGE)).toBeVisible();
  await expect(page.locator('#code')).toHaveCount(0);
  await expect(page).toHaveURL(/\/password\/forgot$/);
});

test('lists every country code and submits the selected code with a local number', async ({ page }) => {
  await setupApi(page, { user: null, routes: resetRoutes() });
  await page.goto('/password/forgot');

  const country = page.getByLabel('Country code');
  await expect(country).toBeVisible();
  expect(await country.locator('option').count()).toBeGreaterThan(200);
  await expect(country.locator('option', { hasText: 'India (+91)' })).toHaveCount(1);
  await expect(country.locator('option', { hasText: 'United States (+1)' })).toHaveCount(1);

  await country.selectOption('IN');
  await page.getByLabel('Registered mobile number').fill('99129 88310');

  const requestPromise = waitForApiRequest(page, 'POST', '/auth/password/mobile/request');
  await page.getByRole('button', { name: 'Send verification code' }).click();
  const request = await requestPromise;
  expect(JSON.parse(request.postData() ?? '{}')).toMatchObject({
    mobile: '+919912988310',
    countryCode: '+91',
  });
  await expect(page.locator('#code')).toBeVisible();
});

test('rejects a wrong OTP, gates the reset form, and enforces the resend cooldown', async ({ page }) => {
  await setupApi(page, { user: null, routes: resetRoutes() });
  await page.goto('/password/forgot');
  await page.getByLabel('Registered mobile number').fill(MOBILE);
  await page.getByRole('button', { name: 'Send verification code' }).click();

  await expect(page.locator('#code')).toBeVisible();
  const resend = page.getByRole('button', { name: /Resend code/ });
  await expect(resend).toBeDisabled();
  await expect(resend).toContainText('Resend code in');
  await expect(page.getByText('The code expires in 10 minutes.')).toBeVisible();

  await page.locator('#code').fill('000000');
  await page.getByRole('button', { name: 'Verify code' }).click();
  await expect(page.getByText('Invalid or expired OTP')).toBeVisible();
  await expect(page).toHaveURL(/\/password\/forgot$/);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  await page.locator('#code').fill('123456');
  await page.getByRole('button', { name: 'Verify code' }).click();
  await expect(page).toHaveURL(/\/password\/reset$/);
  await expect(page.locator('input[type="password"]')).toBeVisible();
});

test('direct access to the password window is blocked until an OTP is verified', async ({ page }) => {
  await setupApi(page, { user: null, routes: resetRoutes() });
  await page.goto('/password/reset');
  await expect(page.getByText('Verify your registered mobile number first.')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByRole('link', { name: 'Start password reset' }).click();
  await expect(page).toHaveURL(/\/password\/forgot$/);
});

test('sets a new password without an old password and accepts repeated resets', async ({ page }) => {
  await setupApi(page, { user: null, routes: resetRoutes() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.goto('/password/forgot');
    await page.getByLabel('Registered mobile number').fill(MOBILE);
    await page.getByRole('button', { name: 'Send verification code' }).click();
    await page.locator('#code').fill('123456');

    const confirmPromise = waitForApiRequest(page, 'POST', '/auth/password/mobile/confirm');
    await page.getByRole('button', { name: 'Verify code' }).click();
    await expect(page).toHaveURL(/\/password\/reset$/);
    await page.locator('input[type="password"]').fill(`new-password-${attempt}-123`);
    await page.getByRole('button', { name: 'Reset password' }).click();

    const request = await confirmPromise;
    const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({ mobile: MOBILE, ticket: 'e2e-reset-ticket' });
    expect(body).not.toHaveProperty('currentPassword');
    await expect(page.getByText('Password reset. You can sign in now.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in with your new password' })).toBeVisible();
  }
});

test('mobile layout keeps the reset flow usable without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setupApi(page, { user: null, routes: resetRoutes() });
  await page.goto('/password/forgot');
  await expect(page.getByLabel('Registered mobile number')).toBeVisible();
  const first = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(first).toBe(true);

  await page.getByLabel('Registered mobile number').fill(MOBILE);
  await page.getByRole('button', { name: 'Send verification code' }).click();
  await expect(page.locator('#code')).toBeVisible();
  const second = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(second).toBe(true);
});
