import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../src/lib/db";
import { authorizeInstance } from "../../src/modules/instances/credentials";
import { normalizeHostname } from "../../src/modules/instances/hostname";
import { listCustomers } from "../../src/modules/customers/query";
import { listInstances } from "../../src/modules/instances/query";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";

const state = vi.hoisted(() => ({ signedIn: true, origin: "http://localhost:3000" }));
vi.mock("../../src/modules/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? { user: { id: "customer-owner", role: "OWNER", status: "ACTIVE", twoFactorEnabled: true }, session: { id: "s" } }
          : null,
    },
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: state.origin }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

const customerActions = () => import("../../src/app/(admin)/customers/actions");
const actions = () => import("../../src/app/(admin)/instances/actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const ok = { reason: "test reason", confirm: "on" };
const business = { businessName: "Acme Studio", billingCurrency: "usd", timezone: "Europe/Kyiv" };

async function redirectedId(promise: Promise<unknown>) {
  const error = await promise.then(
    (value) => new Error(`немає redirect: ${JSON.stringify(value)}`),
    (e: Error) => e,
  );
  const id = /^redirect:\/\w+\/(.+)$/.exec(error.message)?.[1];
  if (!id) throw error;
  return id;
}

const newCustomer = async (fields = {}) =>
  redirectedId((await customerActions()).createCustomer(form({ ...business, ...fields })));
const productId = async (slug: string) => (await db.product.findUniqueOrThrow({ where: { slug } })).id;
const newInstance = async (customerId: string, slug = "cp3-a", name = slug) =>
  redirectedId((await actions()).createInstance(form({ customerId, productId: await productId(slug), name })));

async function issue(id: string, graceHours = "24") {
  const result = await (await actions()).issueCredential(form({ id, graceHours, ...ok }));
  if (!result.secret) throw new Error(result.errors?.join("; "));
  return result.secret;
}
const status = async (token: string, claimed?: string) => {
  const result = await authorizeInstance(token, claimed);
  return result.ok ? 200 : result.status;
};
const archive = async (id: string, to = "ARCHIVED") => (await actions()).setInstanceStatus(form({ id, status: to, ...ok }));

const demo = (slug: string, version = "1.0.0") => ({
  ...JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8")),
  slug,
  name: slug,
  version,
});
async function publish(manifest: ReturnType<typeof demo>, targetSlug = "", expectedVersion = "") {
  const parsed = parseManifest(JSON.stringify(manifest), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await db.$transaction((tx) =>
    publishVersion(tx, { ...parsed, targetSlug, expectedVersion, reason: "test", userId: "customer-owner" }),
  );
}

beforeAll(async () => {
  // База спільна з іншими файлами тестів, тому власні slug.
  await publish(demo("cp3-a"));
  await publish(demo("cp3-b"));
});
beforeEach(() => {
  state.signedIn = true;
  state.origin = "http://localhost:3000";
});
afterAll(() => db.$disconnect());

describe("приймання CP-03", () => {
  it("один заказчик має два незалежні продукти; credential A не діє для B", async () => {
    const customer = await newCustomer();
    const a = await newInstance(customer, "cp3-a");
    const b = await newInstance(customer, "cp3-b");
    const [keyA, keyB] = [await issue(a), await issue(b)];

    expect(await authorizeInstance(keyA)).toMatchObject({ ok: true, instance: { id: a, customerId: customer } });
    expect(await status(keyB, b)).toBe(200);
    // C-T02: чужий ID не розкриває жодних даних.
    expect(await authorizeInstance(keyA, b)).toEqual({ ok: false, status: 403 });
    expect(await status(keyB, a)).toBe(403);

    await archive(a);
    expect(await status(keyA)).toBe(401);
    expect(await status(keyB)).toBe(200);
  });
});

describe("credentials", () => {
  it("у БД та audit немає секрету; ротація, строк і відкликання", async () => {
    const id = await newInstance(await newCustomer());
    const first = await issue(id);
    const second = await issue(id);
    expect([await status(first), await status(second)]).toEqual([200, 200]);

    const third = await issue(id);
    // Одночасно чинних не більше двох.
    expect([await status(first), await status(second), await status(third)]).toEqual([401, 200, 200]);

    await db.instanceCredential.updateMany({
      where: { instanceId: id, expiresAt: { not: null } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await status(second)).toBe(401);

    const fourth = await issue(id, "0");
    expect([await status(third), await status(fourth)]).toEqual([401, 200]);

    const current = await db.instanceCredential.findFirstOrThrow({ where: { instanceId: id, revokedAt: null, expiresAt: null } });
    await (await actions()).revokeCredential(form({ id, credentialId: current.id, ...ok }));
    expect(await status(fourth)).toBe(401);

    const stored = JSON.stringify([
      await db.instanceCredential.findMany({ where: { instanceId: id } }),
      await db.auditLog.findMany({ where: { targetId: id } }),
    ]);
    for (const secret of [first, second, third, fourth]) expect(stored).not.toContain(secret.slice(10));
    expect(await db.auditLog.count({ where: { targetId: id, action: "credential.rotate" } })).toBe(3);
  });

  it("відновлений instance не оживляє старий ключ", async () => {
    const id = await newInstance(await newCustomer());
    const key = await issue(id);
    await archive(id);
    expect((await (await actions()).issueCredential(form({ id, graceHours: "24", ...ok }))).secret).toBeUndefined();
    await archive(id, "ACTIVE");
    expect(await status(key)).toBe(401);
    expect(await status("cpk_garbage")).toBe(401);
  });

  it("паралельні випуски лишають один чинний і не більше двох живих", async () => {
    const id = await newInstance(await newCustomer());
    await Promise.all([issue(id), issue(id), issue(id), issue(id)]);
    const live = await db.instanceCredential.findMany({ where: { instanceId: id, revokedAt: null } });
    expect(live).toHaveLength(2);
    expect(live.filter((c) => !c.expiresAt)).toHaveLength(1);
  });
});

describe("заказчики", () => {
  it("валідація, нормалізація та audit без значень контактів", async () => {
    const { createCustomer, updateCustomer } = await customerActions();
    for (const bad of [{ billingCurrency: "ZZZ" }, { timezone: "+02:00" }, { timezone: "Mars/Base" }, { email: "x" }, { businessName: " " }] as Record<string, string>[]) {
      expect((await createCustomer(form({ ...business, ...bad }))).errors).toHaveLength(1);
    }
    const id = await newCustomer({ businessName: "Search Me", email: "boss@example.com" });
    expect((await db.customer.findUniqueOrThrow({ where: { id } })).billingCurrency).toBe("USD");
    await updateCustomer(form({ ...business, id, businessName: "Search Me", email: "new@example.com" }));
    const entry = await db.auditLog.findFirstOrThrow({ where: { targetId: id, action: "customer.update" } });
    expect(entry.metadata).toEqual({ changedFields: ["email"] });
    expect((await listCustomers({ page: 1, q: "NEW@EXAMPLE" })).rows.map((c) => c.id)).toEqual([id]);
    expect((await listCustomers({ page: 2, q: "search me" })).rows).toHaveLength(0);
  });

  it("не архівується з активними instances", async () => {
    const { setCustomerStatus } = await customerActions();
    const id = await newCustomer();
    const instance = await newInstance(id);
    const toArchive = () => setCustomerStatus(form({ id, status: "ARCHIVED", ...ok }));
    expect((await toArchive()).errors?.[0]).toContain("архівуйте");
    expect((await db.customer.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
    await archive(instance);
    expect((await toArchive()).errors).toBeUndefined();
    expect((await archive(instance, "ACTIVE")).errors?.[0]).toContain("архіві");
    await expect(newInstance(id)).rejects.toThrow("архіві");
  });

  it("паралельні архів і створення не лишають активний instance в архівного заказчика", async () => {
    const { setCustomerStatus } = await customerActions();
    for (let i = 0; i < 5; i++) {
      const id = await newCustomer();
      await Promise.allSettled([newInstance(id), setCustomerStatus(form({ id, status: "ARCHIVED", ...ok }))]);
      const customer = await db.customer.findUniqueOrThrow({ where: { id }, include: { instances: true } });
      expect(customer.status === "ARCHIVED" && customer.instances.length > 0).toBe(false);
    }
  });
});

describe("конфігурація, ліцензія, версії", () => {
  it("конфігурація за схемою, revision, версія лише свого продукту, perpetual scope", async () => {
    const { updateConfig, setLicense } = await actions();
    const id = await newInstance(await newCustomer());
    const load = () => db.instance.findUniqueOrThrow({ where: { id } });
    const { productVersionId } = await load();
    const save = (source: string, version = productVersionId) =>
      updateConfig(form({ id, source, productVersionId: version }));

    for (const bad of ["{", "[]", "{}", '{"title":"x","extra":1}']) expect((await save(bad)).errors).toHaveLength(1);
    expect((await load()).configRevision).toBe(0);
    expect((await save('{"title":"x"}')).errors).toBeUndefined();
    expect((await save('{ "title": "x" }')).errors?.[0]).toContain("нічого");
    expect((await save("")).errors).toHaveLength(1);
    expect((await load()).configRevision).toBe(1);

    const foreign = await db.productVersion.findFirstOrThrow({ where: { product: { slug: "cp3-b" } } });
    expect((await save('{"title":"y"}', foreign.id)).errors?.[0]).toContain("не належить");
    // БД теж не дозволяє.
    await expect(db.instance.update({ where: { id }, data: { productVersionId: foreign.id } })).rejects.toThrow();

    const set = (fields: Record<string, string>) => setLicense(form({ id, mode: "PERPETUAL", ...ok, ...fields }));
    expect((await set({})).errors).toHaveLength(1);
    expect((await set({ "feature:reminders": "on" })).errors?.[0]).toContain("booking");
    expect((await set({ "feature:staff_seats": "on", "limit:staff_seats": "-1" })).errors).toHaveLength(1);
    expect((await set({ "feature:staff_seats": "on", "limit:staff_seats": "5" })).errors).toBeUndefined();
    expect((await set({ mode: "SUBSCRIPTION" })).errors).toBeUndefined();
    expect((await set({ "feature:staff_seats": "on" })).errors).toBeUndefined();
    const licenses = await db.license.findMany({ where: { instanceId: id }, orderBy: { issuedAt: "asc" } });
    expect(licenses.map((l) => [l.mode, l.scope, l.revokedAt === null])).toEqual([
      ["PERPETUAL", { staff_seats: 5 }, false],
      ["SUBSCRIPTION", {}, false],
      ["PERPETUAL", { staff_seats: null }, true],
    ]);

    // Нова версія без купленої feature: перехід заборонений.
    const next = demo("cp3-a", "1.1.0");
    next.features = next.features.filter((f: { key: string }) => f.key !== "staff_seats");
    await publish(next, "cp3-a", "1.0.0");
    expect((await load()).productVersionId).toBe(productVersionId);
    const v2 = await db.productVersion.findFirstOrThrow({ where: { version: "1.1.0", product: { slug: "cp3-a" } } });
    expect((await save('{"title":"x"}', v2.id)).errors?.[0]).toContain("staff_seats");
    await set({ mode: "SUBSCRIPTION" });
    expect((await save('{"title":"x"}', v2.id)).errors).toBeUndefined();
    expect((await load()).configRevision).toBe(2);
  });

  it("архів продукту забороняє нові instances, наявні працюють", async () => {
    const customer = await newCustomer();
    const id = await newInstance(customer, "cp3-b");
    const key = await issue(id);
    await db.product.update({ where: { slug: "cp3-b" }, data: { status: "ARCHIVED" } });
    await expect(newInstance(customer, "cp3-b")).rejects.toThrow("архіві");
    expect(await status(key)).toBe(200);
    await db.product.update({ where: { slug: "cp3-b" }, data: { status: "ACTIVE" } });
  });
});

describe("домени", () => {
  it("нормалізація", () => {
    expect(normalizeHostname(" App.Example.COM. ")).toBe("app.example.com");
    expect(normalizeHostname("приклад.укр")).toMatch(/^xn--/);
    for (const bad of ["localhost", "127.0.0.1", "0x7f.1", "a.com:80", "a.com/x", "*.a.com", "https://a.com", "-a.com", "a..com"]) {
      expect(() => normalizeHostname(bad), bad).toThrow();
    }
  });

  it("hostname унікальний, пошук і видалення", async () => {
    const { addDomain, removeDomain } = await actions();
    const customer = await newCustomer();
    const [a, b] = [await newInstance(customer), await newInstance(customer)];
    await addDomain(form({ id: a, hostname: "Shop.Example.com" }));
    expect((await addDomain(form({ id: b, hostname: "shop.example.com." }))).errors?.[0]).toContain("зайнятий");
    expect((await listInstances({ page: 1, q: "SHOP.exa" })).rows.map((i) => i.id)).toEqual([a]);
    const domain = await db.domain.findUniqueOrThrow({ where: { hostname: "shop.example.com" } });
    expect((await removeDomain(form({ id: b, domainId: domain.id }))).errors).toHaveLength(1);
    await removeDomain(form({ id: a, domainId: domain.id }));
    expect((await addDomain(form({ id: b, hostname: "shop.example.com" }))).errors).toBeUndefined();
  });
});

describe("доступ", () => {
  it("без сесії та з чужим Origin нічого не записується", async () => {
    const { createCustomer } = await customerActions();
    const attempt = () => createCustomer(form({ ...business, businessName: "Blocked" }));
    state.signedIn = false;
    await expect(attempt()).rejects.toThrow("redirect:/login");
    await expect((await actions()).issueCredential(form({ id: "x", graceHours: "24", ...ok }))).rejects.toThrow("redirect:/login");
    state.signedIn = true;
    state.origin = "https://evil.example";
    await expect(attempt()).rejects.toThrow("forbidden");
    expect(await db.customer.count({ where: { businessName: "Blocked" } })).toBe(0);
  });

  it("роль застосунку не може видаляти записи CP-03", async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(readFileSync("scripts/runtime-role.sql", "utf8"));
      await client.query("SET LOCAL ROLE central_app");
      for (const table of ["Customer", "Instance", "InstanceCredential", "License"]) {
        await client.query("SAVEPOINT s");
        await expect(client.query(`DELETE FROM "${table}"`)).rejects.toThrow(/permission denied/);
        await client.query("ROLLBACK TO SAVEPOINT s");
      }
      await client.query('DELETE FROM "Domain" WHERE false');
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
});
