import { expect, type Locator } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import { test, newDeviceContext } from "./fixtures";

async function expectReadable(locator: Locator) {
  const colors = await locator.evaluate((element) => {
    let background = "rgba(0, 0, 0, 0)";
    for (
      let parent: Element | null = element;
      parent;
      parent = parent.parentElement
    ) {
      background = getComputedStyle(parent).backgroundColor;
      if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent")
        break;
    }
    return { foreground: getComputedStyle(element).color, background };
  });
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((value) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const foreground = luminance(colors.foreground);
  const background = luminance(colors.background);
  expect(
    (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05),
    `${locator}: text contrast`,
  ).toBeGreaterThanOrEqual(4.5);
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1280, 800, 320]) {
    test(`${colorScheme} theme keeps the workspace readable at ${width}px`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      await expect(page.getByTestId("pairing-code")).not.toHaveText(
        "·····-·····",
      );
      await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
      await expect(page.getByText("Encrypted", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("region", { name: "How it works" }),
      ).toBeVisible();
      if (colorScheme === "dark") {
        for (const selector of [
          ".header-description",
          ".card-label",
          ".status-pill",
          ".code-label",
          ".code-hint",
          ".identity-text p",
          ".file-limit",
          ".how-steps p",
        ]) {
          for (const element of await page.locator(selector).all())
            await expectReadable(element);
        }
        await expectReadable(page.getByTestId("pairing-code"));
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/theme-${colorScheme}-${width}-${test.info().project.name}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "Or scan to connect" }).click();
      await expect(
        page.getByRole("img", { name: /^Scan to pair with/ }),
      ).toBeVisible();
      if (colorScheme === "dark") {
        await expectReadable(page.locator(".qr-warning"));
        await page.screenshot({
          path: `test-results/theme-dark-qr-${width}-${test.info().project.name}.png`,
          fullPage: true,
        });
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    });
  }
}

test("follows live system theme changes without resetting the device or pairing code", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const code = page.getByTestId("pairing-code");
  await expect(code).not.toHaveText("·····-·····");
  const originalCode = await code.innerText();
  const originalName = await page.locator(".device-name h2").innerText();
  const lightBackground = await page
    .locator("html")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
    const background = await page
      .locator("html")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    if (colorScheme === "dark") expect(background).not.toBe(lightBackground);
    else expect(background).toBe(lightBackground);
    await expect(code).toHaveText(originalCode);
    await expect(page.locator(".device-name h2")).toHaveText(originalName);
  }
});

test("dark QR scanning, consent, downloads, and replacement warnings stay usable", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    const sender = await a.newPage();
    const receiver = await b.newPage();
    for (const page of [sender, receiver])
      await page.emulateMedia({ colorScheme: "dark" });
    await sender.goto("/");
    await expect(sender.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    await sender.getByRole("button", { name: "Or scan to connect" }).click();
    const pixels = PNG.sync.read(
      await sender
        .getByRole("img", { name: /^Scan to pair with/ })
        .screenshot(),
    );
    const scanned = jsQR(
      new Uint8ClampedArray(pixels.data),
      pixels.width,
      pixels.height,
    );
    expect(scanned).not.toBeNull();
    await receiver.goto(scanned!.data);
    for (const page of [sender, receiver])
      await expect(
        page.getByRole("heading", { name: "Connected", exact: true }),
      ).toBeVisible();
    const files = [
      {
        name: "moonlight.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("A little midnight drop."),
      },
      {
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Still soft. Still secure."),
      },
    ];
    await sender.getByLabel("Choose files to send").setInputFiles(files);
    const incoming = receiver.getByRole("region", { name: "Incoming drop" });
    const receive = incoming.getByRole("button", {
      name: "Receive 2 files",
      exact: true,
    });
    await expect(receive).toBeVisible();
    await expectReadable(receive);
    await expectReadable(incoming.getByRole("button", { name: "No thanks" }));
    await expectReadable(incoming.locator(".receive-hint"));
    await receiver.screenshot({
      path: `test-results/theme-dark-offer-${test.info().project.name}.png`,
      fullPage: true,
    });
    await receiver.emulateMedia({ colorScheme: "light" });
    await expect(receive).toBeVisible();
    await receiver.emulateMedia({ colorScheme: "dark" });
    await receive.click();
    const downloadLink = incoming.getByRole("link", {
      name: "Download moonlight.txt",
    });
    await expect(downloadLink).toBeVisible();
    await expectReadable(downloadLink);
    await receiver.screenshot({
      path: `test-results/theme-dark-received-${test.info().project.name}.png`,
      fullPage: true,
    });
    const downloadEvent = receiver.waitForEvent("download");
    await downloadLink.click();
    const download = await downloadEvent;
    expect(await readFile((await download.path())!)).toEqual(files[0].buffer);
    await sender.getByLabel("Choose files to send").setInputFiles(files);
    await expect(
      receiver.getByRole("button", { name: "Receive & replace" }),
    ).toBeVisible();
    await expectReadable(receiver.locator(".replacement-warning"));
    await receiver.getByRole("button", { name: "No thanks" }).click();
    await sender.getByRole("button", { name: "Start a new drop" }).click();
    await expect(
      receiver.getByRole("heading", { name: "Connection ended" }),
    ).toBeVisible();
    await expectReadable(receiver.locator(".status-pill.offline"));
    await receiver.screenshot({
      path: `test-results/theme-dark-disconnected-${test.info().project.name}.png`,
      fullPage: true,
    });
  } finally {
    await a.close();
    await b.close();
  }
});
