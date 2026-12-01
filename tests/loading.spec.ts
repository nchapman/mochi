import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { DEVICE_NAME_KEY } from "../web/src/device-name";

for (const width of [320, 800, 1280]) {
  for (const storage of ["fresh", "remembered", "blocked"] as const) {
    test(`initial layout stays fixed at ${width}px with ${storage} storage`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(
        ({ key, storage }) => {
          if (storage === "remembered")
            localStorage.setItem(key, "Blissful Chinchilla");
          if (storage === "blocked") {
            Object.defineProperty(Storage.prototype, "getItem", {
              value: () => {
                throw new Error("Storage blocked");
              },
            });
            Object.defineProperty(Storage.prototype, "setItem", {
              value: () => {
                throw new Error("Storage blocked");
              },
            });
          }
        },
        { key: DEVICE_NAME_KEY, storage },
      );
      const pending: (() => void)[] = [];
      await page.routeWebSocket("/ws", (socket) => {
        const server = socket.connectToServer();
        server.onMessage((message) => {
          if (JSON.parse(message.toString()).type === "welcome") {
            pending.push(() => socket.send(message));
          } else socket.send(message);
        });
      });
      await page.goto("/");
      await expect.poll(() => pending.length).toBeGreaterThan(0);
      await expect(page.getByTestId("pairing-code")).toHaveText("·····-·····");
      await expect(
        page.getByRole("img", { name: "Loading QR code" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Share pairing link" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Shuffle device name" }),
      ).toBeDisabled();
      await expect(page.getByLabel("Your other device's code")).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Connect", exact: true }),
      ).toBeDisabled();
      await expect(page.locator(".pairing-invite")).toHaveCount(1);
      const name = await page.locator(".identity-text h2").innerText();
      const boxes = () =>
        page
          .locator(
            ".site-header, .device-card, .send-card, .device-card > .card-label, .device-identity, .identity-text h2, .identity-text p, .pairing-invite, .qr-stage, .code-label, .code-label span:last-child, .own-code, .own-code code, .share-button, .or-divider, .join-row, footer",
          )
          .evaluateAll((elements) =>
            elements.map((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return {
                element: element.className || element.tagName,
                box: [x, y, width, height],
              };
            }),
          );
      const pillAnchor = () =>
        page
          .locator(".device-card > .card-label > .status-pill")
          .evaluate((element) => {
            const { right, y, height } = element.getBoundingClientRect();
            return [right, y, height];
          });
      const before = await boxes();
      const pillBefore = await pillAnchor();
      for (const send of pending) send();
      await expect(page.getByTestId("pairing-code")).toHaveText(
        /^[A-Z0-9]{5}-[A-Z0-9]{5}$/,
      );
      await expect(
        page.getByRole("img", { name: `Scan to pair with ${name}` }),
      ).toBeVisible();
      await expect(page.getByLabel("Your other device's code")).toBeEnabled();
      await expect(
        page.getByRole("button", { name: "Share pairing link" }),
      ).toBeEnabled();
      await expect(page.locator(".identity-text h2")).toHaveText(name);
      const after = await boxes();
      const pillAfter = await pillAnchor();
      expect(after.length).toBe(before.length);
      for (let i = 0; i < before.length; i++) {
        for (let dimension = 0; dimension < 4; dimension++) {
          expect(
            Math.abs(after[i].box[dimension] - before[i].box[dimension]),
            `${before[i].element} dimension ${dimension}`,
          ).toBeLessThanOrEqual(0.5);
        }
      }
      for (let dimension = 0; dimension < 3; dimension++) {
        expect(
          Math.abs(pillAfter[dimension] - pillBefore[dimension]),
          `status-pill anchor dimension ${dimension}`,
        ).toBeLessThanOrEqual(0.5);
      }
    });
  }
}
