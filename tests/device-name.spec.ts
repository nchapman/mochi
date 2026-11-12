import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { test, newDeviceContext } from "./fixtures";
import { DEVICE_NAME_KEY } from "../web/src/device-name";

const ownName = (page: Page) =>
  page
    .getByRole("group", { name: "This device", exact: true })
    .getByRole("heading");
const otherName = (page: Page) =>
  page
    .getByRole("group", { name: "Other device", exact: true })
    .getByRole("heading");

async function avatarLook(page: Page, device = "This device") {
  return page
    .getByRole("group", { name: device, exact: true })
    .locator(".mochi")
    .evaluate((element) => {
      const body = getComputedStyle(element.querySelector(".mochi-body")!);
      return {
        background: getComputedStyle(element).backgroundColor,
        body: body.backgroundColor,
        tilt: body.transform,
        expression: element.getAttribute("data-expression"),
        decoration: element.getAttribute("data-decoration"),
      };
    });
}

async function ready(page: Page) {
  await expect(page.getByTestId("pairing-code")).not.toHaveText("·····-·····");
}

test("remembers a shuffled name on reload and in new tabs without reusing a code", async ({
  page,
}) => {
  await page.goto("/");
  await ready(page);
  const original = await ownName(page).innerText();
  const code = await page.getByTestId("pairing-code").innerText();
  await expect(
    page.getByText("Remembered in this browser.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Shuffle device name" }).click();
  await expect(ownName(page)).not.toHaveText(original);
  const chosen = await ownName(page).innerText();
  const appearance = await avatarLook(page);
  await expect(page.getByTestId("pairing-code")).toHaveText(code);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), DEVICE_NAME_KEY),
  ).toBe(chosen);
  await page.reload();
  await ready(page);
  await expect(ownName(page)).toHaveText(chosen);
  expect(await avatarLook(page)).toEqual(appearance);
  await expect(page.getByTestId("pairing-code")).not.toHaveText(code);
  const tab = await page.context().newPage();
  await tab.goto("/");
  await ready(tab);
  await expect(ownName(tab)).toHaveText(chosen);
  expect(await avatarLook(tab)).toEqual(appearance);
  await tab.close();
});

test("restores names before QR pairing and keeps live shuffles in sync without disrupting a drop", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    await a.addInitScript(
      (key) => localStorage.setItem(key, "Blissful Chinchilla"),
      DEVICE_NAME_KEY,
    );
    await b.addInitScript(
      (key) => localStorage.setItem(key, "Twinkly Axolotl"),
      DEVICE_NAME_KEY,
    );
    const sender = await a.newPage();
    const receiver = await b.newPage();
    await sender.goto("/");
    await ready(sender);
    await sender.setViewportSize({ width: 320, height: 800 });
    expect(
      await sender.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await sender.screenshot({
      path: `test-results/device-name-idle-${test.info().project.name}.png`,
      fullPage: true,
    });
    const code = (await sender.getByTestId("pairing-code").innerText()).replace(
      "-",
      "",
    );
    await receiver.goto(`/#join=${code}`);
    for (const page of [sender, receiver])
      await expect(
        page.getByRole("button", { name: "Choose files", exact: true }),
      ).toBeEnabled();
    await sender
      .getByRole("button", { name: "Connected to Twinkly Axolotl" })
      .click();
    await expect(ownName(sender)).toHaveText("Blissful Chinchilla");
    await expect(otherName(sender)).toHaveText("Twinkly Axolotl");
    await expect(otherName(receiver)).toHaveText("Blissful Chinchilla");
    await expect(ownName(receiver)).toHaveText("Twinkly Axolotl");
    expect(await avatarLook(sender)).toEqual(
      await avatarLook(receiver, "Other device"),
    );
    expect(await avatarLook(receiver)).toEqual(
      await avatarLook(sender, "Other device"),
    );
    expect(await avatarLook(sender)).not.toEqual(await avatarLook(receiver));
    expect(
      await sender.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await sender.screenshot({
      path: `test-results/device-name-paired-${test.info().project.name}.png`,
      fullPage: true,
    });
    const chooser = sender.waitForEvent("filechooser");
    await sender
      .getByRole("button", { name: "Choose files", exact: true })
      .click();
    await (
      await chooser
    ).setFiles({
      name: "hello.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    });
    await expect(
      receiver.getByRole("button", { name: "Receive file", exact: true }),
    ).toBeVisible();
    await sender.getByRole("button", { name: "Shuffle device name" }).click();
    await expect(ownName(sender)).not.toHaveText("Blissful Chinchilla");
    const chosen = await ownName(sender).innerText();
    await expect(otherName(receiver)).toHaveText(chosen);
    expect(await avatarLook(sender)).toEqual(
      await avatarLook(receiver, "Other device"),
    );
    await expect(
      receiver.getByText(`1 file from ${chosen}`, { exact: true }),
    ).toBeVisible();
    await receiver
      .getByRole("button", { name: "Receive file", exact: true })
      .click();
    const saved = receiver.waitForEvent("download");
    await receiver
      .getByRole("link", { name: "Download file", exact: true })
      .click();
    expect(await readFile((await (await saved).path())!, "utf8")).toBe("hello");
    await sender.getByRole("button", { name: "Start a new drop" }).click();
    await ready(sender);
    await expect(ownName(sender)).toHaveText(chosen);
    await expect(sender.getByTestId("pairing-code")).not.toHaveText(
      code.slice(0, 5) + "-" + code.slice(5),
    );
  } finally {
    await a.close();
    await b.close();
  }
});

test("blocked storage keeps a visit-local name through new drops and does not prevent pairing", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    await a.addInitScript(() =>
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Blocked", "SecurityError");
        },
      }),
    );
    const sender = await a.newPage();
    const receiver = await b.newPage();
    await sender.goto("/");
    await ready(sender);
    await expect(
      sender.getByText("Your name for this visit.", { exact: true }),
    ).toBeVisible();
    await sender.getByRole("button", { name: "Shuffle device name" }).click();
    const chosen = await ownName(sender).innerText();
    const code = (await sender.getByTestId("pairing-code").innerText()).replace(
      "-",
      "",
    );
    await receiver.goto(`/#join=${code}`);
    await expect(
      sender.getByRole("heading", { name: "Connected", exact: true }),
    ).toBeVisible();
    await expect(otherName(receiver)).toHaveText(chosen);
    await sender.getByRole("button", { name: "Start a new drop" }).click();
    await ready(sender);
    await expect(ownName(sender)).toHaveText(chosen);
    await expect(sender.getByRole("alert")).toHaveCount(0);
  } finally {
    await a.close();
    await b.close();
  }
});
