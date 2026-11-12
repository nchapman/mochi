import { expect, type Page } from "@playwright/test";
import { test, newDeviceContext } from "./fixtures";
import type { DiagnosticsSnapshot } from "../web/src/diagnostics";

async function readReport(page: Page): Promise<DiagnosticsSnapshot> {
  return JSON.parse((await page.locator(".nerd-report").textContent())!)
    .connection;
}

for (const relay of [false, "udp", "tcp"] as const) {
  test(`shows and copies ${relay ? `relay ${relay}` : "direct"} diagnostics and keeps them after disconnect`, async ({
    browser,
  }) => {
    const senderContext = await newDeviceContext(browser);
    const receiverContext = await newDeviceContext(browser);
    try {
      if (relay) {
        for (const context of [senderContext, receiverContext]) {
          await context.addInitScript((transport) => {
            const Original = window.RTCPeerConnection;
            window.RTCPeerConnection = class extends Original {
              constructor(config?: RTCConfiguration) {
                super({
                  ...config,
                  iceTransportPolicy: "relay",
                  iceServers: config?.iceServers
                    ?.map((server) => ({
                      ...server,
                      urls: [server.urls]
                        .flat()
                        .filter((url) =>
                          url.endsWith(`?transport=${transport}`),
                        ),
                    }))
                    .filter((server) => server.urls.length),
                });
              }
            };
          }, relay);
        }
      }
      const sender = await senderContext.newPage();
      const receiver = await receiverContext.newPage();
      const errors: string[] = [];
      receiver.on("pageerror", (error) => errors.push(error.message));
      await receiver.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              document.documentElement.dataset.copiedDiagnostics = text;
            },
          },
        });
      });
      await receiver.setViewportSize({
        width: relay === "tcp" ? 1280 : relay ? 390 : 320,
        height: 844,
      });
      await receiver.emulateMedia({
        colorScheme: relay === "udp" ? "dark" : "light",
      });
      await sender.goto("/");
      await expect(sender.getByTestId("pairing-code")).toHaveText(
        /^[A-Z0-9]{5}-[A-Z0-9]{5}$/,
      );
      await receiver.goto(
        `/#join=${(await sender.getByTestId("pairing-code").innerText()).replace("-", "")}`,
      );
      await expect(
        receiver.getByRole("button", { name: "Choose files", exact: true }),
      ).toBeEnabled();
      const trigger = receiver.getByRole("button", { name: "Stats for nerds" });
      await trigger.click();
      const dialog = receiver.getByRole("dialog", { name: "Stats for nerds" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("diagnostic-route")).toContainText(
        relay ? "Relayed connection" : "Direct connection",
      );
      await expect
        .poll(async () =>
          (await readReport(receiver)).pairs.some((pair) => pair.selected),
        )
        .toBe(true);
      const snapshot = await readReport(receiver);
      expect(snapshot.connectionState).toBe("connected");
      expect(snapshot.channelState).toBe("open");
      expect(
        snapshot.candidates.some(
          (candidate) => candidate.address && candidate.port,
        ),
      ).toBe(true);
      if (relay)
        expect(
          snapshot.candidates.some((candidate) => candidate.type === "relay"),
        ).toBe(true);
      await receiver.screenshot({
        path: `test-results/stats-${relay || "direct"}-overview-${test.info().project.name}.png`,
      });
      await dialog.getByText(/^Network candidates \(/).click();
      await dialog.getByText(/^Connection attempts \(/).click();
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await receiver.screenshot({
        path: `test-results/stats-${relay || "direct"}-details-${test.info().project.name}.png`,
      });
      await dialog
        .getByRole("button", { name: "Copy diagnostics", exact: true })
        .click();
      await expect(dialog.getByText("Copied!", { exact: true })).toBeVisible();
      const copied = await receiver
        .locator("html")
        .getAttribute("data-copied-diagnostics");
      const report = JSON.parse(copied!);
      expect(report.connection.route).toBe(relay ? "relay" : "direct");
      expect(
        report.connection.candidates.some(
          (candidate: { address?: string }) => candidate.address,
        ),
      ).toBe(true);
      expect(copied).not.toMatch(
        /"(?:credential|usernameFragment|sdp|password)"/,
      );
      await receiver.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      await expect(receiver.locator("body")).not.toHaveCSS(
        "overflow",
        "hidden",
      );

      // Inspecting stats must not disturb a real transfer or its consent flow.
      await sender.locator('input[type="file"]').setInputFiles({
        name: "diagnostics.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("hello from the nerds"),
      });
      await receiver
        .getByRole("button", { name: "Receive file", exact: true })
        .click();
      await expect(
        receiver.getByRole("link", { name: "Download file", exact: true }),
      ).toBeVisible();
      await expect
        .poll(async () => (await readReport(receiver)).bytesReceived ?? 0)
        .toBeGreaterThan(0);
      await sender.getByRole("button", { name: "Start a new drop" }).click();
      await expect(
        receiver.getByRole("heading", { name: "Connection ended" }),
      ).toBeVisible();
      await trigger.click();
      await expect(dialog.getByText(/Last connection/)).toBeVisible();
      const ended = await readReport(receiver);
      expect(ended.endedAt).toBeGreaterThanOrEqual(ended.startedAt);
      expect(ended.pairs.some((pair) => pair.selected)).toBe(true);
      await receiver.keyboard.press("Escape");
      await receiver
        .getByRole("button", { name: "Get a new code", exact: true })
        .click();
      await expect(receiver.getByTestId("pairing-code")).toHaveText(
        /^[A-Z0-9]{5}-[A-Z0-9]{5}$/,
      );
      await trigger.click();
      expect((await readReport(receiver)).startedAt).toBe(ended.startedAt);
      expect(errors).toEqual([]);
    } finally {
      await senderContext.close();
      await receiverContext.close();
    }
  });
}

test("stats traps focus, restores it, and offers manual copying if clipboard access fails", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    });
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Stats for nerds" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Stats for nerds" });
  await expect(dialog.getByText("Nothing to untangle yet")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Close stats" }),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect(
    // Native dialogs may let Tab reach browser chrome, but never the inert page.
    await dialog.evaluate(
      (element) =>
        document.activeElement === document.body ||
        element.contains(document.activeElement),
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "Copy diagnostics" }).click();
  const manual = dialog.getByRole("textbox", {
    name: "Diagnostic report to copy",
  });
  await expect(manual).toBeVisible();
  const report = JSON.parse(await manual.inputValue());
  expect(report.application).toBe("Mochi");
  expect(report.connection).toBeNull();
  await dialog.getByRole("button", { name: "Close stats" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
});
