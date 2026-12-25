import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type {
  AnalyticsReportView,
  AuditLogView,
  OrganisationDetail,
  OrganisationReviewAlertView,
  PlatformOverview,
  SecurityAlertView,
  SecurityIncidentView,
} from '@examnexus/shared';
import {
  E2E_PERMISSIONS,
  LIVE_MODE,
  adminRoutes,
  captureApiResponse,
  captureDownload,
  ok,
  openProtected,
  requireLiveFixture,
  route,
  setupApi,
  waitForApiRequest,
  waitForApiResponse,
} from './support';
import { type Paged } from './support/fixtures';
import { ADMIN_USER } from './support/fixtures';

const OVERVIEW: PlatformOverview = {
  organisations: {
    total: 12,
    verified: 8,
    pending: 3,
    suspended: 1,
    byStatus: [{ status: 'APPROVED', count: 8 }, { status: 'SUBMITTED', count: 3 }],
  },
  users: { total: 48, active: 40, superAdmins: 2 },
  examinations: {
    total: 22,
    live: 2,
    scheduled: 5,
    completed: 14,
    cancelled: 1,
    attempts: 136,
  },
  integrations: {
    total: 9,
    connected: 7,
    syncActive: 4,
    pending: 1,
    failed: 1,
    health: [{ status: 'CONNECTED', count: 7 }],
    lastSyncAt: '2026-01-01T00:00:00.000Z',
  },
  candidates: { total: 250, active: 230 },
  api: { requests24Hours: 900, failures24Hours: 3 },
  security: { openAlerts: 1, criticalAlerts: 0, openIncidents: 1 },
  examinationsByType: [{ type: 'SCHEDULED', count: 22 }],
  authentication: {
    last24Hours: 64,
    failedLast24Hours: 4,
    byOutcome: [{ outcome: 'SUCCESS', count: 60 }],
  },
  audit: { last24Hours: 120 },
};

const REVIEW_ORG_ID = 'org-e2e-review';
const REVIEW_TIME = '2026-01-01T00:00:00.000Z';

const REVIEW_ALERT: OrganisationReviewAlertView = {
  id: 'verification-e2e-review',
  organisationId: REVIEW_ORG_ID,
  organisationName: 'E2E Review Academy',
  organisationSlug: 'e2e-review-academy',
  organisationStatus: 'UNDER_REVIEW',
  verificationStatus: 'PENDING',
  decision: null,
  reason: null,
  riskLevel: 'HIGH',
  manualReviewRequired: true,
  criteria: [{ key: 'registration_documents', passed: false, detail: 'No registration document was uploaded' }],
  createdAt: REVIEW_TIME,
  reviewedAt: null,
};

function reviewDetail(): OrganisationDetail {
  return {
    id: REVIEW_ORG_ID,
    name: 'E2E Review Academy',
    legalName: 'E2E Review Academy Private Limited',
    slug: 'e2e-review-academy',
    registrationNumber: null,
    officialEmail: 'office@e2e-review.test',
    contactPhone: null,
    website: null,
    totalStudents: 120,
    logoKey: null,
    primaryColour: null,
    address: null,
    status: 'APPROVED',
    verificationSubmittedAt: REVIEW_TIME,
    approvedAt: REVIEW_TIME,
    suspendedAt: null,
    suspendedUntil: null,
    createdAt: REVIEW_TIME,
    verifications: [{
      id: 'verification-e2e-review',
      stage: 'INITIAL',
      status: 'PENDING',
      decision: null,
      decisionSource: null,
      reason: null,
      riskLevel: 'HIGH',
      manualReviewRequired: true,
      criteria: [],
      documentKeys: [],
      notes: null,
      reviewerId: null,
      reviewedAt: null,
      createdAt: REVIEW_TIME,
    }],
    counts: { users: 2, members: 2, candidates: 5, examinations: 1, integrations: 0 },
  };
}

