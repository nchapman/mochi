import { expect } from "@playwright/test";
import { test } from "./fixtures";

for (const width of [1280, 800, 390, 320]) {
  test(`shows the encryption badge and three how-it-works cards at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    const header = page.getByRole("banner");
    const description = header.getByText(
      "Instantly send files between devices. No app required.",
      { exact: true },
    );
    await expect(description).toBeVisible();
    for (const sentence of [
      "Instantly send files between devices.",
      "No app required.",
    ]) {
      await expect(description.getByText(sentence, { exact: true })).toHaveCSS(
        "display",
        width <= 650 ? "block" : "inline",
      );
    }
    const logoBox = (await header
      .getByRole("link", { name: "Mochi home" })
      .boundingBox())!;
    const descriptionBox = (await description.boundingBox())!;
    expect(descriptionBox.x).toBeGreaterThan(logoBox.x + logoBox.width);
    const headerBox = (await header.boundingBox())!;
    await expect(
      page.getByText("Scan or share to connect", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Your other device's code")).toBeVisible();
    await expect(
      page.getByText("Remembered in this browser.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".send-card").getByText("Up to 20 files", { exact: false }),
    ).toContainText("250 MB total");
    const encrypted = page.locator(".send-card .status-pill");
    await expect(encrypted).toHaveText("Encrypted");
    await expect(encrypted).toBeVisible();
    await expect(encrypted.locator("svg")).toHaveCount(1);
    const privacy = page
      .getByRole("region", { name: "How it works", exact: true })
      .getByText("never stored on our server.", { exact: false });
    await expect(privacy).toHaveCount(1);
    await expect(privacy).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Connect your devices first" }),
    ).toBeVisible();
    const choose = page.getByRole("button", {
      name: "Choose files",
      exact: true,
    });
    if (width <= 650) {
      await expect(choose).toBeHidden();
    } else {
      await expect(choose).toBeDisabled();
    }
    const help = page.getByRole("region", {
      name: "How it works",
      exact: true,
    });
    const cards = help.getByRole("listitem");
    await expect(help).toBeVisible();
    await expect(cards).toHaveCount(3);
    await expect(help.getByRole("heading")).toHaveText([
      "Connect your devices",
      "Send securely",
      "Receive & save",
    ]);
    await expect(help).toContainText(
      "Receive files, then save individually or as a ZIP.",
    );
    await expect(help).toContainText(
      "Keep the receiving page open until saved.",
    );
    await expect(help).toContainText("Encrypted even through a relay");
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
      expect(sendCard.height).toBeLessThanOrEqual(90);
    }
    const helpBox = (await help.boundingBox())!;
    expect(helpBox.y).toBeGreaterThan(
      Math.max(deviceCard.y + deviceCard.height, sendCard.y + sendCard.height),
    );
    expect(
      await help.evaluate((element) =>
        parseFloat(getComputedStyle(element).borderTopWidth),
      ),
    ).toBeGreaterThan(0);
    const firstHelp = (await cards.nth(0).boundingBox())!;
    const secondHelp = (await cards.nth(1).boundingBox())!;
    if (width > 650) {
      expect(Math.abs(firstHelp.y - secondHelp.y)).toBeLessThan(1);
      expect(secondHelp.x).toBeGreaterThan(firstHelp.x + firstHelp.width);
    } else {
      expect(secondHelp.y).toBeGreaterThan(firstHelp.y + firstHelp.height);
    }
    await page.screenshot({
      path: `test-results/copy-${width}-${test.info().project.name}.png`,
      fullPage: true,
    });
  });
}
