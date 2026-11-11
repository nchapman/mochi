import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command:
      'npm run build && cargo run -- --bind 127.0.0.1:3100 --trusted-proxy 127.0.0.1 --stun-url "" --turn-public-ip 127.0.0.1 --turn-port 3479 --turn-min-port 49300 --turn-max-port 49399 --turn-allow-private-peers',
    url: "http://127.0.0.1:3100/healthz",
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