function auditEvent(action: string): AuditLogView {
  return {
    id: `audit-${action}`,
    tenantId: REVIEW_ORG_ID,
    actorEmail: 'admin-e2e@example.test',
    action,
    resourceType: 'organisation',
    resourceId: REVIEW_ORG_ID,
    outcome: 'SUCCESS',
    ip: null,
    correlationId: null,
    createdAt: new Date().toISOString(),
  };
}

function localDateTimeInput(value: Date): string {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

test('admin overview renders live metric cards and shortened navigation', async ({ page }) => {
  if (LIVE_MODE) test.skip(true, 'live counts are deployment-specific');
  await setupApi(page, {
    user: ADMIN_USER,
    routes: [
      ...adminRoutes(),
      route('GET', '/admin/overview', () => ok(OVERVIEW)),
      route('GET', '/admin/organisation-alerts', () => ok([])),
    ],
  });

  await openProtected(page, '/admin/overview', 'admin');
  await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
  await expect(page.locator('.admin-metric-card')).toHaveCount(7);
  await expect(page.locator('.admin-metric-card').first()).toContainText('Organisations');

  const nav = page.locator('nav');
  for (const label of [
    'Overview',
    'Organisations',
    'Verification',
    'Users',
    'Roles & permissions',
    'Reports',
    'Security',
    'Auth logs',
    'Audit logs',
    'Health',
    'Billing',
    'Support',
    'Configuration',
  ]) {
    await expect(nav.getByRole('link', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toBeVisible();
  }
  await expect(nav.getByRole('link', { name: /Overview Dashboard/ })).toHaveCount(0);
});

test('admin analytics renders computed metrics and exports attempts CSV', async ({ page }) => {
  await setupApi(page, { user: ADMIN_USER, routes: adminRoutes() });

  const analytics = await captureApiResponse<AnalyticsReportView>(
    page,
    'GET',
    '/admin/analytics',
    () => openProtected(page, '/admin/reports', 'admin'),
  );
  await expect(page.getByRole('heading', { name: 'Reports and analytics' })).toBeVisible();
  const organisationsCard = page.locator('section').filter({ hasText: 'Organisations' }).first();
  await expect(organisationsCard.getByText(String(analytics.summary.organisations), { exact: true })).toBeVisible();
  await expect(page.getByText(analytics.byOrganisation[0]!.organisation, { exact: true }).first()).toBeVisible();

  if (!LIVE_MODE) {
    const nav = page.locator('nav');
    const reportsLink = nav.getByRole('link', { name: /^Reports/ });
    await expect(reportsLink).toBeVisible();
    await expect(reportsLink).toHaveAttribute('href', '/admin/reports');
  }

  const download = await captureDownload(page, () => page.getByRole('button', { name: 'Export CSV' }).click());
  expect(download.suggestedFilename()).toBe('examnexus-attempts-30d.csv');
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv.length).toBeGreaterThan(0);
  if (!LIVE_MODE) expect(csv).toContain('kind,range,attempts');
});

test('security centre lists alerts/incidents and records an investigation', async ({ page }) => {
  await setupApi(page, { user: ADMIN_USER, routes: adminRoutes() });

  const alertsPromise = waitForApiResponse<Paged<SecurityAlertView>>(page, 'GET', '/admin/security/alerts');
  const incidentsPromise = waitForApiResponse<Paged<SecurityIncidentView>>(page, 'GET', '/admin/security/incidents');
  await openProtected(page, '/admin/security', 'admin');
  const alerts = await alertsPromise;
  const incidents = await incidentsPromise;

  const alert = alerts.items.find((item) => item.status === 'OPEN');
  const incident = incidents.items[0];
  requireLiveFixture(alert && incident, 'an open security alert and at least one incident');
  if (!alert || !incident) throw new Error('Security centre fixture returned no reviewable alert/incident.');

  await expect(page.getByRole('heading', { name: 'Security centre' })).toBeVisible();
  await expect(page.getByText(alert.title, { exact: true })).toBeVisible();
  await expect(page.getByText(incident.classification, { exact: true })).toBeVisible();
  await expect(page.getByText('OPEN', { exact: true }).first()).toBeVisible();

  if (!LIVE_MODE) {
    const securityLink = page.locator('nav').getByRole('link', { name: /^Security/ });
    await expect(securityLink).toBeVisible();
    await expect(securityLink).toHaveAttribute('href', '/admin/security');
  }

  const investigated = await captureApiResponse<SecurityAlertView>(
    page,
    'PATCH',
    `/admin/security/alerts/${alert.id}`,
    () => page.getByRole('button', { name: 'Investigate' }).click(),
  );
  expect(investigated.status).toBe('INVESTIGATING');
  await expect(page.getByText('INVESTIGATING', { exact: true }).first()).toBeVisible();
});

test('admin overview shows advisory organisation alerts without applying any restriction', async ({ page }) => {
  if (LIVE_MODE) test.skip(true, 'live review queues are deployment-specific');
  const mutations: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') mutations.push(request.url());
  });
  await setupApi(page, {
    user: ADMIN_USER,
    routes: [
      ...adminRoutes(),
      route('GET', '/admin/overview', () => ok(OVERVIEW)),
      route('GET', '/admin/organisation-alerts', () => ok([REVIEW_ALERT])),
    ],
  });

  await openProtected(page, '/admin/overview', 'admin');

  await expect(page.getByRole('heading', { name: 'Organisation review alerts' })).toBeVisible();
  await expect(page.getByText('E2E Review Academy', { exact: true })).toBeVisible();
  await expect(page.getByText('HIGH risk', { exact: true })).toBeVisible();
  await expect(page.getByText(/Only organisations currently awaiting human review appear here/i)).toBeVisible();
  const alertRow = page.locator('li').filter({ hasText: 'E2E Review Academy' }).first();
  await expect(alertRow.getByRole('link', { name: /Review/ })).toHaveAttribute('href', `/admin/organisations/${REVIEW_ORG_ID}`);
  expect(mutations.filter((url) => url.includes('/review'))).toEqual([]);
});

