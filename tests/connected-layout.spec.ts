import { expect, type Locator } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { DEVICE_NAME_KEY } from "../web/src/device-name";
import { test, newDeviceContext } from "./fixtures";

async function expectBefore(first: Locator, second: Locator) {
  const firstBox = (await first.boundingBox())!;
  const secondBox = (await second.boundingBox())!;
  expect(firstBox.y + firstBox.height).toBeLessThanOrEqual(secondBox.y);
}

for (const width of [320, 390, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    test(`puts received files first with optional connection details at ${width}px in ${theme} mode`, async ({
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
        await receiver.emulateMedia({ colorScheme: theme });
        await receiver.setViewportSize({ width, height: 844 });
        await sender.goto("/");
        await expect(sender.getByTestId("pairing-code")).not.toHaveText(
          "·····-·····",
        );
        const code = (
          await sender.getByTestId("pairing-code").innerText()
        ).replace("-", "");
        await receiver.goto(`/#join=${code}`);
        await expect(
          receiver.getByRole("button", { name: "Choose files", exact: true }),
        ).toBeEnabled();
        const details = receiver.getByRole("button", {
          name: "Connected to Blissful Chinchilla",
        });
        const peer = receiver.getByRole("group", {
          name: "Other device",
          exact: true,
        });
        if (width <= 650) {
          await expect(details).toHaveAttribute("aria-expanded", "false");
          await expect(peer).not.toBeVisible();
          expect(
            (await receiver.locator(".device-card").boundingBox())!.height,
          ).toBeLessThanOrEqual(90);
        } else {
          await expect(details).not.toBeVisible();
          await expect(peer).toBeVisible();
        }
        const files = [
          {
            name: "hello.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("Hello from your other device!"),
          },
          {
            name: "notes.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("A little file drop."),
          },
        ];
        const scrollBefore = await receiver.evaluate(() => window.scrollY);
        await sender.getByLabel("Choose files to send").setInputFiles(files);
        const incoming = receiver.getByRole("region", {
          name: "Incoming drop",
          exact: true,
        });
        const receive = incoming.getByRole("button", {
          name: "Receive 2 files",
          exact: true,
        });
        await expect(receive).toBeInViewport({ ratio: 1 });
        expect(await receiver.evaluate(() => window.scrollY)).toBe(
          scrollBefore,
        );
        const dropZone = receiver.locator(".drop-zone");
        await expectBefore(incoming, dropZone);
        expect(
          await incoming.evaluate(
            (element) =>
              !!(
                element.compareDocumentPosition(
                  document.querySelector(".drop-zone")!,
                ) & Node.DOCUMENT_POSITION_FOLLOWING
              ),
          ),
        ).toBe(true);
        await receiver.screenshot({
          path: `test-results/incoming-${width}-${theme}-offered-${test.info().project.name}.png`,
          fullPage: true,
        });
        await receive.click();
        const zip = incoming.getByRole("link", { name: "Download all (.zip)" });
        await expect(zip).toBeVisible();
        await expect(zip).toBeInViewport({ ratio: 1 });
        await expectBefore(incoming, dropZone);
        const downloadEvent = receiver.waitForEvent("download");
        await zip.click();
        const downloaded = await downloadEvent;
        const contents = unzipSync(await readFile((await downloaded.path())!));
        for (const file of files)
          expect(Buffer.from(contents[file.name])).toEqual(file.buffer);
        await receiver.screenshot({
          path: `test-results/incoming-${width}-${theme}-ready-${test.info().project.name}.png`,
          fullPage: true,
        });

        // A pending send never takes precedence over received files or a new incoming offer.
        await receiver.getByLabel("Choose files to send").setInputFiles({
          name: "reply.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Thanks!"),
        });
        const outgoing = receiver.getByRole("region", {
          name: "Outgoing drop",
          exact: true,
        });
        await expect(outgoing).toBeVisible();
        await expectBefore(incoming, outgoing);
        await expectBefore(outgoing, dropZone);
        const savedZipUrl = await zip.getAttribute("href");
        await sender.getByLabel("Choose files to send").setInputFiles({
          name: "another.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("One more"),
        });
        const newOffer = receiver
          .getByRole("region", { name: "Incoming drop", exact: true })
          .filter({
            has: receiver.getByRole("button", { name: "Receive & replace" }),
          });
        const previous = receiver
          .getByRole("region", { name: "Incoming drop", exact: true })
          .filter({
            has: receiver.getByRole("link", { name: "Download all (.zip)" }),
          });
        await expect(newOffer).toBeVisible();
        await expectBefore(newOffer, previous);
        await expectBefore(previous, outgoing);
        await expect(
          previous.getByRole("link", { name: "Download all (.zip)" }),
        ).toHaveAttribute("href", savedZipUrl!);
        await newOffer.getByRole("button", { name: "No thanks" }).click();
        await expect(
          previous.getByRole("link", { name: "Download all (.zip)" }),
        ).toHaveAttribute("href", savedZipUrl!);

        if (width <= 650) {
          await details.focus();
          await receiver.keyboard.press("Enter");
          await expect(details).toHaveAttribute("aria-expanded", "true");
          await expect(peer).toBeVisible();
          await expect(
            receiver.getByRole("button", { name: "Start a new drop" }),
          ).toBeVisible();
          await receiver.screenshot({
            path: `test-results/connection-${width}-${theme}-expanded-${test.info().project.name}.png`,
            fullPage: true,
          });
          await receiver.keyboard.press("Space");
          await expect(peer).not.toBeVisible();
          await expect(details).toBeFocused();
          await receiver.setViewportSize({ width: 1280, height: 844 });
          await expect(peer).toBeVisible();
          await receiver.setViewportSize({ width, height: 844 });
          await expect(peer).not.toBeVisible();
          await details.click();
        }
        expect(
          await receiver.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await receiver
          .getByRole("button", { name: "Start a new drop" })
          .click();
        await expect(receiver.getByTestId("pairing-code")).toBeVisible();
        const choose = receiver.getByRole("button", {
          name: "Choose files",
          exact: true,
        });
        if (width <= 650) {
          await expect(choose).toBeHidden();
          expect(
            (await receiver.locator(".send-card").boundingBox())!.height,
          ).toBeLessThanOrEqual(90);
        } else {
          await expect(choose).toBeDisabled();
        }
      } finally {
        await a.close();
        await b.close();
      }
    });
  }
}
