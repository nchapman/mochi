import { expect } from "@playwright/test";
import { test } from "./fixtures";

for (const width of [1280, 390, 320]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`code errors stay beside the field at ${width}px in ${colorScheme} mode`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme });
      await page.goto("/");
      const ownCode = page.getByTestId("pairing-code");
      await expect(ownCode).not.toHaveText("·····-·····");
      const input = page.getByLabel("Your other device's code");
      await input.fill(await ownCode.innerText());
      await input.press("Enter");
      const message = "That's your code! Enter the code on your other device.";
      const error = page.getByRole("alert");
      await expect(error).toHaveText(message);
      await expect(input).toHaveAccessibleDescription(message);
      await expect(input).toHaveAttribute("aria-invalid", "true");
      const fieldBox = (await input.boundingBox())!;
      const errorBox = (await error.boundingBox())!;
      const deviceBox = (await page.locator(".device-card").boundingBox())!;
      expect(errorBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height);
      expect(errorBox.y + errorBox.height).toBeLessThan(
        deviceBox.y + deviceBox.height,
      );
      expect(Math.abs(errorBox.x - fieldBox.x)).toBeLessThan(1);
      const buttonBox = (await page
        .getByRole("button", { name: "Connect", exact: true })
        .boundingBox())!;
      if (Math.abs(buttonBox.x - fieldBox.x) < 1) {
        expect(buttonBox.y).toBeGreaterThan(errorBox.y + errorBox.height);
      } else {
        expect(Math.abs(buttonBox.y - fieldBox.y)).toBeLessThan(1);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/code-error-${colorScheme}-${width}-${test.info().project.name}.png`,
        fullPage: true,
      });

      await input.fill("abcde");
      await expect(error).toHaveCount(0);
      await expect(input).not.toHaveAttribute("aria-invalid", "true");
      await expect(input).toHaveAccessibleDescription("");
      await input.fill("IIIII-IIIII");
      await input.press("Enter");
      await expect(input).toHaveAccessibleDescription(
        "Enter all 10 characters from your other device.",
      );
      await expect(error).toHaveCount(1);
    });
  }
}

test("invalid QR invitations point to manual code entry", async ({ page }) => {
  await page.goto("/#join=not-a-code");
  const input = page.getByLabel("Your other device's code");
  await expect(input).toBeEnabled();
  await expect(input).toHaveAccessibleDescription(
    /This pairing link isn't valid/,
  );
  await expect(page.getByRole("alert")).toHaveCount(1);
});

test("unsupported browsers show a general error rather than invalid code feedback", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "RTCPeerConnection", { value: undefined });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toHaveText(
    /Mochi needs HTTPS \(or localhost\) and a browser with WebRTC/,
  );
  await expect(page.locator("#peer-code-error")).toHaveCount(0);
});
