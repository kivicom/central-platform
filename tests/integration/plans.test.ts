import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../src/lib/db";
import { formatMoney, parseMoney } from "../../src/lib/money";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import { listPlans, listVersions } from "../../src/modules/plans/query";
import { diffTerms, loadVersion, versionTerms } from "../../src/modules/plans/service";

const state = vi.hoisted(() => ({ signedIn: true, origin: "http://localhost:3000" }));
vi.mock("../../src/modules/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? { user: { id: "plan-owner", role: "OWNER", status: "ACTIVE", twoFactorEnabled: true }, session: { id: "s" } }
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

const actions = () => import("../../src/app/(admin)/plans/actions");
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const ok = { reason: "test reason", confirm: "on" };

type Feature = { key: string; type: "boolean" | "limit"; default: boolean | number | null; dependencies?: string[] };
const FEATURES: Feature[] = [
  { key: "booking", type: "boolean", default: true },
  { key: "reminders", type: "boolean", default: false, dependencies: ["booking"] },
  { key: "staff", type: "limit", default: 1 },
];
const manifest = (slug: string, version = "1.0.0", features = FEATURES) => ({
  ...JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8")),
  slug,
  name: slug,
  version,
  features,
});
async function publishProduct(value: ReturnType<typeof manifest>, targetSlug = "", expectedVersion = "") {
  const parsed = parseManifest(JSON.stringify(value), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await db.$transaction((tx) =>
    publishVersion(tx, { ...parsed, targetSlug, expectedVersion, reason: "test", userId: "plan-owner" }),
  );
}
const product = (slug: string) => db.product.findUniqueOrThrow({ where: { slug } });
const manifestVersionId = async (slug: string) => {
  const { id, manifestVersion } = await product(slug);
  const where = { productId_version: { productId: id, version: manifestVersion } };
  return (await db.productVersion.findUniqueOrThrow({ where })).id;
};

async function redirected(promise: Promise<unknown>) {
  const error = await promise.then(
    (value) => new Error(`немає redirect: ${JSON.stringify(value)}`),
    (e: Error) => e,
  );
  if (!error.message.startsWith("redirect:")) throw error;
  return error.message.slice("redirect:".length);
}
async function newPlan(slug: string, name: string) {
  const path = await redirected((await actions()).createPlan(form({ productId: (await product(slug)).id, name })));
  return path.split("/")[2]!;
}
const START = { currency: "usd", monthly: "25", setup: "150", "feature:booking": "on" };
async function save(id: string, fields: Record<string, string> = START, slug = "cp4") {
  const draft = await db.planDraft.findUnique({ where: { planId: id } });
  return (await actions()).saveDraft(
    form({ id, revision: String(draft?.revision ?? 0), productVersionId: await manifestVersionId(slug), ...fields }),
  );
}
async function publish(id: string, extra: Record<string, string> = {}) {
  const draft = await db.planDraft.findUnique({ where: { planId: id } });
  const data = form({ id, revision: String(draft?.revision ?? 0), ...ok, ...extra });
  return (await actions()).publishPlan(data);
}
async function release(id: string, fields: Record<string, string> = START, slug = "cp4") {
  expect((await save(id, fields, slug)).errors).toBeUndefined();
  return redirected(publish(id));
}
const errors = async (result: Promise<{ errors?: string[] }>) => (await result).errors?.join("; ");
const snapshot = (planId: string, version: number) =>
  db.planVersion.findUniqueOrThrow({
    where: { planId_version: { planId, version } },
    include: { features: { orderBy: { featureId: "asc" } } },
  });

beforeAll(async () => {
  // База спільна з іншими файлами тестів, тому власні slug.
  await publishProduct(manifest("cp4"));
});
beforeEach(() => {
  state.signedIn = true;
  state.origin = "http://localhost:3000";
});
afterAll(() => db.$disconnect());

describe("гроші", () => {
  it.each([
    ["25", "USD", 2500],
    ["25.5", "USD", 2550],
    ["0,07", "UAH", 7],
    ["0", "EUR", 0],
    ["1500", "JPY", 1500],
    ["1.234", "KWD", 1234],
  ])("%s %s → %i", (input, code, minor) => {
    expect(parseMoney(input, code)).toBe(minor);
    expect(parseMoney(formatMoney(minor, code), code)).toBe(minor);
  });

  it.each([["-1", "USD"], ["1.001", "USD"], ["1.5", "JPY"], ["1e3", "USD"], ["", "USD"], ["99999999", "USD"]])(
    "відхиляє %s %s",
    (input, code) => expect(() => parseMoney(input, code)).toThrow(),
  );
});

describe("приймання CP-04", () => {
  it("C-T03: нова версія з іншою ціною й меншим набором не змінює стару", async () => {
    const id = await newPlan("cp4", "Business");
    const full = { ...START, monthly: "49", "feature:reminders": "on", "feature:staff": "on", "limit:staff": "5" };
    expect(await release(id, full)).toBe(`/plans/${id}/versions/1`);
    const before = await snapshot(id, 1);

    await release(id, { ...START, monthly: "19.90", currency: "uah" });

    expect(await snapshot(id, 1)).toEqual(before);
    expect(before).toMatchObject({ monthlyMinor: 4900, setupMinor: 15000, currency: "USD" });
    const [v1, v2] = [await loadVersion(db, id, 1), await loadVersion(db, id, 2)];
    expect(versionTerms(v1!).features).toEqual({ booking: true, reminders: true, staff: 5 });
    expect(versionTerms(v2!).features).toEqual({ booking: true });
    // Повний знімок: вимкнені features теж записані.
    expect(v2!.features.map((f) => [f.feature.key, f.enabled, f.limit])).toEqual([
      ["booking", true, null],
      ["reminders", false, null],
      ["staff", false, null],
    ]);
    expect(diffTerms(versionTerms(v1!), versionTerms(v2!))).toEqual([
      "на місяць: 49.00 USD → 19.90 UAH",
      "підключення: 150.00 USD → 150.00 UAH",
      "reminders: вимкнено",
      "staff: вимкнено",
    ]);
    expect(await db.planDraft.findUnique({ where: { planId: id } })).toBeNull();
    expect((await listVersions(id, 1)).rows.map((v) => v.version)).toEqual([2, 1]);
  });

  it("залежності та значення перевіряються", async () => {
    const id = await newPlan("cp4", "Dependencies");
    const price = { currency: "USD", monthly: "1", setup: "0" };
    expect(await errors(save(id, { ...price, "feature:reminders": "on" }))).toContain("reminders потребує: booking");
    expect(await errors(save(id, price))).toContain("хоча б одну feature");
    expect(await errors(save(id, { ...price, "feature:staff": "on", "limit:staff": "-1" }))).toContain("некоректне");
    expect(await errors(save(id, { ...START, currency: "XXQ" }))).toContain("ISO 4217");
    expect(await db.planDraft.findUnique({ where: { planId: id } })).toBeNull();

    // Невідомий key, записаний повз форму, відхиляється під час публікації.
    await save(id);
    await db.planDraft.update({ where: { planId: id }, data: { features: { ghost: true } } });
    expect(await errors(publish(id))).toContain("ghost відсутня");
    await db.planDraft.update({ where: { planId: id }, data: { features: { reminders: true } } });
    expect(await errors(publish(id))).toContain("потребує: booking");
    expect(await db.planVersion.count({ where: { planId: id } })).toBe(0);
  });

  it("публікація потребує причини, підтвердження, свіжої чернетки та змін", async () => {
    const id = await newPlan("cp4", "Confirm");
    await save(id);
    expect(await errors(publish(id, { confirm: "" }))).toContain("підтвердження");
    expect(await errors(publish(id, { reason: "x" }))).toContain("reason");
    await save(id, { ...START, monthly: "30" });
    expect(await errors(publish(id, { revision: "1" }))).toContain("чернетка змінилася");
    await redirected(publish(id));
    await save(id, { ...START, monthly: "30" });
    expect(await errors(publish(id))).toContain("не відрізняється");
  });

  it("дві паралельні публікації створюють одну версію", async () => {
    const id = await newPlan("cp4", "Race");
    await save(id);
    const results = await Promise.allSettled([publish(id), publish(id)]);
    const winners = results.filter((r) => r.status === "rejected" && r.reason.message.startsWith("redirect:"));
    expect(winners).toHaveLength(1);
    expect(await db.planVersion.count({ where: { planId: id } })).toBe(1);
  });
});

describe("стани", () => {
  it("архів тарифу й продукту забороняє зміни, історія лишається", async () => {
    await publishProduct(manifest("cp4-arch"));
    const id = await newPlan("cp4-arch", "Old");
    await release(id, START, "cp4-arch");
    const status = async (to: string) => (await actions()).setPlanStatus(form({ id, status: to, ...ok }));

    await status("ARCHIVED");
    expect(await errors(save(id, START, "cp4-arch"))).toContain("тариф в архіві");
    await status("ACTIVE");
    await db.product.update({ where: { slug: "cp4-arch" }, data: { status: "ARCHIVED" } });
    expect(await errors(save(id, START, "cp4-arch"))).toContain("продукт в архіві");
    const productId = (await product("cp4-arch")).id;
    expect(await errors((await actions()).createPlan(form({ productId, name: "New" })))).toContain("архіві");
    expect(await db.planVersion.count({ where: { planId: id } })).toBe(1);
    // База спільна: тести каталогу рахують архівні продукти.
    await db.product.update({ where: { slug: "cp4-arch" }, data: { status: "ACTIVE" } });

    const log = await db.auditLog.findMany({ where: { targetId: id }, orderBy: { occurredAt: "asc" } });
    expect(log.map((e) => e.action)).toEqual([
      "plan.create",
      "plan.draft_save",
      "plan.publish",
      "plan.archive",
      "plan.restore",
    ]);
  });

  it("нова версія manifest: стара версія тарифу не змінюється, чернетку треба зберегти заново", async () => {
    await publishProduct(manifest("cp4-next"));
    const id = await newPlan("cp4-next", "Pro");
    await release(id, { ...START, "feature:reminders": "on" }, "cp4-next");
    const before = await snapshot(id, 1);
    await save(id, { ...START, monthly: "30" }, "cp4-next");
    const oldVersion = await manifestVersionId("cp4-next");

    await publishProduct(manifest("cp4-next", "1.1.0", [FEATURES[0]!]), "cp4-next", "1.0.0");

    expect(await errors(publish(id))).toContain("старої версії manifest");
    expect(await errors(save(id, { ...START, productVersionId: oldVersion }, "cp4-next"))).toContain("нова версія");
    expect(await release(id, { ...START, monthly: "30" }, "cp4-next")).toBe(`/plans/${id}/versions/2`);
    expect(await snapshot(id, 1)).toEqual(before);
    expect((await loadVersion(db, id, 2))!.features).toHaveLength(1);
  });

  it("назва унікальна в межах продукту, пошук і пагінація серверні", async () => {
    await publishProduct(manifest("cp4-list"));
    const productId = (await product("cp4-list")).id;
    for (let i = 1; i <= 21; i++) await newPlan("cp4-list", `Tier ${String(i).padStart(2, "0")}`);
    expect(await errors((await actions()).createPlan(form({ productId, name: "Tier 01" })))).toContain("вже є");

    const second = await listPlans({ page: 2, product: "cp4-list" });
    expect(second).toMatchObject({ total: 21, pages: 2 });
    expect(second.rows.map((p) => p.name)).toEqual(["Tier 21"]);
    expect((await listPlans({ page: 1, product: "cp4-list", q: "tier 07" })).total).toBe(1);
    expect((await listPlans({ page: 1, product: "cp4-list", status: "ARCHIVED" })).total).toBe(0);
  });
});

describe("доступ і незмінність", () => {
  it("без сесії та з чужим Origin змін немає", async () => {
    const productId = (await product("cp4")).id;
    const create = async () => (await actions()).createPlan(form({ productId, name: "Intruder" }));
    state.signedIn = false;
    await expect(create()).rejects.toThrow("redirect:/login");
    state.signedIn = true;
    state.origin = "https://evil.example";
    await expect(create()).rejects.toThrow("forbidden");
    expect(await db.plan.count({ where: { name: "Intruder" } })).toBe(0);
  });

  it("опубліковане не можна змінити, видалити чи доповнити", async () => {
    const id = await newPlan("cp4", "Frozen");
    await release(id);
    const { id: planVersionId, features } = await snapshot(id, 1);
    const featureId = features[0]!.featureId;
    await expect(db.planVersion.update({ where: { id: planVersionId }, data: { monthlyMinor: 1 } })).rejects.toThrow("immutable");
    await expect(db.planFeature.deleteMany({ where: { planVersionId } })).rejects.toThrow("immutable");
    await expect(db.planFeature.updateMany({ where: { planVersionId }, data: { enabled: false } })).rejects.toThrow("immutable");
    await expect(db.planFeature.create({ data: { planVersionId, featureId, enabled: true } })).rejects.toThrow("immutable");

    const productVersionId = await manifestVersionId("cp4");
    const extra = await db.feature.create({ data: { productId: (await product("cp4")).id, key: "late", type: "BOOLEAN" } });
    await expect(
      db.productVersionFeature.create({ data: { productVersionId, featureId: extra.id, defaultEnabled: true } }),
    ).rejects.toThrow("immutable");
  });

  it("publishedAt виставляє БД: старий клієнт, що шле власний час, публікує далі", async () => {
    const { id: productId } = await product("cp4");
    const forged = new Date("2000-01-01T00:00:00Z");
    const { features } = await db.productVersion.findUniqueOrThrow({
      where: { id: await manifestVersionId("cp4") },
      include: { features: true },
    });
    const created = await db.productVersion.create({
      data: {
        productId,
        version: "0.0.1",
        manifest: {},
        sha256: "-",
        reason: "test",
        publishedBy: "plan-owner",
        publishedAt: forged,
        features: { create: [{ featureId: features[0]!.featureId, defaultEnabled: true }] },
      },
    });
    expect(created.publishedAt.getFullYear()).toBeGreaterThan(2000);
  });

  it("роль central_app не має прав на зміну версій і видалення тарифів", async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query(readFileSync("scripts/runtime-role.sql", "utf8"));
      await client.query("SET ROLE central_app");
      for (const sql of [
        'UPDATE "PlanVersion" SET "monthlyMinor" = 0',
        'DELETE FROM "PlanVersion"',
        'UPDATE "PlanFeature" SET "enabled" = false',
        'DELETE FROM "Plan"',
      ]) {
        await expect(client.query(sql), sql).rejects.toThrow("permission denied");
      }
      await client.query('SELECT 1 FROM "PlanDraft"');
    } finally {
      await client.end();
    }
  });
});
