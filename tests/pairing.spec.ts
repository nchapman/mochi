import { expect } from "@playwright/test";
import { test, newDeviceContext } from "./fixtures";
import { PNG } from "pngjs";
import jsQR from "jsqr";

test("a scanned QR pairs automatically, scrubs the URL, and stays single-use", async ({
  browser,
}) => {
  const hostContext = await newDeviceContext(browser);
  const guestContext = await newDeviceContext(browser);
  const thirdContext = await newDeviceContext(browser);
  try {
    const host = await hostContext.newPage();
    await host.goto("/?unrelated=do-not-share");
    await expect(host.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    const code = (await host.getByTestId("pairing-code").innerText()).replace(
      "-",
      "",
    );
    await host.getByRole("button", { name: "Or scan to connect" }).click();
    const qr = host.getByRole("img", { name: /^Scan to pair with/ });
    const pixels = PNG.sync.read(await qr.screenshot());
    const scanned = jsQR(
      new Uint8ClampedArray(pixels.data),
      pixels.width,
      pixels.height,
    );
    expect(scanned).not.toBeNull();
    const invite = new URL(scanned!.data);
    expect(invite.origin).toBe(new URL(host.url()).origin);
    expect(invite.search).toBe("");
    expect(invite.hash).toBe(`#join=${code}`);
    await expect(host.getByText(/This is a localhost address/)).toBeVisible();
    await host.screenshot({
      path: `test-results/qr-${test.info().project.name}.png`,
      fullPage: true,
    });

    const guest = await guestContext.newPage();
    const requests: string[] = [];
    guest.on("request", (request) => requests.push(request.url()));
    await guest.goto(invite.toString());
    for (const page of [host, guest]) {
      await expect(
        page
          .getByRole("region", { name: "Device connection" })
          .getByRole("heading", { name: "Connected", exact: true }),
      ).toBeVisible();
    }
    expect(new URL(guest.url()).hash).toBe("");
    expect(requests.every((url) => !url.includes(code))).toBe(true);
    await expect(
      host.getByRole("img", { name: /^Scan to pair with/ }),
    ).toHaveCount(0);
    await host.screenshot({
      path: `test-results/connected-${test.info().project.name}.png`,
      fullPage: true,
    });

    // Reusing a consumed link returns to usable manual pairing, without retries.
    const third = await thirdContext.newPage();
    await third.goto(invite.toString());
    await expect(third.getByRole("alert")).toContainText(
      "That code isn't available",
    );
    await expect(third.getByLabel("Your other device's code")).toBeEnabled();
    expect(new URL(third.url()).hash).toBe("");
    await guest.getByRole("button", { name: "Start a new drop" }).click();
    await expect(guest.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    await expect(
      guest.getByRole("region", { name: "Device connection" }),
    ).toHaveCount(0);
    await expect(guest.getByRole("alert")).toHaveCount(0);
  } finally {
    await hostContext.close();
    await guestContext.close();
    await thirdContext.close();
  }
});

test("invalid QR links show an error without disabling manual pairing", async ({
  page,
}) => {
  await page.goto("/#join=not-a-code");
  await expect(page.getByRole("alert")).toContainText(
    "This pairing link isn't valid",
  );
  await expect(page.getByLabel("Your other device's code")).toBeEnabled();
  expect(new URL(page.url()).hash).toBe("");
});

test("connecting stays full and connected mobile details are optional", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    // Pause only the browser's offer API so the real pairing/connecting UI is observable.
    await b.addInitScript(() => {
      // Only the promise-based overload is used by the app (not legacy callbacks).
      const prototype = RTCPeerConnection.prototype as {
        createOffer: (
          options?: RTCOfferOptions,
        ) => Promise<RTCSessionDescriptionInit>;
      };
      const original = prototype.createOffer;
      prototype.createOffer = async function (options?: RTCOfferOptions) {
        await new Promise<void>((resolve) => {
          Object.assign(window, { resumeOffer: resolve });
        });
        return original.call(this, options);
      };
    });
    const host = await a.newPage();
    const guest = await b.newPage();
    await host.goto("/");
    await expect(host.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    const code = (await host.getByTestId("pairing-code").innerText()).replace(
      "-",
      "",
    );
    await guest.setViewportSize({ width: 320, height: 844 });
    await guest.goto(`/#join=${code}`);
    const connection = guest.getByRole("region", { name: "Device connection" });
    await expect(
      connection.getByRole("heading", { name: "Connecting…", exact: true }),
    ).toBeVisible();
    await expect(
      connection
        .getByRole("group", { name: "This device", exact: true })
        .getByRole("heading"),
    ).toBeVisible();
    await expect(
      connection
        .getByRole("group", { name: "Other device", exact: true })
        .getByRole("heading"),
    ).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Choose files", exact: true }),
    ).toBeDisabled();
    await guest.evaluate(() =>
      (window as Window & { resumeOffer?: () => void }).resumeOffer!(),
    );
    await expect(
      guest.getByRole("button", { name: "Choose files", exact: true }),
    ).toBeEnabled();
    for (const width of [320, 390, 700]) {
      await guest.setViewportSize({ width, height: 844 });
      const details = connection.getByRole("button", { name: /Connected to/ });
      const peer = connection
        .getByRole("group", { name: "Other device", exact: true })
        .getByRole("heading");
      if (width <= 650) {
        await expect(details).toHaveAttribute("aria-expanded", "false");
        await expect(peer).not.toBeVisible();
        await details.click();
        await expect(peer).toBeVisible();
        await details.click();
      } else {
        await expect(details).not.toBeVisible();
        await expect(peer).toBeVisible();
      }
      expect(
        await guest.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await guest.screenshot({
        path: `test-results/connected-${width}-${test.info().project.name}.png`,
        fullPage: true,
      });
    }
    await guest.getByRole("button", { name: "Start a new drop" }).click();
    await expect(connection).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "Choose files", exact: true }),
    ).toBeDisabled();
  } finally {
    await a.close();
    await b.close();
  }
});
