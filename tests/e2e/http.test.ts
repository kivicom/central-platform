import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Потребує зібраного застосунку (npm run build).
const PORT = 3217;
const base = `http://localhost:${PORT}`;
let server: ChildProcess;
let logs = "";

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers, redirect: "manual" });

beforeAll(async () => {
  // DATABASE_URL і секрет уже в process.env з конфігурації vitest.
  server = spawn("node", [".next/standalone/server.js"], {
    env: { ...process.env, PORT: String(PORT), HOSTNAME: "127.0.0.1", BETTER_AUTH_URL: base, NODE_ENV: "production" },
  });
  server.stdout?.on("data", (d) => (logs += d));
  server.stderr?.on("data", (d) => (logs += d));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await get("/api/health")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Сервер не піднявся:\n${logs}`);
});
afterAll(() => void server.kill());

describe("HTTP без авторизації", () => {
  it.each(["/", "/dashboard", "/audit", "/products", "/products/new", "/products/x", "/plans", "/plans/new", "/plans/x", "/plans/x/draft", "/plans/x/versions/1", "/customers", "/customers/new", "/customers/x", "/instances", "/instances/new", "/instances/x", "/subscriptions", "/subscriptions/new", "/subscriptions/x", "/invoices", "/invoices/x", "/payments", "/notifications", "/account", "/setup-mfa"])("%s веде на login", async (path) => {
    for (const cookie of ["", "better-auth.session_token=forged.forged"]) {
      const response = await get(path, { cookie });
      const body = await response.text();
      // Next віддає redirect або статусом, або (при streaming) усередині HTML.
      expect(response.headers.get("location") ?? body).toContain("/login");
      expect(body).not.toContain("Записів:");
      expect(body).not.toContain("Активні сесії");
    }
  });

  it("security headers виставлені", async () => {
    const response = await get("/login");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("content-security-policy")).toContain("'nonce-");
    expect(response.headers.get("strict-transport-security")).toBeTruthy();
    expect(response.headers.get("x-powered-by")).toBeNull();
    // Усі скрипти мають nonce, інакше CSP зламає сторінку.
    const scripts = (await response.text()).match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag).toContain("nonce=");
  });

  it("реєстрація закрита, чужий Origin відхиляється", async () => {
    const post = (path: string, origin: string) =>
      fetch(base + path, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    expect((await post("/api/auth/sign-up/email", base)).status).toBe(404);
    expect((await post("/api/auth/sign-in/email", "https://evil.example")).status).toBe(403);
  });
});
