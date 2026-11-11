import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { DEVICE_NAME_KEY } from "../web/src/device-name";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    (key) => localStorage.setItem(key, "Blissful Chinchilla"),
    DEVICE_NAME_KEY,
  );
  await page.goto("/");
  await expect(page.getByTestId("pairing-code")).not.toHaveText("·····-·····");
});

test("resizing across former breakpoints does not jump card or header geometry", async ({
  page,
}) => {
  for (const boundary of [400, 900, 1400]) {
    let previous: number[][] | undefined;
    for (const width of [boundary - 1, boundary, boundary + 1]) {
      await page.setViewportSize({ width, height: 844 });
      const boxes = await page
        .locator(
          ".site-header, .device-card, .send-card, .identity-text h2, .own-code, .join-row",
        )
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height];
          }),
        );
      if (previous) {
        for (let element = 0; element < boxes.length; element++) {
          for (let dimension = 0; dimension < 4; dimension++) {
            expect(
              Math.abs(
                boxes[element][dimension] - previous[element][dimension],
              ),
              `layout shift at ${width}px`,
            ).toBeLessThanOrEqual(2);
          }
        }
      }
      previous = boxes;
    }
  }
});

test("cards stretch to the available width and controls wrap without overflowing", async ({
  page,
}) => {
  const input = page.getByLabel("Your other device's code");
  await input.fill("ABCDE-FGHJK");
  for (const width of [320, 430, 600, 650, 651, 800, 1000, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const main = (await page.locator("main").boundingBox())!;
    const device = (await page.locator(".device-card").boundingBox())!;
    const send = (await page.locator(".send-card").boundingBox())!;
    if (width <= 650) {
      expect(Math.abs(device.width - main.width)).toBeLessThan(1);
      expect(send.y).toBeGreaterThan(device.y + device.height);
    } else {
      expect(Math.abs(send.y - device.y)).toBeLessThan(1);
      expect(Math.abs(send.width - device.width)).toBeLessThan(1);
    }
    for (const control of [input, page.locator(".own-code")]) {
      expect(
        await control.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/responsive-${width}-${test.info().project.name}.png`,
      fullPage: true,
    });
  }
});
