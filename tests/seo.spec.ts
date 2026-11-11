import { expect } from "@playwright/test";
import { test } from "./fixtures";

const title = "Mochi — Share files between devices, no app needed";
const canonical = "https://hellomochi.org/";

test("serves descriptive metadata and discovery files without JavaScript", async ({
  request,
}) => {
  const response = await request.get("/");
  expect(response.ok()).toBe(true);
  const html = await response.text();
  expect(html).toContain(`<title>${title}</title>`);
  expect(html).toContain(`rel="canonical" href="${canonical}"`);
  expect(html).toContain("A browser-based AirDrop alternative");
  expect(html).not.toContain('name="keywords"');

  const robots = await request.get("/robots.txt");
  expect(robots.ok()).toBe(true);
  expect(robots.headers()["content-type"]).toContain("text/plain");
  const robotsText = await robots.text();
  expect(robotsText).toContain(`Sitemap: ${canonical}sitemap.xml`);
  expect(robotsText).toContain("Allow: /");
  expect(robotsText).toContain("Disallow: /ws");
  expect(robotsText).toContain("Disallow: /healthz");
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  expect(sitemap.headers()["content-type"]).toContain("xml");
  expect(await sitemap.text()).toContain(`<loc>${canonical}</loc>`);
});

test("keeps sharing metadata consistent and the homepage canonical clean", async ({
  page,
}) => {
  await page.goto("/?utm_source=seo-test");
  await expect(page).toHaveTitle(title);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    canonical,
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
    "content",
    canonical,
  );
  const description = await page
    .locator('meta[name="description"]')
    .getAttribute("content");
  expect(description).toContain("no server storage");
  for (const selector of [
    'meta[property="og:title"]',
    'meta[name="twitter:title"]',
  ]) {
    await expect(page.locator(selector)).toHaveAttribute("content", title);
  }
  for (const selector of [
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
  ]) {
    await expect(page.locator(selector)).toHaveAttribute(
      "content",
      description!,
    );
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`answers practical file-sharing questions without crowding the app in ${theme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/");
    const guide = page.getByRole("region", {
      name: "A little file drop. No extra app.",
    });
    await expect(guide).toContainText("iPhone to a Windows PC");
    await expect(guide).toContainText("Android to Mac");
    await expect(guide.locator("details")).toHaveCount(3);
    await expect(guide.locator("details[open]")).toHaveCount(0);
    const guideBox = (await guide.boundingBox())!;
    const helpBox = (await page
      .getByRole("region", { name: "How it works" })
      .boundingBox())!;
    expect(guideBox.y).toBeGreaterThanOrEqual(helpBox.y + helpBox.height);
    const comparison = guide
      .locator("summary")
      .filter({ hasText: "AirDrop or LocalSend" });
    await comparison.focus();
    await page.keyboard.press("Enter");
    await expect(
      guide.getByText("It doesn't connect to AirDrop or LocalSend.", {
        exact: false,
      }),
    ).toBeVisible();
    await guide
      .getByText("Do both devices need the same Wi-Fi?", { exact: true })
      .click();
    await expect(
      guide.getByText("Both devices need internet access", { exact: false }),
    ).toBeVisible();
    await guide
      .getByText("How large can a transfer be?", { exact: true })
      .click();
    await expect(guide.getByText("250 MB", { exact: false })).toBeVisible();
    await expect(guide.getByText("100 MB", { exact: false })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/seo-${theme}-${test.info().project.name}.png`,
      fullPage: true,
    });
  });
}
