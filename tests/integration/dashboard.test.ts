import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Tx } from "../../src/lib/db";
import { formatMoney } from "../../src/lib/money";
import { monthRange } from "../../src/lib/month";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import { summary } from "../../src/modules/dashboard/summary";
import { createExpense, voidExpense } from "../../src/modules/expenses/service";
import { createInstance } from "../../src/modules/instances/service";
import { createPlan, publishPlan, saveDraft } from "../../src/modules/plans/service";
import { issueInvoice, registerPayment, reversePayment } from "../../src/modules/subscriptions/billing";
import * as subs from "../../src/modules/subscriptions/service";
import { STATES } from "../../src/modules/subscriptions/state";

const state = vi.hoisted(() => ({ signedIn: true, origin: "http://localhost:3000" }));
vi.mock("../../src/modules/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? { user: { id: "dash-owner", role: "OWNER", status: "ACTIVE", twoFactorEnabled: true }, session: { id: "s" } }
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

const run = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn);
const at = (day: string) => new Date(`${day}T00:00:00Z`);
// Власні валюти CHF і SEK: база спільна з іншими тестами. Кількості порівнюються як різниця.
const NOW = at("2027-06-15");

let productId: string;
let counter = 0;

async function tariff(name: string, monthlyMinor: number, setupMinor: number, currency: string) {
  const { id } = await run((tx) => createPlan(tx, { productId, name }));
  const product = await db.product.findUniqueOrThrow({ where: { id: productId } });
  const version = await db.productVersion.findUniqueOrThrow({
    where: { productId_version: { productId, version: product.manifestVersion } },
  });
  await run((tx) => saveDraft(tx, id, 0, { productVersionId: version.id, monthlyMinor, setupMinor, currency, features: { booking: true } }));
  await run((tx) => publishPlan(tx, id, { revision: 1, reason: "test", userId: "dash-owner" }));
  return (await db.planVersion.findUniqueOrThrow({ where: { planId_version: { planId: id, version: 1 } } })).id;
}

async function subscribe(planVersionId: string, { currency = "CHF", trialDays = 0, now = at("2027-05-01") } = {}) {
  const customer = await db.customer.create({
    data: { businessName: `cp7 ${++counter}`, billingCurrency: currency, timezone: "Europe/Kyiv" },
  });
  const instance = await run((tx) => createInstance(tx, { customerId: customer.id, productId, name: `cp7 ${counter}` }));
  return (await run((tx) => subs.createSubscription(tx, { instanceId: instance.id, planVersionId, trialDays, graceDays: 7 }, now))).id;
}

const invoice = (id: string, now: Date, months = 1, includeSetup = false) =>
  run((tx) => issueInvoice(tx, id, { months, includeSetup }, now));

async function pay(id: string, day: string, months = 1, includeSetup = false) {
  const { id: invoiceId, amountMinor } = await invoice(id, at(day), months, includeSetup);
  const key = randomUUID();
  await run((tx) => registerPayment(tx, invoiceId, { amountMinor, reference: key, idempotencyKey: key, paidAt: at(day) }, at(day)));
  return db.payment.findUniqueOrThrow({ where: { idempotencyKey: key } });
}

const spend = (day: string, amountMinor: number, currency: string, category: "HOSTING" | "TAX" = "HOSTING") =>
  run((tx) =>
    createExpense(tx, { spentOn: at(day), amountMinor, currency, category, description: "test", idempotencyKey: randomUUID() }, NOW),
  );

let before: Awaited<ReturnType<typeof summary>>;

