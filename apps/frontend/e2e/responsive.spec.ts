import { expect, test } from '@playwright/test';
import { ok, route, setupApi } from './support';

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

const PAGES = ['/', '/instructions', '/guidelines'] as const;

for (const viewport of VIEWPORTS) {
  test(`${viewport.name} layout keeps guidance pages readable without horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await setupApi(page, {
      user: null,
      routes: [route('GET', '/organisations/top-exam-providers', () => ok([]))],
    });

    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('main')).toBeVisible();
      const layout = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        bodyTextLength: document.body.innerText.trim().length,
        smallestVisibleText: Math.min(
          ...Array.from(document.querySelectorAll('main p, main span, main a, main li'))
            .filter((element) => element.getBoundingClientRect().width > 0)
            .map((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
        ),
      }));
      expect(layout.scrollWidth, `horizontal overflow on ${path}`).toBeLessThanOrEqual(
        layout.viewportWidth + 1,
      );
      expect(layout.bodyTextLength, `empty page at ${path}`).toBeGreaterThan(100);
      expect(layout.smallestVisibleText, `unreadable text on ${path}`).toBeGreaterThanOrEqual(10);
    }
  });
}

test('mobile homepage stacks procedure cards and keeps the guideline link usable', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setupApi(page, {
    user: null,
    routes: [route('GET', '/organisations/top-exam-providers', () => ok([]))],
  });
  await page.goto('/');

  const cards = page.locator('.home-procedure-card');
  await expect(cards).toHaveCount(6);
  const boxes = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }),
  );
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.width).toBeLessThanOrEqual(375);
  }
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);

  const guidelineLink = page.getByRole('link', { name: 'Open Guideline Book' });
  await expect(guidelineLink).toBeVisible();
  await guidelineLink.click();
  await expect(page).toHaveURL(/\/guidelines$/);
  await expect(page.getByRole('heading', { name: 'Guideline Book' })).toBeVisible();
});
