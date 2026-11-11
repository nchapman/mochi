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
  webServer: [
    {
      command: "mkdir -p test-results && turnserver -c tests/coturn.conf",
      port: 3479,
      reuseExistingServer: false,
      timeout: 30_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command:
        'npm run build && cargo run -- --bind 127.0.0.1:3100 --origin http://127.0.0.1:3100 --trusted-proxy 127.0.0.1 --stun-url ""',
      env: {
        MOCHI_TURN_URL:
          "turn:127.0.0.1:3479?transport=udp,turn:127.0.0.1:3479?transport=tcp",
        MOCHI_TURN_SECRET: "mochi-browser-tests-only",
      },
      url: "http://127.0.0.1:3100/healthz",
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
