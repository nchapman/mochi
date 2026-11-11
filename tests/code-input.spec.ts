import { expect } from "@playwright/test";
import { test, newDeviceContext } from "./fixtures";

test("formats typed and pasted codes without moving edits to the end", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.getByLabel("Your other device's code");
  await input.pressSequentially("abcde");
  await expect(input).toHaveValue("ABCDE");
  await input.pressSequentially("fghjk");
  await expect(input).toHaveValue("ABCDE-FGHJK");
  await expect(
    page.getByRole("button", { name: "Connect", exact: true }),
  ).toBeEnabled();

  await input.fill(" abcde - fghjk ");
  await expect(input).toHaveValue("ABCDE-FGHJK");
  await input.evaluate((element: HTMLInputElement) =>
    element.setSelectionRange(2, 4),
  );
  await input.pressSequentially("zz");
  await expect(input).toHaveValue("ABZZE-FGHJK");
  expect(
    await input.evaluate((element: HTMLInputElement) => element.selectionStart),
  ).toBe(4);

  await input.fill("ABCDEFGHJKL");
  await expect(input).toHaveValue("ABCDE-FGHJKL");
  await expect(
    page.getByRole("button", { name: "Connect", exact: true }),
  ).toBeDisabled();
  await input.fill("");
  await expect(input).toHaveValue("");
});

test("backspace and forward delete skip the automatic dash", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.getByLabel("Your other device's code");
  await input.fill("ABCDE-FGHJK");
  await input.evaluate((element: HTMLInputElement) =>
    element.setSelectionRange(6, 6),
  );
  await input.press("Backspace");
  await expect(input).toHaveValue("ABCDF-GHJK");
  expect(
    await input.evaluate((element: HTMLInputElement) => element.selectionStart),
  ).toBe(4);
  await input.press("Backspace");
  await expect(input).toHaveValue("ABCFG-HJK");

  await input.fill("ABCDE-FGHJK");
  await input.evaluate((element: HTMLInputElement) =>
    element.setSelectionRange(5, 5),
  );
  await input.press("Delete");
  await expect(input).toHaveValue("ABCDE-GHJK");
  await input.press("Delete");
  await expect(input).toHaveValue("ABCDE-HJK");

  await input.fill("ABCDE-FGHJK");
  await input.evaluate((element: HTMLInputElement) =>
    element.setSelectionRange(3, 8),
  );
  await input.press("Backspace");
  await expect(input).toHaveValue("ABCHJ-K");
});

for (const width of [1280, 430, 390, 320]) {
  test(`the larger code field fits a complete code at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const input = page.getByLabel("Your other device's code");
    await input.fill("ABCDE-FGHJK");
    await expect(input).toHaveCSS("font-size", "16px");
    const field = (await input.boundingBox())!;
    const button = (await page
      .getByRole("button", { name: "Connect", exact: true })
      .boundingBox())!;
    expect(field.height).toBeGreaterThanOrEqual(48);
    expect(
      await input.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    if (Math.abs(button.x - field.x) < 1) {
      expect(button.y).toBeGreaterThan(field.y + field.height);
    } else {
      expect(button.x).toBeGreaterThanOrEqual(field.x + field.width);
      expect(Math.abs(button.y - field.y)).toBeLessThan(1);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/code-input-${width}-${test.info().project.name}.png`,
      fullPage: true,
    });
  });
}

test("an automatically formatted code connects on Enter and clears on a new drop", async ({
  browser,
}) => {
  const a = await newDeviceContext(browser);
  const b = await newDeviceContext(browser);
  try {
    const host = await a.newPage();
    const guest = await b.newPage();
    await host.goto("/");
    await expect(host.getByTestId("pairing-code")).not.toHaveText(
      "·····-·····",
    );
    const code = await host.getByTestId("pairing-code").innerText();
    await guest.goto("/");
    const input = guest.getByLabel("Your other device's code");
    await input.fill(code.replace("-", "").toLowerCase());
    await expect(input).toHaveValue(code);
    await input.press("Enter");
    for (const page of [host, guest])
      await expect(
        page.getByRole("heading", { name: "Connected", exact: true }),
      ).toBeVisible();
    await guest.getByRole("button", { name: "Start a new drop" }).click();
    await expect(input).toHaveValue("");
  } finally {
    await a.close();
    await b.close();
  }
});
