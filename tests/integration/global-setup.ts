import { execFileSync } from "node:child_process";
import type { TestProject } from "vitest/node";

export default function setup(project: TestProject) {
  // deploy створює нову порожню базу й накатує всі міграції. Нічого не стирає.
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, ...project.config.env },
    stdio: "pipe",
  });
}
