import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createEntitlementClient, memoryStore } from "../../packages/sdk/src/index";
import { createTestRuntime } from "../runtime";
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
  it.each(["/", "/dashboard", "/audit", "/products", "/products/new", "/products/x", "/plans", "/plans/new", "/plans/x", "/plans/x/draft", "/plans/x/versions/1", "/customers", "/customers/new", "/customers/x", "/instances", "/instances/new", "/instances/x", "/instances/x/license", "/instances/x/bundle", "/instances/x/upgrade", "/subscriptions", "/subscriptions/new", "/subscriptions/x", "/invoices", "/invoices/x", "/payments", "/expenses", "/servers", "/notifications", "/account", "/setup-mfa"])("%s веде на login", async (path) => {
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

// Останній блок: у кінці сервер вимикається.
describe("API v1 і SDK проти зібраного застосунку", () => {
  it("401 у форматі контракту без credential", async () => {
    for (const path of ["config", "entitlements", "subscription"]) {
      const response = await get(`/api/v1/instance/${path}`);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "invalid_credential" });
    }
  });

  it("підписаний snapshot, heartbeat, events; після вимкнення Central runtime працює", async () => {
    const { db } = await import("../../src/lib/db");
    const { issueCredential } = await import("../../src/modules/instances/credentials");
    const slug = `e2e-${Date.now()}`;
    const customer = await db.customer.create({ data: { businessName: slug, billingCurrency: "USD", timezone: "UTC" } });
    const product = await db.product.create({ data: { slug, name: slug, manifestVersion: "1.0.0" } });
    const manifest = { version: "1.0.0", features: [{ key: "booking", type: "boolean", dependencies: [] }] };
    const version = await db.productVersion.create({
      data: { productId: product.id, version: "1.0.0", manifest, sha256: "0", reason: "e2e", publishedBy: "e2e" },
    });
    const instance = await db.instance.create({
      data: { customerId: customer.id, productId: product.id, productVersionId: version.id, name: slug },
    });
    await db.license.create({ data: { instanceId: instance.id, mode: "PERPETUAL", scope: { booking: true } } });
    const { token } = await db.$transaction((tx) => issueCredential(tx, instance.id, 0));
    await db.$disconnect();

    const central = createEntitlementClient({
      baseUrl: base,
      credential: token,
      instanceId: instance.id,
      productSlug: slug,
      publicKeys: { "test-1": process.env.TEST_SIGNING_PUBLIC_KEY! },
      store: memoryStore(),
    });
    expect(await central.refresh()).toEqual({ ok: true, changed: true });
    expect(await central.refresh()).toEqual({ ok: true, changed: false });
    expect(await central.heartbeat({ version: "1.0.0", status: "ok" })).toBe(true);
    expect(
      await central.sendEvent({ eventId: randomUUID(), type: "runtime.started", timestamp: new Date().toISOString() }),
    ).toBe(true);
    const other = await get("/api/v1/instance/config", { authorization: `Bearer ${token}`, "x-instance-id": randomUUID() });
    expect(other.status).toBe(403);
    expect(logs).not.toContain(token);

    const closed = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await closed;
    expect(await central.refresh()).toEqual({ ok: false, error: "network" });
    const runtime = createTestRuntime(central);
    runtime.complete(runtime.book());
    expect(await central.heartbeat({ version: "1.0.0", status: "ok" })).toBe(false);
  });
});
