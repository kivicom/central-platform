import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  // Скрипт і runbook читаються з диска route-ом bundle.
  outputFileTracingIncludes: { "/instances/*/bundle": ["./deploy/*"] },
  // Потрібно для forbidden() (403).
  experimental: { authInterrupts: true },
};

export default config;
