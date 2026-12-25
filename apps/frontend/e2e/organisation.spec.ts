import { expect, test } from '@playwright/test';
import type { OrganisationDashboard } from '@examnexus/shared';
import { LIVE_MODE, ok, route, openProtected, setupApi, waitForApiResponse, waitForApiRequest } from './support/api';
import { dashboardRoutes, LIMITED_ORG_USER, ORG_DASHBOARD } from './support/fixtures';

test('organisation dashboard renders live data and permission-gated navigation', async ({ page }) => {
  await setupApi(page, { user: LIMITED_ORG_USER, routes: dashboardRoutes() });

  const dashboardPromise = waitForApiResponse<OrganisationDashboard>(page, 'GET', '/organisations/me/dashboard');
  await openProtected(page, '/org/dashboard', 'limitedOrg');
  const dashboard = await dashboardPromise;

  await expect(page.getByRole('heading', { name: dashboard.organisation.name, exact: true })).toBeVisible();
  await expect(page.getByText(`${dashboard.organisation.slug} · ${dashboard.organisation.status}`)).toBeVisible();

  const examinationsCard = page.locator('section').filter({ hasText: 'Examinations' }).first();
  await expect(examinationsCard.getByText(String(dashboard.counts.examinations), { exact: true })).toBeVisible();
  await expect(page.getByText(dashboard.recentExaminations[0]!.title)).toBeVisible();
  await expect(page.getByText(dashboard.roleDistribution[0]!.role)).toBeVisible();

  if (LIVE_MODE) {
    // Live permissions are deployment-specific; only the dashboard's own link
    // is universal. Offline mode below asserts the exact limited-permission set.
    await expect(page.locator('nav').getByRole('link', { name: /^Overview/ })).toHaveAttribute('href', '/org/dashboard');
    return;
  }

  expect(dashboard.organisation.name).toBe(ORG_DASHBOARD.organisation.name);

  const nav = page.locator('nav');
  const visibleLinks = [
    ['Overview', '/org/dashboard'],
    ['Examination Management', '/org/examinations'],
    ['Advanced Evaluation', '/org/evaluation/advanced'],
  ] as const;
  for (const [label, href] of visibleLinks) {
    const link = nav.getByRole('link', { name: new RegExp(label) });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', href);
  }

  const gatedOutLabels = [
    'Organisation Profile',
    'Candidates',
    'Advanced Reports',
    'Proctoring Review',
    'Certificates',
    'Security Centre',
  ];
  for (const label of gatedOutLabels) {
    await expect(nav.getByRole('link', { name: new RegExp(label) })).toHaveCount(0);
  }
});

test('in-app notification inbox shows unread messages and records human read acknowledgement', async ({ page }) => {
  if (LIVE_MODE) test.skip(true, 'in-app notification fixtures are offline-only');
  const notification = {
    id: 'notification-e2e-1',
    tenantId: 'tenant-e2e',
    channel: 'IN_APP',
    templateKey: 'exam.published',
    subject: 'Examination published',
    body: 'Your examination is now live.',
    status: 'SENT',
    readAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  await setupApi(page, {
    user: LIMITED_ORG_USER,
    routes: [
      ...dashboardRoutes(),
      route('GET', '/notifications', () => ok([notification])),
      route('GET', '/notifications/unread-count', () => ok({ count: 1 })),
      route('POST', '/notifications/notification-e2e-1/read', () => ok({ ok: true })),
    ],
  });

  await openProtected(page, '/org/notifications', 'limitedOrg');
  const bell = page.getByRole('link', { name: /Notifications \(1 unread\)/ });
  await expect(bell).toBeVisible();
  await expect(page.getByText('Examination published')).toBeVisible();
  await expect(page.getByText('Unread', { exact: true })).toBeVisible();

  const readPromise = waitForApiRequest(page, 'POST', '/notifications/notification-e2e-1/read');
  await page.getByRole('button', { name: 'Mark as read' }).first().click();
  await readPromise;
});
