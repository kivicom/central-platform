import { defineConfig, mergeConfig } from "vitest/config";
import integration from "./vitest.integration.config";

export default mergeConfig(defineConfig({}), {
  ...integration,
  test: { ...integration.test, include: ["tests/e2e/**/*.test.ts"] },
});