beforeAll(async () => {
  const manifest = {
    ...JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8")),
    slug: "cp7",
    name: "cp7",
    version: "1.0.0",
    features: [{ key: "booking", type: "boolean", default: false }],
  };
  const parsed = parseManifest(JSON.stringify(manifest), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await run((tx) => publishVersion(tx, { ...parsed, targetSlug: "", expectedVersion: "", reason: "test", userId: "dash-owner" }));
  productId = (await db.product.findUniqueOrThrow({ where: { slug: "cp7" } })).id;

  before = await summary("2027-06", NOW);

  const basic = await tariff("Basic", 1000, 5000, "CHF");
  const pro = await tariff("Pro", 3000, 0, "CHF");
  const sek = await tariff("Sek", 20000, 7000, "SEK");

  // ACTIVE: 3 місяці з підключенням, оплата в перший день звітного місяця. MRR 1000, не 3000.
  await pay(await subscribe(basic), "2027-06-01", 3, true);
  // ACTIVE зі скасуванням у кінці періоду; оплата в останній день травня.
  const canceling = await subscribe(basic);
  await pay(canceling, "2027-05-31");
  await run((tx) => subs.cancelAtPeriodEnd(tx, canceling, NOW));
  // ACTIVE із запланованим переходом на Pro: до кінця періоду MRR за старим тарифом.
  const upgrading = await subscribe(basic);
  await pay(upgrading, "2027-06-10");
  await run((tx) => subs.changePlan(tx, upgrading, pro, NOW));
  // PAST_DUE з виставленим рахунком (paidThrough 10.06, grace до 17.06).
  const pastDue = await subscribe(pro);
  await pay(pastDue, "2027-05-10");
  await invoice(pastDue, NOW);
  // SUSPENDED після оплаченого періоду, без рахунку.
  await pay(await subscribe(basic), "2027-05-01");
  // Trial; trial без оплати, що минув; PENDING з рахунком; завершена.
  await subscribe(pro, { trialDays: 14, now: at("2027-06-10") });
  await invoice(await subscribe(basic, { trialDays: 14 }), at("2027-05-02"));
  await invoice(await subscribe(basic), NOW, 1, true);
  const ended = await subscribe(basic);
  await pay(ended, "2027-06-02");
  await run((tx) => subs.endNow(tx, ended, at("2027-06-03")));
  // Сторнований платіж не є доходом; підписка повертається в PENDING.
  const reversed = await subscribe(basic);
  const mistake = await pay(reversed, "2027-06-05", 1, true);
  await run((tx) => reversePayment(tx, mistake.id, "помилка", NOW));
  // Друга валюта.
  await pay(await subscribe(sek, { currency: "SEK" }), "2027-06-14", 1, true);

  await spend("2027-06-01", 1500, "CHF");
  await spend("2027-06-15", 400, "CHF", "TAX");
  await spend("2027-05-31", 9999, "CHF");
  await spend("2027-06-07", 50000, "SEK");
  const wrong = await spend("2027-06-08", 7777, "CHF");
  await run((tx) => voidExpense(tx, wrong.id, "помилка", NOW));
});
beforeEach(() => {
  state.signedIn = true;
  state.origin = "http://localhost:3000";
});
afterAll(() => db.$disconnect());

const row = async (currency: string, month = "2027-06", now = NOW) =>
  (await summary(month, now)).currencies.find((c) => c.currency === currency);

describe("звірка з рахунками й платежами", () => {
  it("CHF", async () => {
    expect(await row("CHF")).toEqual({
      currency: "CHF",
      mrr: 6000, // 3 × Basic + 1 × Pro (PAST_DUE)
      mrrCanceling: 1000,
      trialMrr: 3000,
      overdue: 3000,
      overdueUninvoicedMonthly: 1000,
      received: 10000, // 8000 + 1000 + 1000 (завершена)
      setup: 5000,
      expenses: 1900,
      tax: 400,
    });
  });

  it("SEK не змішується з CHF, результат може бути від'ємним", async () => {
    const sek = (await row("SEK"))!;
    expect(sek).toMatchObject({ mrr: 20000, received: 27000, setup: 7000, expenses: 50000, overdue: 0 });
    expect(formatMoney(sek.received - sek.expenses, "SEK")).toBe("-230.00");
    expect(formatMoney(-5, "SEK")).toBe("-0.05");
  });

  it("кількості за станами та прострочками", async () => {
    const after = await summary("2027-06", NOW);
    const delta = Object.fromEntries(STATES.map((s) => [s, after.counts[s] - before.counts[s]]));
    expect(delta).toEqual({ PENDING: 2, TRIAL: 1, ACTIVE: 4, PAST_DUE: 1, SUSPENDED: 2, CANCELED: 1 });
    expect(after.overdueInvoices - before.overdueInvoices).toBe(1);
    expect(after.overdueUninvoiced - before.overdueUninvoiced).toBe(1);
  });

  it("місяць обмежує лише гроші, не стан на зараз", async () => {
    expect(await row("CHF", "2027-05")).toMatchObject({ mrr: 6000, received: 3000 + 1000 + 1000, setup: 0, expenses: 9999 });
    expect(await row("CHF", "2027-07")).toMatchObject({ mrr: 6000, received: 0, expenses: 0 });
    expect(monthRange("2027-12")).toEqual({ gte: at("2027-12-01"), lt: at("2028-01-01") });
  });

  it("запланована зміна тарифу та скасування діють з межі періоду", async () => {
    // 11.07: upgrading перейшов на Pro (PAST_DUE), canceling уже CANCELED, решта прострочені понад grace.
    expect(await row("CHF", "2027-07", at("2027-07-11"))).toMatchObject({ mrr: 1000 + 3000, mrrCanceling: 0 });
  });
});

const actions = () => import("../../src/app/(admin)/expenses/actions");
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const fields = () => ({
  spentOn: "2026-01-15",
  amount: "12.50",
  currency: "nok",
  category: "DOMAIN",
  description: "домен",
  idempotencyKey: randomUUID(),
});

describe("витрати", () => {
  it("створення й анулювання пишуться в audit; повтор не дублює", async () => {
    const { createExpense: create, voidExpense: cancel } = await actions();
    const input = fields();
    expect(await create(form(input))).toEqual({ saved: true });
    expect((await create(form(input))).errors).toEqual(["цю витрату вже внесено"]);
    const saved = await db.expense.findUniqueOrThrow({ where: { idempotencyKey: input.idempotencyKey } });
    expect(saved).toMatchObject({ amountMinor: 1250, currency: "NOK", spentOn: at("2026-01-15") });

    expect((await cancel(form({ id: saved.id, reason: "помилка" }))).errors).toBeDefined();
    const voiding = form({ id: saved.id, reason: "помилка", confirm: "on" });
    expect(await cancel(voiding)).toEqual({ saved: true });
    expect((await cancel(voiding)).errors).toEqual(["витрату не знайдено або вже анульовано"]);
    const log = await db.auditLog.findMany({ where: { targetType: "expense", targetId: saved.id }, orderBy: { occurredAt: "asc" } });
    expect(log.map((e) => e.action)).toEqual(["expense.create", "expense.void"]);
  });

  it.each([
    ["нульова сума", { amount: "0" }],
    ["від'ємна сума", { amount: "-1" }],
    ["майбутня дата", { spentOn: "2099-01-01" }],
    ["невідома валюта", { currency: "ZZZ" }],
    ["невідома категорія", { category: "SALARY" }],
    ["порожній опис", { description: " " }],
  ])("відхиляє: %s", async (_, override) => {
    const input = { ...fields(), ...override };
    expect((await (await actions()).createExpense(form(input))).errors).toBeDefined();
    expect(await db.expense.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(0);
  });

  it("без сесії та з чужим Origin нічого не змінюється", async () => {
    const { createExpense: create } = await actions();
    const input = fields();
    state.signedIn = false;
    await expect(create(form(input))).rejects.toThrow("redirect:/login");
    state.signedIn = true;
    state.origin = "https://evil.example";
    await expect(create(form(input))).rejects.toThrow("forbidden");
    expect(await db.expense.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(0);
  });

  it("запис незмінний і не видаляється, зокрема роллю застосунку", async () => {
    const { id } = await spend("2026-02-01", 100, "NOK");
    await expect(db.expense.update({ where: { id }, data: { amountMinor: 1 } })).rejects.toThrow("immutable");
    await expect(db.expense.delete({ where: { id } })).rejects.toThrow("immutable");

    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query(readFileSync("scripts/runtime-role.sql", "utf8"));
      await client.query("SET ROLE central_app");
      await expect(client.query('DELETE FROM "Expense" WHERE "id" = $1', [id])).rejects.toThrow("permission denied");
      await client.query('UPDATE "Expense" SET "voidedAt" = now(), "voidReason" = \'test\' WHERE "id" = $1', [id]);
      await expect(client.query('UPDATE "Expense" SET "voidedAt" = NULL, "voidReason" = NULL WHERE "id" = $1', [id])).rejects.toThrow("immutable");
    } finally {
      await client.end();
    }
  });
});
