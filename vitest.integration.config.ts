import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";
import { testEnv } from "./tests/integration/test-env";

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["tests/integration/**/*.test.ts"],
      globalSetup: ["tests/integration/global-setup.ts"],
      env: testEnv,
    },
  }),
);
