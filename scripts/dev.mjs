import { spawn } from "node:child_process";

const build = spawn("npm", ["run", "build"], { stdio: "inherit" });
const status = await new Promise((resolve) => build.on("exit", resolve));
if (status !== 0) process.exit(status ?? 1);

const children = [
  spawn("cargo", ["run", "--", "--origin", "http://127.0.0.1:5173"], {
    stdio: "inherit",
  }),
  spawn("npm", ["run", "dev", "--", "--strictPort"], { stdio: "inherit" }),
];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
for (const child of children) {
  child.on("error", (error) => {
    console.error(error);
    stop(1);
  });
  child.on("exit", (code) => stop(code ?? 0));
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
