import { expect, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { test, newDeviceContext } from "./fixtures";

async function pair(a: BrowserContext, b: BrowserContext) {
  const sender = await a.newPage();
  const receiver = await b.newPage();
  await sender.goto("/");
  await expect(sender.getByTestId("pairing-code")).not.toHaveText(
    "·····-·····",
  );
  const code = (await sender.getByTestId("pairing-code").innerText()).replace(
    "-",
    "",
  );
  await receiver.goto(`/#join=${code}`);
  for (const page of [sender, receiver])
    await expect(
      page.getByRole("heading", { name: "Connected", exact: true }),
    ).toBeVisible();
  return { sender, receiver };
}

async function choose(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  const event = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose files", exact: true }).click();
  const picker = await event;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles(files);
}

for (const relay of [false, true]) {
  test(`reviews a file stack and saves individual files or a ZIP over ${relay ? "TURN" : "direct WebRTC"}`, async ({
    browser,
  }) => {
    const a = await newDeviceContext(browser);
    const b = await newDeviceContext(browser);
    try {
      if (relay)
        for (const context of [a, b])
          await context.addInitScript(() => {
            const Original = RTCPeerConnection;
            window.RTCPeerConnection = class extends Original {
              constructor(config?: RTCConfiguration) {
                super({ ...config, iceTransportPolicy: "relay" });
              }
            };
          });
      const { sender, receiver } = await pair(a, b);
      const errors: string[] = [];
      receiver.on("pageerror", (error) => errors.push(error.message));
      await expect(
        receiver.getByText(
          relay ? "Encrypted · TURN relay" : "Encrypted · Direct connection",
          { exact: true },
        ),
      ).toBeVisible();
      const files = [
        {
          name: "notes.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("first note"),
        },
        {
          name: "notes.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("different note"),
        },
        { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
        {
          name: "photo.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(1024 * 1024 + 7, 42),
        },
        {
          name: "你好.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Hello, mochi!"),
        },
      ];
      await choose(sender, files);
      const incoming = receiver.getByRole("region", { name: "Incoming drop" });
      await expect(incoming.getByRole("listitem")).toHaveCount(files.length);
      await expect(
        incoming.getByText("Nothing downloads automatically.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(incoming.getByRole("link")).toHaveCount(0);
      await incoming.getByRole("button", { name: "No thanks" }).click();
      await expect(
        sender.getByText("Drop declined", { exact: true }),
      ).toBeVisible();
      // Selecting the same files again must still fire the input's change event.
      await choose(sender, files);
      await expect(
        incoming.getByRole("button", { name: "Receive 5 files" }),
      ).toBeVisible();
      await receiver.setViewportSize({ width: 390, height: 844 });
      expect(
        await receiver.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await receiver.screenshot({
        path: `test-results/file-stack-offer-${test.info().project.name}-${relay}.png`,
        fullPage: true,
      });
      await incoming.getByRole("button", { name: "Receive 5 files" }).click();
      const archiveLink = incoming.getByRole("link", {
        name: "Download all (.zip)",
        exact: true,
      });
      await expect(archiveLink).toBeVisible();
      const archiveName = await archiveLink.getAttribute("download");
      expect(archiveName).toMatch(
        /^mochi-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.zip$/,
      );
      for (const [index, file] of files.entries()) {
        const links = incoming.getByRole("link", {
          name: `Download ${file.name}`,
          exact: true,
        });
        const event = receiver.waitForEvent("download");
        await links.nth(index === 1 ? 1 : 0).click();
        const download = await event;
        expect(download.suggestedFilename()).toBe(file.name);
        expect(await readFile((await download.path())!)).toEqual(file.buffer);
      }
      // A completed drop and its archive survive the sender leaving.
      const archiveUrl = await archiveLink.getAttribute("href");
      await sender.getByRole("button", { name: "Start a new drop" }).click();
      await expect(
        receiver.getByRole("region", { name: "Device connection" }),
      ).toHaveCount(0);
      await expect(archiveLink).toHaveAttribute("href", archiveUrl!);
      await expect(archiveLink).toHaveAttribute("download", archiveName!);
      const zipped = receiver.waitForEvent("download");
      await archiveLink.click();
      const download = await zipped;
      expect(download.suggestedFilename()).toBe(archiveName);
      const extracted = unzipSync(await readFile((await download.path())!));
      const names = [
        "notes.txt",
        "notes (2).txt",
        "empty.txt",
        "photo.bin",
        "你好.txt",
      ];
      expect(Object.keys(extracted)).toEqual(names);
      for (const [index, name] of names.entries())
        expect(Buffer.from(extracted[name])).toEqual(files[index].buffer);
      await receiver.screenshot({
        path: `test-results/file-stack-ready-${test.info().project.name}-${relay}.png`,
        fullPage: true,
      });
      expect(errors).toEqual([]);
    } finally {
      await a.close();
      await b.close();
    }
  });
}

test("a large selection is rejected without offering a partial stack", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    const { sender, receiver } = await pair(a, b);
    await choose(
      sender,
      Array.from({ length: 21 }, (_, index) => ({
        name: `${index}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.alloc(0),
      })),
    );
    await expect(sender.getByRole("alert")).toContainText("20 files");
    await expect(
      receiver.getByRole("region", { name: "Incoming drop" }),
    ).toHaveCount(0);
    await expect(
      sender.getByRole("button", { name: "Choose files", exact: true }),
    ).toBeEnabled();
  } finally {
    await a.close();
    await b.close();
  }
});
