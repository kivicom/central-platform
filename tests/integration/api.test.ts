import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createEntitlementClient,
  fileStore,
  memoryStore,
  SnapshotRejected,
  verifyToken,
  type Store,
} from "../../packages/sdk/src/index";
import { GET as getConfig } from "../../src/app/api/v1/instance/config/route";
import { GET as getEntitlements } from "../../src/app/api/v1/instance/entitlements/route";
import { POST as postEvent } from "../../src/app/api/v1/instance/events/route";
import { POST as postHeartbeat } from "../../src/app/api/v1/instance/heartbeat/route";
import { GET as getSubscription } from "../../src/app/api/v1/instance/subscription/route";
import { db, type Tx } from "../../src/lib/db";
import { currentEntitlements, TTL_MS } from "../../src/modules/api/entitlements";
import { LIMITS } from "../../src/modules/api/rate-limit";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import { issueCredential } from "../../src/modules/instances/credentials";
import { createInstance, setInstanceStatus, setLicense } from "../../src/modules/instances/service";
import { createPlan, publishPlan, saveDraft } from "../../src/modules/plans/service";
import { issueInvoice, registerPayment } from "../../src/modules/subscriptions/billing";
import { addDays } from "../../src/modules/subscriptions/period";
import * as subs from "../../src/modules/subscriptions/service";
import { createTestRuntime } from "../runtime";

const publicKeys = { "test-1": process.env.TEST_SIGNING_PUBLIC_KEY! };
const run = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn);
const HOUR = 3_600_000;

let productId: string, planVersionId: string;
let counter = 0;

