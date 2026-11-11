import { test, expect, type Browser, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function devices(browser: Browser, relay = false) {
  const a = await browser.newContext();
  const b = await browser.newContext();
  if (relay) {
    for (const context of [a, b])
      await context.addInitScript(() => {
        const Original = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Original {
          constructor(config?: RTCConfiguration) {
            super({ ...config, iceTransportPolicy: "relay" });
          }
        };
      });
  }
  const sender = await a.newPage();
  const receiver = await b.newPage();
  const errors: string[] = [];
  for (const page of [sender, receiver])
    page.on("pageerror", (error) => errors.push(error.message));
  await Promise.all([sender.goto("/"), receiver.goto("/")]);
  await expect(sender.getByTestId("pairing-code")).not.toHaveText(
    "·····-·····",
  );
  const code = await sender.getByTestId("pairing-code").innerText();
  await receiver.getByLabel("Your other device's code").fill(code);
  await receiver.getByRole("button", { name: "Connect", exact: true }).click();
  for (const page of [sender, receiver])
    await expect(
      page.getByRole("heading", { name: "A lovely connection." }),
    ).toBeVisible();
  return {
    sender,
    receiver,
    errors,
    code,
    close: async () => {
      await a.close();
      await b.close();
    },
  };
}

async function sendAndDownload(
  sender: Page,
  receiver: Page,
  buffer: Buffer,
  name: string,
) {
  await sender
    .getByLabel("Choose a file to send")
    .setInputFiles({ name, mimeType: "application/octet-stream", buffer });
  await expect(receiver.getByText(name, { exact: true })).toBeVisible();
  await expect(
    receiver.getByRole("link", { name: "Download file" }),
  ).toHaveCount(0);
  await receiver.getByRole("button", { name: "Accept file" }).click();
  const save = receiver.getByRole("link", { name: "Download file" });
  await expect(save).toBeVisible();
  const downloadEvent = receiver.waitForEvent("download");
  await save.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(name);
  expect(await readFile((await download.path())!)).toEqual(buffer);
  await expect(
    sender.getByText("Delivered. Happy little landing!", { exact: false }),
  ).toBeVisible();
}

for (const relay of [false, true]) {
  test(`transfers exact bytes over ${relay ? "forced TURN" : "direct WebRTC"}`, async ({
    browser,
  }) => {
    const p = await devices(browser, relay);
    try {
      await expect(
        p.sender.getByText(
          relay ? "Encrypted · TURN relay" : "Encrypted · Direct connection",
          { exact: true },
        ),
      ).toBeVisible();
      const bytes = Buffer.alloc(3 * 1024 * 1024 + 17);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
      await sendAndDownload(
        p.sender,
        p.receiver,
        bytes,
        "a-little-something.bin",
      );
      await p.sender.getByLabel("Choose a file to send").setInputFiles({
        name: "not-this-one.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("no"),
      });
      await expect(
        p.receiver.getByRole("button", { name: "Accept & replace" }),
      ).toBeVisible();
      await p.receiver.getByRole("button", { name: "No thanks" }).click();
      const retained = p.receiver.waitForEvent("download");
      await p.receiver.getByRole("link", { name: "Download file" }).click();
      expect(await readFile((await (await retained).path())!)).toEqual(bytes);
      await p.sender.close();
      await expect(
        p.receiver.getByRole("link", { name: "Download file" }),
      ).toBeVisible();
      expect(p.errors).toEqual([]);
    } finally {
      await p.close();
    }
  });
}

test("declines, transfers an empty file in reverse, and rejects a reused code", async ({
  browser,
}) => {
  const p = await devices(browser);
  const third = await browser.newContext();
  try {
    await p.sender.getByLabel("Choose a file to send").setInputFiles({
      name: "no-thanks.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not yet"),
    });
    await p.receiver.getByRole("button", { name: "No thanks" }).click();
    await expect(
      p.sender.getByText("Not this time — file declined", { exact: false }),
    ).toBeVisible();
    await sendAndDownload(p.receiver, p.sender, Buffer.alloc(0), "empty.txt");
    const page = await third.newPage();
    await page.goto("/");
    await expect(page.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    await page.getByLabel("Your other device's code").fill(p.code);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(
      "That code isn't available",
    );
    expect(p.errors).toEqual([]);
  } finally {
    await p.close();
    await third.close();
  }
});

test("works at a phone-sized viewport without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByTestId("pairing-code")).not.toHaveText("·····-·····");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: "Choose a file", exact: true }),
  ).toBeDisabled();
  await page.screenshot({
    path: "test-results/mochi-mobile.png",
    fullPage: true,
  });
});
