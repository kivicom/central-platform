import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  // Потрібно для forbidden() (403).
  experimental: { authInterrupts: true },
};

export default config;