test('temporary restriction requires a reason and future end time, then confirms and can be reinstated', async ({ page }) => {
  if (LIVE_MODE) test.skip(true, 'live review mutations are not safe to replay');
  let detail = reviewDetail();
  const submitted: Array<{ decision: string; reason?: string; suspendedUntil?: string }> = [];
  const auditItems: AuditLogView[] = [auditEvent('organisation.review.approved')];

  await setupApi(page, {
    user: ADMIN_USER,
    routes: [
      route('GET', `/organisations/${REVIEW_ORG_ID}`, () => ok(detail)),
      route('GET', '/admin/audit-logs', () => ok<Paged<AuditLogView>>({
        items: auditItems, total: auditItems.length, page: 1, pageSize: 10,
      })),
      route('POST', `/organisations/${REVIEW_ORG_ID}/review`, (context) => {
        const input = context.body as { decision: string; reason?: string; suspendedUntil?: string };
        submitted.push(input);
        detail = {
          ...detail,
          status: input.decision === 'SUSPEND' ? 'SUSPENDED' : 'APPROVED',
          suspendedAt: input.decision === 'SUSPEND' ? new Date().toISOString() : null,
          suspendedUntil: input.decision === 'SUSPEND' ? input.suspendedUntil ?? null : null,
        };
        auditItems.unshift(auditEvent(`organisation.review.${input.decision.toLowerCase()}`));
        return ok(detail);
      }),
    ],
  });

  await openProtected(page, `/admin/organisations/${REVIEW_ORG_ID}`, 'admin');
  await expect(page.getByRole('heading', { name: 'E2E Review Academy' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Restriction audit history' })).toBeVisible();
  await expect(page.getByText('organisation.review.approved', { exact: true })).toBeVisible();

  await page.getByLabel('Review decision').selectOption('SUSPEND');
  await page.getByRole('button', { name: 'Submit decision' }).click();
  await expect(page.getByRole('alert')).toContainText('Record a reviewer reason');
  expect(submitted).toEqual([]);

  await page.getByLabel('Reviewer reason').fill('Evidence requires manual re-check');
  await page.getByRole('button', { name: 'Submit decision' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a future end time');
  expect(submitted).toEqual([]);

  const endValue = localDateTimeInput(new Date(Date.now() + 2 * 3_600_000));
  const expectedEnd = new Date(endValue).toISOString();
  await page.getByLabel('Restriction ends at').fill(endValue);
  await page.getByRole('button', { name: 'Submit decision' }).click();

  const confirmation = page.getByRole('alertdialog', { name: 'Confirm restriction decision' });
  await expect(confirmation).toContainText('Confirm temporary restriction');
  await expect(confirmation).toContainText('Evidence requires manual re-check');
  await expect(confirmation).toContainText('All organisation sessions will be revoked');
  expect(submitted).toEqual([]);

  const reviewRequest = waitForApiRequest(page, 'POST', `/organisations/${REVIEW_ORG_ID}/review`);
  const reviewResponse = waitForApiResponse<OrganisationDetail>(page, 'POST', `/organisations/${REVIEW_ORG_ID}/review`);
  await confirmation.getByRole('button', { name: 'Confirm restriction' }).click();
  const request = await reviewRequest;
  const suspended = await reviewResponse;
  expect(JSON.parse(request.postData() ?? '{}')).toMatchObject({
    decision: 'SUSPEND',
    reason: 'Evidence requires manual re-check',
    suspendedUntil: expectedEnd,
  });
  expect(suspended.status).toBe('SUSPENDED');
  expect(suspended.suspendedUntil).toBe(expectedEnd);

  await expect(page.getByText('Temporary restriction active', { exact: true })).toBeVisible();
  await expect(page.getByText(/recorded duration/i)).toBeVisible();
  await expect(page.getByText('organisation.review.suspend', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Reinstate organisation' }).click();
  await expect(page.getByRole('alert')).toContainText('Record a reviewer reason');
  await page.getByLabel('Reviewer reason').fill('Manual reinstatement approved');
  await page.getByRole('button', { name: 'Reinstate organisation' }).click();

  const reinstatementDialog = page.getByRole('alertdialog', { name: 'Confirm restriction decision' });
  await expect(reinstatementDialog).toContainText('Confirm manual reinstatement');
  const reinstatementRequest = waitForApiRequest(page, 'POST', `/organisations/${REVIEW_ORG_ID}/review`);
  const reinstatementResponse = waitForApiResponse<OrganisationDetail>(page, 'POST', `/organisations/${REVIEW_ORG_ID}/review`);
  await reinstatementDialog.getByRole('button', { name: 'Confirm reinstatement' }).click();
  const reinstatementBody = JSON.parse((await reinstatementRequest).postData() ?? '{}');
  expect(reinstatementBody).toMatchObject({ decision: 'REACTIVATE', reason: 'Manual reinstatement approved' });
  expect(reinstatementBody.suspendedUntil).toBeUndefined();
  expect((await reinstatementResponse).status).toBe('APPROVED');

  await expect(page.getByText('No active restriction', { exact: true })).toBeVisible();
  await expect(page.getByText('organisation.review.reactivate', { exact: true })).toBeVisible();
});

test('audit history stays hidden without audit-read permission', async ({ page }) => {
  if (LIVE_MODE) test.skip(true, 'live permissions are deployment-specific');
  const limitedAdmin = {
    ...ADMIN_USER,
    id: 'user-limited-admin-e2e',
    permissions: [
      E2E_PERMISSIONS.PLATFORM_ORGANISATIONS_READ,
      E2E_PERMISSIONS.PLATFORM_VERIFICATION_REVIEW,
    ],
  };
  await setupApi(page, {
    user: limitedAdmin,
    routes: [route('GET', `/organisations/${REVIEW_ORG_ID}`, () => ok(reviewDetail()))],
  });

  await openProtected(page, `/admin/organisations/${REVIEW_ORG_ID}`, 'admin');

  await expect(page.getByRole('heading', { name: 'E2E Review Academy' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Restriction audit history' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Open full audit log/ })).toHaveCount(0);
});