beforeAll(async () => {
  const manifest = {
    ...JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8")),
    slug: "cp6",
    name: "cp6",
    version: "1.0.0",
    features: [
      { key: "booking", type: "boolean", default: false },
      { key: "cashbox", type: "boolean", default: false },
      { key: "staff", type: "limit", default: 0 },
    ],
  };
  const parsed = parseManifest(JSON.stringify(manifest), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await run((tx) => publishVersion(tx, { ...parsed, targetSlug: "", expectedVersion: "", reason: "test", userId: "api" }));
  const product = await db.product.findUniqueOrThrow({ where: { slug: "cp6" } });
  productId = product.id;
  const version = await db.productVersion.findFirstOrThrow({ where: { productId } });
  const { id: planId } = await run((tx) => createPlan(tx, { productId, name: "Basic" }));
  await run((tx) =>
    saveDraft(tx, planId, 0, {
      productVersionId: version.id,
      monthlyMinor: 2500,
      setupMinor: 0,
      currency: "USD",
      features: { booking: true, staff: 3 },
    }),
  );
  await run((tx) => publishPlan(tx, planId, { revision: 1, reason: "test", userId: "api" }));
  planVersionId = (await db.planVersion.findFirstOrThrow({ where: { planId } })).id;
});
afterAll(() => db.$disconnect());

async function newInstance(trialDays?: number) {
  const customer = await db.customer.create({
    data: { businessName: `cp6 customer ${++counter}`, billingCurrency: "USD", timezone: "Europe/Kyiv" },
  });
  const { id } = await run((tx) => createInstance(tx, { customerId: customer.id, productId, name: `cp6 ${counter}` }));
  const { token } = await run((tx) => issueCredential(tx, id, 0));
  let subscriptionId = "";
  if (trialDays !== undefined) {
    ({ id: subscriptionId } = await run((tx) =>
      subs.createSubscription(tx, { instanceId: id, planVersionId, trialDays, graceDays: 7 }),
    ));
  }
  return { id, token, subscriptionId };
}

const handlers = {
  config: getConfig,
  entitlements: getEntitlements,
  subscription: getSubscription,
  heartbeat: postHeartbeat,
  events: postEvent,
};
type Path = keyof typeof handlers;

function call(path: Path, token: string, { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {}) {
  return handlers[path](
    new Request(`http://localhost:3000/api/v1/instance/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** SDK проти справжніх route handlers; offline вимикає мережу. */
function connect(instance: { id: string; token: string }, store: Store = memoryStore()) {
  const net = { offline: false, now: Date.now() };
  const central = createEntitlementClient({
    baseUrl: "http://localhost:3000",
    credential: instance.token,
    instanceId: instance.id,
    productSlug: "cp6",
    publicKeys,
    store,
    now: () => net.now,
    fetch: async (url, init) => {
      if (net.offline) throw new TypeError("fetch failed");
      const path = new URL(url as URL).pathname.split("/").pop() as Path;
      return handlers[path](new Request(url as URL, init));
    },
  });
  return { central, net };
}

const beat = () => ({ version: "1.2.3", status: "ok", timestamp: new Date().toISOString() });
const event = (eventId = randomUUID()) => ({ eventId, type: "runtime.started", timestamp: "2026-12-04T10:00:00Z" });

describe("доступ", () => {
  it("401 без ключа, з чужим форматом і після архіву", async () => {
    const instance = await newInstance();
    for (const token of ["", "cpk_" + "a".repeat(43)]) {
      const response = await call("config", token, { headers: { "x-real-ip": "10.6.0.1" } });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "invalid_credential", requestId: expect.any(String) });
    }
    expect((await call("config", instance.token)).status).toBe(200);
    await run((tx) => setInstanceStatus(tx, instance.id, "ARCHIVED"));
    expect((await call("config", instance.token, { headers: { "x-real-ip": "10.6.0.2" } })).status).toBe(401);
  });

  it("C-T02: чужий instanceId дає 403 на всіх маршрутах і не розкриває даних", async () => {
    const [a, b] = [await newInstance(), await newInstance()];
    for (const path of Object.keys(handlers) as Path[]) {
      const body = path === "heartbeat" ? beat() : path === "events" ? event() : undefined;
      const response = await call(path, a.token, { body, headers: { "x-instance-id": b.id } });
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain(b.id);
      if (body) expect((await call(path, a.token, { body: { ...body, instanceId: b.id } })).status).toBe(403);
    }
    expect((await (await call("config", a.token)).json()).instanceId).toBe(a.id);
    expect(await db.instanceHeartbeat.count({ where: { instanceId: { in: [a.id, b.id] } } })).toBe(0);
  });

  it("429: ліміт на instance та на невдалі ключі; чинний ключ з того ж IP працює", async () => {
    const instance = await newInstance();
    const headers = { "x-real-ip": "10.6.0.9" };
    for (let i = 0; i < LIMITS.failure; i++) expect((await call("config", "bad", { headers })).status).toBe(401);
    const limited = await call("config", "bad", { headers });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    for (let i = 0; i < LIMITS.instance; i++) expect((await call("config", instance.token, { headers })).status).toBe(200);
    expect((await call("config", instance.token, { headers })).status).toBe(429);
  });
});

describe("heartbeat та events", () => {
  it("зберігається останній стан; зайві поля й великі тіла відхиляються", async () => {
    const instance = await newInstance();
    for (const version of ["1.0.0", "1.1.0"]) {
      expect((await call("heartbeat", instance.token, { body: { ...beat(), version } })).status).toBe(202);
    }
    expect((await db.instanceHeartbeat.findUniqueOrThrow({ where: { instanceId: instance.id } })).version).toBe("1.1.0");
    expect((await call("heartbeat", instance.token, { body: { ...beat(), clientName: "x" } })).status).toBe(400);
    expect((await call("heartbeat", instance.token, { body: "{" })).status).toBe(400);
    expect((await call("heartbeat", instance.token, { body: "x".repeat(9000) })).status).toBe(413);
  });

  it("повтор події не створює дубль, інший вміст з тим самим eventId — 409", async () => {
    const instance = await newInstance();
    const body = event();
    expect((await call("events", instance.token, { body })).status).toBe(202);
    expect((await call("events", instance.token, { body })).status).toBe(202);
    expect((await call("events", instance.token, { body: { ...body, type: "safe_mode.entered" } })).status).toBe(409);
    expect((await call("events", instance.token, { body: { ...event(), type: "other" } })).status).toBe(400);
    expect(await db.instanceEvent.count({ where: { instanceId: instance.id } })).toBe(1);
    await expect(db.instanceEvent.deleteMany({ where: { instanceId: instance.id } })).rejects.toThrow();
  });
});

const claimsOf = async (instanceId: string, now = new Date()) => (await currentEntitlements(instanceId, now)).claims;

describe("snapshot", () => {
  it("без підписки: NONE і SAFE", async () => {
    const claims = await claimsOf((await newInstance()).id);
    expect(claims).toMatchObject({ status: "NONE", mode: "SAFE", planVersionId: null, features: { booking: false } });
  });

  it("PENDING не активує платні функції", async () => {
    const claims = await claimsOf((await newInstance(0)).id);
    expect(claims).toMatchObject({ status: "PENDING", mode: "SAFE", features: { booking: false } });
  });

  it("features і ліміти з тарифу; revision росте лише разом зі змістом, зокрема від часу", async () => {
    const { id } = await newInstance(14);
    const first = await claimsOf(id);
    expect(first).toMatchObject({
      status: "TRIAL",
      mode: "FULL",
      planVersionId,
      features: { booking: true, cashbox: false, staff: true },
      limits: { staff: 3 },
    });
    expect((await claimsOf(id)).revision).toBe(first.revision);

    const later = addDays(new Date(), 15);
    const suspended = await claimsOf(id, later);
    expect(suspended).toMatchObject({ status: "SUSPENDED", mode: "SAFE", features: { booking: true } });
    expect(suspended.revision).toBeGreaterThan(first.revision);
    await expect(db.entitlementState.update({ where: { instanceId: id }, data: { revision: 1 } })).rejects.toThrow();
  });

  it("паралельні запити дають одну revision", async () => {
    const { id } = await newInstance(14);
    const all = await Promise.all(Array.from({ length: 5 }, () => claimsOf(id)));
    expect(new Set(all.map((c) => c.revision)).size).toBe(1);
  });

  it("expiresAt не пізніше втрати FULL; оплата його продовжує й змінює revision", async () => {
    const { id, subscriptionId } = await newInstance(14);
    const { trialEndsAt } = await db.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    const near = new Date(trialEndsAt!.getTime() - HOUR);
    const before = await claimsOf(id, near);
    expect(before.expiresAt).toBe(trialEndsAt!.toISOString());

    const invoice = await run((tx) => issueInvoice(tx, subscriptionId, { months: 1, includeSetup: false }));
    const key = randomUUID();
    await run((tx) =>
      registerPayment(tx, invoice.id, { amountMinor: invoice.amountMinor, reference: key, idempotencyKey: key, paidAt: new Date() }),
    );
    const after = await claimsOf(id, near);
    expect(Date.parse(after.expiresAt!)).toBe(near.getTime() + TTL_MS);
    expect(after.revision).toBeGreaterThan(before.revision);
  });

  it("ETag: 304 у межах години", async () => {
    const instance = await newInstance(14);
    const first = await call("entitlements", instance.token);
    const etag = first.headers.get("etag")!;
    const second = await call("entitlements", instance.token, { headers: { "if-none-match": etag } });
    expect(second.status).toBe(304);
    const nextHour = await currentEntitlements(instance.id, new Date(Date.now() + HOUR));
    expect(nextHour.etag).not.toBe(etag);
  });
});

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const forge = (header: object, claims: object, key?: KeyObject) => {
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${key ? sign(null, Buffer.from(input), key).toString("base64url") : ""}`;
};

describe("підроблений snapshot відхиляється", () => {
  it("підпис, алгоритм, ключ, належність", async () => {
    const { id } = await newInstance(14);
    const entitlements = await currentEntitlements(id);
    const token = entitlements.token();
    const expected = { instanceId: id, productSlug: "cp6", publicKeys };
    expect(verifyToken(token, expected).claims.revision).toBe(entitlements.claims.revision);

    const [head, , signature] = token.split(".");
    const better = { ...entitlements.claims, features: { booking: true, cashbox: true } };
    const own = generateKeyPairSync("ed25519").privateKey;
    const header = { alg: "EdDSA", kid: "test-1", typ: "entitlement-snapshot" };
    const reason = (bad: string, patch = {}) => {
      try {
        verifyToken(bad, { ...expected, ...patch });
      } catch (error) {
        return (error as SnapshotRejected).reason;
      }
    };
    expect(reason(`${head}.${encode(better)}.${signature}`)).toBe("signature");
    expect(reason(forge(header, better, own))).toBe("signature");
    expect(reason(forge({ ...header, alg: "none" }, better))).toBe("algorithm");
    expect(reason(forge({ ...header, kid: "other" }, better, own))).toBe("unknown_key");
    expect(reason(forge({ ...header, kid: "__proto__" }, better, own))).toBe("unknown_key");
    expect(reason("not-a-token")).toBe("malformed");
    expect(reason(token, { instanceId: randomUUID() })).toBe("instance");
    expect(reason(token, { productSlug: "beautytech" })).toBe("product");
  });

  it("клієнт відхиляє прострочений і старіший snapshot та підроблений кеш", async () => {
    const instance = await newInstance(14);
    const old = (await currentEntitlements(instance.id)).token();
    await run(async (tx) => {
      const found = await tx.subscription.findFirstOrThrow({ where: { instanceId: instance.id } });
      await subs.cancelAtPeriodEnd(tx, found.id);
    });
    const fresh = (await currentEntitlements(instance.id)).token();
    const answer = { token: fresh };
    let now = Date.now();
    const options = { instanceId: instance.id, productSlug: "cp6", publicKeys };
    const central = createEntitlementClient({
      ...options,
      baseUrl: "https://central.example",
      credential: "x",
      store: memoryStore(),
      now: () => now,
      fetch: async () => Response.json(answer),
    });
    expect(await central.refresh()).toEqual({ ok: true, changed: true });
    answer.token = old;
    expect(await central.refresh()).toEqual({ ok: false, error: "revision" });
    answer.token = `${fresh.slice(0, -4)}AAAA`;
    expect(await central.refresh()).toEqual({ ok: false, error: "signature" });
    answer.token = fresh;
    now += 3 * TTL_MS;
    expect(await central.refresh()).toEqual({ ok: false, error: "expired" });

    const poisoned = createEntitlementClient({
      ...options,
      baseUrl: "https://central.example",
      credential: "x",
      store: { load: async () => ({ token: forge({ alg: "none" }, {}), seenAt: 0 }), save: async () => {} },
    });
    await poisoned.load();
    expect(poisoned.current()).toMatchObject({ source: "none", mode: "SAFE", features: {} });
    expect(() => createEntitlementClient({ ...options, baseUrl: "http://central.example", credential: "x", store: memoryStore() })).toThrow();
  });
});

describe("Central недоступний", () => {
  it("C-T04: FULL до TTL, потім SAFE; наявні зобов'язання завершуються; відновлення без redeploy", async () => {
    const instance = await newInstance(14);
    const path = join(mkdtempSync(join(tmpdir(), "central-cache-")), "entitlements.json");
    const { central, net } = connect(instance, fileStore(path));
    const runtime = createTestRuntime(central);
    expect(() => runtime.book()).toThrow("SAFE");
    await central.refresh();
    const booking = runtime.book();

    net.offline = true;
    net.now += TTL_MS - 60_000;
    expect(await central.refresh()).toEqual({ ok: false, error: "network" });
    runtime.book();
    net.now += 120_000;
    expect(central.current().mode).toBe("SAFE");
    expect(() => runtime.book()).toThrow("SAFE");
    expect(central.has("booking")).toBe(true);
    runtime.complete(booking);
    expect(runtime.list()[0]).toMatchObject({ done: true });

    // Перезапуск без Central: чинний за часом кеш читається з файла.
    const restarted = connect(instance, fileStore(path));
    restarted.net.offline = true;
    await restarted.central.load();
    expect(restarted.central.current().mode).toBe("FULL");

    net.offline = false;
    net.now = Date.now();
    expect((await central.refresh()).ok).toBe(true);
    expect(central.canStartNew("booking")).toBe(true);
  });

  it("переведений назад годинник не оживляє прострочений snapshot", async () => {
    const instance = await newInstance(14);
    const store = memoryStore();
    const { central, net } = connect(instance, store);
    await central.refresh();
    const issued = net.now;
    net.offline = true;
    net.now = issued + 2 * TTL_MS;
    await central.refresh();
    // Новий процес з тим самим кешем і «поверненим» годинником.
    const restarted = connect(instance, store);
    await restarted.central.load();
    expect(restarted.central.current().mode).toBe("SAFE");
  });

  it("C-T07: perpetual працює без Central і без строку", async () => {
    const instance = await newInstance();
    await run((tx) => setLicense(tx, instance.id, "PERPETUAL", { booking: true }));
    const license = (await currentEntitlements(instance.id)).token();

    const { central, net } = connect(instance);
    net.offline = true;
    await central.importLicense(license);
    net.now += 3650 * 24 * HOUR;
    await central.refresh();
    expect(central.current()).toMatchObject({ source: "license", mode: "FULL", status: "PERPETUAL", expiresAt: null });
    expect(central.canStartNew("booking")).toBe(true);
    expect(central.canStartNew("cashbox")).toBe(false);

    const trial = await newInstance(14);
    const snapshot = (await currentEntitlements(trial.id)).token();
    await expect(connect(trial).central.importLicense(snapshot)).rejects.toThrow(SnapshotRejected);
  });

  it("401 не стирає кеш: він діє до expiresAt", async () => {
    const instance = await newInstance(14);
    const { central } = connect(instance);
    await central.refresh();
    await db.instanceCredential.updateMany({ where: { instanceId: instance.id }, data: { revokedAt: new Date() } });
    expect(await central.refresh()).toEqual({ ok: false, error: "unauthorized" });
    expect(central.canStartNew("booking")).toBe(true);
  });
});
