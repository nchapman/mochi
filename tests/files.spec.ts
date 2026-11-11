import { expect, type BrowserContext, type Page } from "@playwright/test";
import {
  mkdtemp,
  open,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  files: string[] | { name: string; mimeType: string; buffer: Buffer }[],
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
          relay ? "Encrypted · Relayed" : "Encrypted · Direct",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        sender.getByText(`Up to 20 files · ${relay ? 100 : 250} MB total`),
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

async function fileHash(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

test("a 250 MB direct drop saves exact bytes and prepares its ZIP automatically", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const directory = await mkdtemp(join(tmpdir(), "mochi-large-drop-"));
  let a: BrowserContext | undefined;
  let b: BrowserContext | undefined;
  try {
    a = await newDeviceContext(browser);
    b = await newDeviceContext(browser);
    const note = Buffer.from("A large direct drop.");
    const largePath = join(directory, "large.bin");
    const notePath = join(directory, "note.txt");
    const size = 250 * 1024 * 1024 - note.length;
    const file = await open(largePath, "w");
    try {
      await file.truncate(size);
      await file.write(Buffer.from("start"), 0, 5, 0);
      await file.write(Buffer.from("end"), 0, 3, size - 3);
    } finally {
      await file.close();
    }
    await writeFile(notePath, note);
    const expectedHash = await fileHash(largePath);
    await b.addInitScript(() => {
      const icePrototype = window.RTCIceTransport?.prototype;
      const selectedPair = icePrototype?.getSelectedCandidatePair;
      if (selectedPair) {
        icePrototype.getSelectedCandidatePair = function () {
          return sessionStorage.getItem("mochi-test-hide-stats")
            ? null
            : selectedPair.call(this);
        };
      }
      const getStats = RTCPeerConnection.prototype.getStats;
      RTCPeerConnection.prototype.getStats = function (selector) {
        if (sessionStorage.getItem("mochi-test-hide-stats"))
          return Promise.resolve(new Map());
        return getStats.call(this, selector);
      };
    });
    const { sender, receiver } = await pair(a, b);
    await expect(
      sender.getByText("Up to 20 files · 250 MB total"),
    ).toBeVisible();
    await choose(sender, [largePath, notePath]);
    const incoming = receiver.getByRole("region", { name: "Incoming drop" });
    await receiver.evaluate(() =>
      sessionStorage.setItem("mochi-test-hide-stats", "1"),
    );
    await incoming
      .getByRole("button", { name: "Receive 2 files", exact: true })
      .click();
    await expect(receiver.getByRole("alert")).toContainText("100 MB in total");
    await expect(incoming.getByRole("link")).toHaveCount(0);
    await receiver.evaluate(() =>
      sessionStorage.removeItem("mochi-test-hide-stats"),
    );
    await incoming
      .getByRole("button", { name: "Receive 2 files", exact: true })
      .click();
    const individual = incoming.getByRole("link", {
      name: "Download large.bin",
      exact: true,
    });
    await expect(individual).toBeVisible({ timeout: 120_000 });
    const saved = receiver.waitForEvent("download");
    await individual.click();
    expect(await fileHash((await (await saved).path())!)).toBe(expectedHash);
    const archive = incoming.getByRole("link", {
      name: "Download all (.zip)",
      exact: true,
    });
    await expect(archive).toBeVisible({ timeout: 30_000 });
    const zipped = receiver.waitForEvent("download");
    await archive.click();
    const entries = unzipSync(await readFile((await (await zipped).path())!));
    expect(Object.keys(entries)).toEqual(["large.bin", "note.txt"]);
    expect(entries["large.bin"].byteLength).toBe(size);
    expect(
      createHash("sha256").update(entries["large.bin"]).digest("hex"),
    ).toBe(expectedHash);
    expect(Buffer.from(entries["note.txt"])).toEqual(note);
  } finally {
    await a?.close();
    await b?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const relay of [false, true]) {
  test(`${relay ? "relayed" : "direct"} size limits reject oversized drops before sending`, async ({
    browser,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), "mochi-limit-"));
    let a: BrowserContext | undefined;
    let b: BrowserContext | undefined;
    try {
      a = await newDeviceContext(browser);
      b = await newDeviceContext(browser);
      for (const context of [a, b])
        await context.addInitScript((forceRelay) => {
          if (!forceRelay) sessionStorage.setItem("mochi-test-hide-stats", "1");
          const icePrototype = window.RTCIceTransport?.prototype;
          const selectedPair = icePrototype?.getSelectedCandidatePair;
          if (selectedPair) {
            icePrototype.getSelectedCandidatePair = function () {
              return sessionStorage.getItem("mochi-test-hide-stats")
                ? null
                : selectedPair.call(this);
            };
          }
          const Original = RTCPeerConnection;
          window.RTCPeerConnection = class extends Original {
            constructor(config?: RTCConfiguration) {
              super(
                forceRelay
                  ? { ...config, iceTransportPolicy: "relay" }
                  : config,
              );
            }
            override getStats(
              selector?: MediaStreamTrack | null,
            ): Promise<RTCStatsReport> {
              const override = sessionStorage.getItem("mochi-test-hide-stats");
              if (override === "stall") return new Promise(() => {});
              if (override) return Promise.resolve(new Map());
              return super.getStats(selector);
            }
          };
        }, relay);
      const { sender, receiver } = await pair(a, b);
      const limit = relay ? 100 : 250;
      if (!relay) {
        await expect(
          sender.getByText("Up to 20 files · 100 MB total"),
        ).toBeVisible();
        // Initial stats may lag the open data channel. The label must recover
        // without requiring a file action to trigger another sample.
        for (const page of [sender, receiver])
          await page.evaluate(() =>
            sessionStorage.removeItem("mochi-test-hide-stats"),
          );
      }
      await expect(
        sender.getByText(`Up to 20 files · ${limit} MB total`),
      ).toBeVisible();
      const path = join(directory, "too-large.bin");
      await writeFile(path, "");
      await truncate(path, limit * 1024 * 1024 + 1);
      await choose(sender, [path]);
      await expect(sender.getByRole("alert")).toContainText(
        `${limit} MB in total`,
      );
      await expect(
        receiver.getByRole("region", { name: "Incoming drop" }),
      ).toHaveCount(0);
      if (!relay) {
        await expect(
          sender.getByText("Encrypted · Direct", { exact: true }),
        ).toBeVisible();
        // A stale Direct label must not authorize a large drop or hang the UI if stats stall.
        await sender.evaluate(() =>
          sessionStorage.setItem("mochi-test-hide-stats", "stall"),
        );
        await truncate(path, 100 * 1024 * 1024 + 1);
        await choose(sender, [path]);
        await expect(sender.getByRole("alert")).toContainText(
          "100 MB in total",
        );
        await expect(
          sender.getByText("Up to 20 files · 100 MB total"),
        ).toBeVisible();
        // Missing observations aren't evidence that a connected route changed.
        await expect(
          sender.getByText("Encrypted · Direct", { exact: true }),
        ).toBeVisible();
        await expect(
          receiver.getByRole("region", { name: "Incoming drop" }),
        ).toHaveCount(0);
      }
    } finally {
      await a?.close();
      await b?.close();
      await rm(directory, { recursive: true, force: true });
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
