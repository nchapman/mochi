import { test as base, type Browser } from "@playwright/test";

let nextDevice = 1;

// The test server trusts only its loopback proxy. Give independent browser
// devices independent quota identities without weakening production limits.
function deviceHeaders() {
  return {
    "X-Forwarded-For": `198.18.${base.info().workerIndex}.${nextDevice++}`,
  };
}

export const test = base.extend({
  extraHTTPHeaders: async ({}, use) => {
    await use(deviceHeaders());
  },
});

export function newDeviceContext(browser: Browser) {
  return browser.newContext({ extraHTTPHeaders: deviceHeaders() });
}
