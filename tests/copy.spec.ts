import { expect } from "@playwright/test";
import { test } from "./fixtures";

for (const width of [1280, 800, 390, 320]) {
  test(`keeps essential guidance visible and extra help optional at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
    const header = page.getByRole("banner");
    const description = header.getByText(
      "Send files between devices. No account needed.",
      { exact: true },
    );
    await expect(description).toBeVisible();
    const logoBox = (await header
      .getByRole("link", { name: "Mochi home" })
      .boundingBox())!;
    const descriptionBox = (await description.boundingBox())!;
    expect(descriptionBox.x).toBeGreaterThan(logoBox.x + logoBox.width);
    const headerBox = (await header.boundingBox())!;
    await expect(
      page.getByText("Enter this code on your other device.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Your other device's code")).toBeVisible();
    await expect(
      page.getByText("Remembered in this browser.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Up to 20 files", { exact: false }),
    ).toContainText("100 MB total");
    const privacy = page.getByText(
      "Encrypted in transit. Never stored on our server.",
      { exact: true },
    );
    await expect(privacy).toHaveCount(1);
    await expect(privacy).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Connect your devices first" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Choose files", exact: true }),
    ).toBeDisabled();
    const summary = page.locator("summary").filter({ hasText: "How it works" });
    const steps = page.locator("#how-it-works ol");
    await expect(summary).toHaveCount(1);
    await expect(steps).not.toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const deviceCard = (await page.locator(".device-card").boundingBox())!;
    const sendCard = (await page.locator(".send-card").boundingBox())!;
    const headerGap = deviceCard.y - (headerBox.y + headerBox.height);
    expect(headerGap).toBeGreaterThanOrEqual(16);
    expect(headerGap).toBeLessThanOrEqual(32);
    expect(Math.abs(deviceCard.width - sendCard.width)).toBeLessThan(1);
    if (width > 650) {
      expect(Math.abs(deviceCard.y - sendCard.y)).toBeLessThan(1);
      expect(sendCard.x).toBeGreaterThan(deviceCard.x + deviceCard.width);
    } else {
      expect(Math.abs(deviceCard.x - sendCard.x)).toBeLessThan(1);
      expect(sendCard.y).toBeGreaterThan(deviceCard.y + deviceCard.height);
    }
    await page.screenshot({
      path: `test-results/copy-${width}-${test.info().project.name}.png`,
      fullPage: true,
    });
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(steps).toBeVisible();
    await expect(steps.getByRole("listitem")).toHaveCount(3);
    await expect(steps).toContainText(
      "receive the files, then save them individually or download a ZIP",
    );
    await expect(
      page.getByText("Some connections use an encrypted relay.", {
        exact: false,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.keyboard.press("Enter");
    await expect(steps).not.toBeVisible();
  });
}
