import { expect, type Browser, type Page } from "@playwright/test";
import { test, newDeviceContext } from "./fixtures";
import { readFile } from "node:fs/promises";

async function devices(browser: Browser, relay: false | "udp" | "tcp" = false) {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  if (relay) {
    for (const context of [a, b])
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
                    .filter((url) => url.endsWith(`?transport=${transport}`)),
                }))
                .filter((server) => server.urls.length > 0),
            });
          }
        };
      }, relay);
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
  await expect(receiver.getByTestId("pairing-code")).not.toHaveText(
    "·····-·····",
  );
  const senderName = await sender
    .getByRole("group", { name: "This device", exact: true })
    .getByRole("heading")
    .innerText();
  const receiverName = await receiver
    .getByRole("group", { name: "This device", exact: true })
    .getByRole("heading")
    .innerText();
  const code = await sender.getByTestId("pairing-code").innerText();
  await receiver.getByLabel("Your other device's code").fill(code);
  await receiver.getByRole("button", { name: "Connect", exact: true }).click();
  for (const [page, own, peer] of [
    [sender, senderName, receiverName],
    [receiver, receiverName, senderName],
  ] as const) {
    const connection = page.getByRole("region", { name: "Device connection" });
    await expect(
      connection.getByRole("heading", { name: "Connected", exact: true }),
    ).toBeVisible();
    await expect(
      connection
        .getByRole("group", { name: "This device", exact: true })
        .getByRole("heading", { name: own, exact: true }),
    ).toBeVisible();
    await expect(
      connection
        .getByRole("group", { name: "Other device", exact: true })
        .getByRole("heading", { name: peer, exact: true }),
    ).toBeVisible();
  }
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
  const pickerOpened = sender.waitForEvent("filechooser");
  await sender
    .getByRole("button", { name: "Choose files", exact: true })
    .click();
  const picker = await pickerOpened;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles({ name, mimeType: "application/octet-stream", buffer });
  await expect(receiver.getByText(name, { exact: true })).toBeVisible();
  await expect(
    receiver.getByRole("link", { name: "Download file" }),
  ).toHaveCount(0);
  await receiver.getByRole("button", { name: "Receive file" }).click();
  const save = receiver.getByRole("link", { name: "Download file" });
  await expect(save).toBeVisible();
  const downloadEvent = receiver.waitForEvent("download");
  await save.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(name);
  expect(await readFile((await download.path())!)).toEqual(buffer);
  await expect(
    sender.getByText("Received on their device. Ready for them to save.", {
      exact: false,
    }),
  ).toBeVisible();
}

test("route badges survive reporting gaps but follow confirmed route changes", async ({
  browser,
}) => {
  const p = await devices(browser);
  try {
    await expect(
      p.sender.getByText("Encrypted · Direct", { exact: true }),
    ).toBeVisible();
    await p.sender.evaluate(() => {
      sessionStorage.setItem("mochi-test-route", "relay");
      const icePrototype = window.RTCIceTransport?.prototype;
      if (icePrototype?.getSelectedCandidatePair) {
        icePrototype.getSelectedCandidatePair = () => null;
      }
      RTCPeerConnection.prototype.getStats = async () => {
        const mode = sessionStorage.getItem("mochi-test-route");
        if (mode === "missing") {
          const count =
            Number(sessionStorage.getItem("mochi-test-route-gaps") ?? 0) + 1;
          sessionStorage.setItem("mochi-test-route-gaps", String(count));
          if (count % 2 === 0) throw new Error("Temporary stats failure");
          return new Map();
        }
        return new Map<string, Record<string, unknown>>([
          ["transport", { type: "transport", selectedCandidatePairId: "pair" }],
          [
            "pair",
            {
              type: "candidate-pair",
              state: "succeeded",
              localCandidateId: "local",
              remoteCandidateId: "remote",
            },
          ],
          [
            "local",
            {
              type: "local-candidate",
              candidateType: mode === "relay" ? "relay" : "host",
            },
          ],
          ["remote", { type: "remote-candidate", candidateType: "host" }],
        ]);
      };
    });
    await expect(
      p.sender.getByText("Encrypted · Relayed", { exact: true }),
    ).toBeVisible();
    await p.sender.evaluate(() =>
      sessionStorage.setItem("mochi-test-route", "missing"),
    );
    // Observe several complete polling cycles, including empty reports and rejection.
    await expect
      .poll(() =>
        p.sender.evaluate(() =>
          Number(sessionStorage.getItem("mochi-test-route-gaps")),
        ),
      )
      .toBeGreaterThanOrEqual(3);
    await expect(
      p.sender.getByText("Encrypted · Relayed", { exact: true }),
    ).toBeVisible();
    await expect(
      p.sender.getByText("Up to 20 files · 100 MB total"),
    ).toBeVisible();
    await p.sender.evaluate(() =>
      sessionStorage.setItem("mochi-test-route", "direct"),
    );
    await expect(
      p.sender.getByText("Encrypted · Direct", { exact: true }),
    ).toBeVisible();
    expect(p.errors).toEqual([]);
  } finally {
    await p.close();
  }
});

for (const relay of [false, "udp", "tcp"] as const) {
  test(`transfers exact bytes over ${relay ? `external TURN (${relay})` : "direct WebRTC"}`, async ({
    browser,
  }) => {
    const p = await devices(browser, relay);
    try {
      await expect(
        p.sender.getByText(
          relay ? "Encrypted · Relayed" : "Encrypted · Direct",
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
      await p.sender.getByLabel("Choose files to send").setInputFiles({
        name: "not-this-one.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("no"),
      });
      await expect(
        p.receiver.getByRole("button", { name: "Receive & replace" }),
      ).toBeVisible();
      await expect(
        p.receiver.getByText(
          "Save your previous drop first. Receiving this one replaces its downloads.",
          { exact: true },
        ),
      ).toBeVisible();
      await p.receiver.getByRole("button", { name: "No thanks" }).click();
      const retained = p.receiver.waitForEvent("download");
      await p.receiver.getByRole("link", { name: "Download file" }).click();
      expect(await readFile((await (await retained).path())!)).toEqual(bytes);
      // End the channel explicitly; abrupt tab teardown depends on ICE timeouts.
      await p.sender.getByRole("button", { name: "Start a new drop" }).click();
      await expect(
        p.receiver.getByRole("region", { name: "Device connection" }),
      ).toHaveCount(0);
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
  const third = await newDeviceContext(browser);
  try {
    await p.sender.getByLabel("Choose files to send").setInputFiles({
      name: "no-thanks.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not yet"),
    });
    await p.receiver.getByRole("button", { name: "No thanks" }).click();
    await expect(
      p.sender.getByText("Drop declined", { exact: false }),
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
    page.getByRole("button", { name: "Choose files", exact: true }),
  ).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Connect your devices first" }),
  ).toBeVisible();
  expect(
    (await page.locator(".send-card").boundingBox())!.height,
  ).toBeLessThanOrEqual(90);
  await page.screenshot({
    path: "test-results/mochi-mobile.png",
    fullPage: true,
  });
});
