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

test("serves a correctly sized branded image for large link previews", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const imageUrl = `${canonical}social-card.jpg`;
  for (const selector of [
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
  ]) {
    await expect(page.locator(selector)).toHaveAttribute("content", imageUrl);
  }
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute(
    "content",
    "1200",
  );
  await expect(
    page.locator('meta[property="og:image:height"]'),
  ).toHaveAttribute("content", "630");
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute(
    "content",
    "Mochi — Send files between devices. No app required.",
  );
  await expect(page.locator('meta[name="twitter:image:alt"]')).toHaveAttribute(
    "content",
    "Mochi — Send files between devices. No app required.",
  );
  const response = await request.get("/social-card.jpg");
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("image/jpeg");
  expect((await response.body()).length).toBeLessThan(150_000);
  const dimensions = await page.evaluate(async () => {
    const image = new Image();
    image.src = "/social-card.jpg";
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  expect(dimensions).toEqual([1200, 630]);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [320, 800, 1280]) {
    test(`keeps subtle stats on the left and About Mochi on the right at ${width}px in ${theme} mode`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const footer = page.getByRole("contentinfo", { name: "Mochi" });
      const trigger = footer.getByRole("button", { name: "Stats for nerds" });
      const dialog = page.getByRole("dialog", { name: "Stats for nerds" });
      const disclosure = footer.locator(":scope > .about-mochi > summary");
      const heading = footer.getByRole("heading", {
        name: "Your devices, together",
      });
      await expect(disclosure).toBeVisible();
      await expect(trigger).toHaveCSS("font-weight", "400");
      await expect(trigger).toHaveCSS("font-size", "12px");
      await expect(trigger.locator("svg")).toHaveCount(0);
      await expect(heading).not.toBeVisible();
      await expect(trigger).toBeVisible();
      await expect(dialog).not.toBeVisible();
      const footerBox = (await footer.boundingBox())!;
      const triggerBox = (await trigger.boundingBox())!;
      const disclosureBox = (await disclosure.boundingBox())!;
      expect(triggerBox.x).toBe(footerBox.x);
      expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(
        disclosureBox.x,
      );
      expect(disclosureBox.x + disclosureBox.width).toBeCloseTo(
        footerBox.x + footerBox.width,
        0,
      );
      expect(triggerBox.y).toBe(disclosureBox.y);
      const helpBox = (await page
        .getByRole("region", { name: "How it works" })
        .boundingBox())!;
      expect(footerBox.y).toBeGreaterThanOrEqual(helpBox.y + helpBox.height);
      expect(footerBox.height).toBeLessThanOrEqual(140);
      const workspace = page.locator(".drop-workspace");
      const workspaceBefore = await workspace.boundingBox();
      await page.screenshot({
        path: `test-results/about-${theme}-${width}-closed-${test.info().project.name}.png`,
        fullPage: true,
      });
      await disclosure.focus();
      await page.keyboard.press("Enter");
      await expect(heading).toBeVisible();
      await expect(
        footer.getByText("iPhone to Windows", { exact: false }),
      ).toBeVisible();
      await expect(
        footer.getByText("Android to Mac", { exact: false }),
      ).toBeVisible();
      await expect(
        footer.getByText("Transfers are encrypted", { exact: false }),
      ).toBeVisible();
      await expect(
        footer.getByText("Both devices need internet", { exact: false }),
      ).toBeVisible();
      await expect(footer.getByText("250 MB", { exact: false })).toBeVisible();
      await expect(footer.getByText("100 MB", { exact: false })).toBeVisible();
      const comparison = footer.getByText("AirDrop or LocalSend", {
        exact: false,
      });
      await expect(comparison).toBeVisible();
      await expect(comparison).toContainText(
        "not a connection to either service",
      );
      const sections = footer.locator("section");
      const first = (await sections.nth(0).boundingBox())!;
      const second = (await sections.nth(1).boundingBox())!;
      if (width > 650) {
        expect(second.y).toBe(first.y);
        expect(second.x).toBeGreaterThan(first.x);
      } else {
        expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/about-${theme}-${width}-open-${test.info().project.name}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Space");
      await expect(heading).not.toBeVisible();
      await expect(disclosure).toBeFocused();
      await trigger.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(".about-mochi")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await workspace.boundingBox()).toEqual(workspaceBefore);
      await disclosure.click();
      await expect(heading).toBeVisible();
    });
  }
}
