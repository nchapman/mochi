import { expect } from "@playwright/test";
import { test, newDeviceContext } from "./fixtures";

for (const state of ["expired", "disconnected"] as const) {
  test(`${state} uses a status illustration and a separate working recovery button`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    let expire: (() => void) | undefined;
    if (state === "expired") {
      await page.routeWebSocket("/ws", (socket) => {
        socket.connectToServer();
        expire = () => socket.send(JSON.stringify({ type: "expired" }));
      });
    }
    await page.goto("/");
    await expect(page.getByTestId("pairing-code")).toHaveText(
      /^[A-Z0-9]{5}-[A-Z0-9]{5}$/,
    );
    const oldCode = await page.getByTestId("pairing-code").innerText();
    const peerContext = await newDeviceContext(browser);
    try {
      if (state === "expired") {
        expire!();
      } else {
        const peer = await peerContext.newPage();
        await peer.goto(`/#join=${oldCode.replace("-", "")}`);
        await expect(
          peer.getByRole("button", { name: "Choose files", exact: true }),
        ).toBeEnabled();
        await peer.getByRole("button", { name: "Start a new drop" }).click();
      }
      await expect(
        page.getByRole("heading", {
          name: state === "expired" ? "Code expired" : "Connection ended",
        }),
      ).toBeVisible();
      const illustration = page.locator(".paired-icon.ended");
      // A reload glyph implies a tappable action; the status illustration must not use one.
      await expect(illustration.locator(".lucide-rotate-ccw")).toHaveCount(0, {
        timeout: 1000,
      });
      await expect(illustration.locator("svg")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      const recover = page.getByRole("button", {
        name: "Get a new code",
        exact: true,
      });
      await expect(recover).toBeEnabled();
      await page.screenshot({
        path: `test-results/ended-${state}-${test.info().project.name}.png`,
        fullPage: true,
      });
      await recover.click();
      await expect(page.getByTestId("pairing-code")).toHaveText(
        /^[A-Z0-9]{5}-[A-Z0-9]{5}$/,
      );
      await expect(page.getByTestId("pairing-code")).not.toHaveText(oldCode);
      await expect(illustration).toHaveCount(0);
    } finally {
      await peerContext.close();
    }
  });
}
