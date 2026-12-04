import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Tx } from "../../src/lib/db";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import { setCustomerStatus, updateCustomer } from "../../src/modules/customers/service";
import { createInstance, setInstanceStatus, setLicense, updateConfig } from "../../src/modules/instances/service";
import { createPlan, publishPlan, saveDraft, setPlanStatus } from "../../src/modules/plans/service";
import { issueInvoice, registerPayment, reversePayment, voidInvoice } from "../../src/modules/subscriptions/billing";
import { createNotifications } from "../../src/modules/subscriptions/notifications";
import { addDays, addMonths, paidPeriod } from "../../src/modules/subscriptions/period";
import { listSubscriptions } from "../../src/modules/subscriptions/query";
import * as subs from "../../src/modules/subscriptions/service";
import { stateAt, STATES, stateWhere } from "../../src/modules/subscriptions/state";
import { termAt } from "../../src/modules/subscriptions/terms";

const state = vi.hoisted(() => ({ signedIn: true, origin: "http://localhost:3000" }));
vi.mock("../../src/modules/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? { user: { id: "sub-owner", role: "OWNER", status: "ACTIVE", twoFactorEnabled: true }, session: { id: "s" } }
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

const actions = () => import("../../src/app/(admin)/subscriptions/actions");
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const ok = { reason: "test reason", confirm: "on" };
const run = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn);
const at = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
const NOW = at("2027-01-10T12:00:00Z");

const manifest = (version: string, keys: string[]) => ({
  ...JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8")),
  slug: "cp5",
  name: "cp5",
  version,
  features: keys.map((key) => ({ key, type: "boolean", default: false })),
});
async function release(version: string, keys: string[], expected = "") {
  const parsed = parseManifest(JSON.stringify(manifest(version, keys)), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await run((tx) =>
    publishVersion(tx, { ...parsed, targetSlug: expected ? "cp5" : "", expectedVersion: expected, reason: "test", userId: "sub-owner" }),
  );
}
const product = () => db.product.findUniqueOrThrow({ where: { slug: "cp5" } });
const manifestVersion = async (version: string) =>
  db.productVersion.findUniqueOrThrow({ where: { productId_version: { productId: (await product()).id, version } } });

async function publishTariff(planId: string, monthlyMinor: number, features: string[], currency = "USD") {
  const { manifestVersion: current } = await product();
  const draft = await db.planDraft.findUnique({ where: { planId } });
  const productVersionId = (await manifestVersion(current)).id;
  await run((tx) =>
    saveDraft(tx, planId, draft?.revision ?? 0, {
      productVersionId,
      monthlyMinor,
      setupMinor: 15000,
      currency,
      features: Object.fromEntries(features.map((f) => [f, true as const])),
    }),
  );
  const saved = await db.planDraft.findUniqueOrThrow({ where: { planId } });
  const { version } = await run((tx) => publishPlan(tx, planId, { revision: saved.revision, reason: "test", userId: "sub-owner" }));
  return db.planVersion.findUniqueOrThrow({ where: { planId_version: { planId, version } } });
}
const newPlan = async (name: string) => (await run(async (tx) => createPlan(tx, { productId: (await product()).id, name }))).id;

let counter = 0;
async function newInstance(billingCurrency = "USD") {
  const customer = await db.customer.create({
    data: { businessName: `cp5 customer ${++counter}`, billingCurrency, timezone: "Europe/Kyiv" },
  });
  const { id } = await run(async (tx) =>
    createInstance(tx, { customerId: customer.id, productId: (await product()).id, name: `cp5 instance ${counter}` }),
  );
  return { id, customerId: customer.id };
}

let basicPlan: string, proPlan: string, basic: string, pro: string;

async function newSubscription(options: { trialDays?: number; planVersionId?: string; now?: Date } = {}) {
  const instance = await newInstance();
  const { id } = await run((tx) =>
    subs.createSubscription(
      tx,
      { instanceId: instance.id, planVersionId: options.planVersionId ?? basic, trialDays: options.trialDays ?? 0, graceDays: 7 },
      options.now ?? NOW,
    ),
  );
  return { id, instance };
}
const load = (id: string) =>
  db.subscription.findUniqueOrThrow({ where: { id }, include: { terms: { orderBy: { seq: "desc" } } } });
const invoiceFor = (id: string, months = 1, includeSetup = false, now = NOW) =>
  run((tx) => issueInvoice(tx, id, { months, includeSetup }, now));
async function pay(subscriptionId: string, paidAt: Date, now = paidAt, months = 1) {
  const invoice = await invoiceFor(subscriptionId, months, false, now);
  const key = randomUUID();
  await run((tx) =>
    registerPayment(tx, invoice.id, { amountMinor: invoice.amountMinor, reference: key, idempotencyKey: key, paidAt }, now),
  );
  return { invoice, payment: await db.payment.findUniqueOrThrow({ where: { idempotencyKey: key } }) };
}
const reverse = (paymentId: string, now: Date) => run((tx) => reversePayment(tx, paymentId, "помилка", now));

beforeAll(async () => {
  await release("1.0.0", ["booking", "cashbox"]);
  basicPlan = await newPlan("Basic");
  proPlan = await newPlan("Pro");
  basic = (await publishTariff(basicPlan, 2500, ["booking"])).id;
  pro = (await publishTariff(proPlan, 4900, ["booking", "cashbox"])).id;
});
beforeEach(() => {
  state.signedIn = true;
  state.origin = "http://localhost:3000";
});
afterAll(() => db.$disconnect());

describe("періоди", () => {
  it.each([
    ["2027-01-31", 1, 31, "2027-02-28"],
    ["2027-02-28", 1, 31, "2027-03-31"],
    ["2028-01-31", 1, 31, "2028-02-29"],
    ["2027-11-15", 3, 15, "2028-02-15"],
  ])("%s + %i міс.", (start, months, anchor, end) => {
    expect(addMonths(at(start), months, anchor)).toEqual(at(end));
  });

  const paid = { trialEndsAt: null, paidThrough: at("2027-02-28"), graceUntil: at("2027-03-07"), anchorDay: 31 };
  it.each([
    ["достроково", "2027-02-01", "2027-02-28", "2027-03-31"],
    ["в grace", "2027-03-06", "2027-02-28", "2027-03-31"],
    ["після grace", "2027-03-07", "2027-03-07", "2027-04-07"],
  ])("оплата %s", (_, paidAt, start, end) => {
    expect(paidPeriod(paid, at(paidAt), 1)).toMatchObject({ start: at(start), end: at(end) });
  });

  it("під час trial період починається з його кінця, після — з оплати", () => {
    const trial = { trialEndsAt: at("2027-01-20"), paidThrough: null, graceUntil: null, anchorDay: null };
    expect(paidPeriod(trial, at("2027-01-12"), 1).start).toEqual(at("2027-01-20"));
    expect(paidPeriod(trial, at("2027-01-25"), 1).start).toEqual(at("2027-01-25"));
  });
});

describe("стани", () => {
  it("TRIAL → SUSPENDED без grace; PENDING без trial", async () => {
    const trial = await load((await newSubscription({ trialDays: 14 })).id);
    expect(stateAt(trial, NOW)).toBe("TRIAL");
    expect(stateAt(trial, addDays(NOW, 14))).toBe("SUSPENDED");
    expect(stateAt(await load((await newSubscription()).id), NOW)).toBe("PENDING");
  });

  it("ACTIVE → PAST_DUE → SUSPENDED → ACTIVE на точних межах", async () => {
    const { id } = await newSubscription();
    await pay(id, at("2027-01-10"), NOW);
    let s = await load(id);
    expect(s.paidThrough).toEqual(at("2027-02-10"));
    const before = (d: Date) => new Date(d.getTime() - 1);
    expect(stateAt(s, before(s.paidThrough!))).toBe("ACTIVE");
    expect(stateAt(s, s.paidThrough!)).toBe("PAST_DUE");
    expect(stateAt(s, before(s.graceUntil!))).toBe("PAST_DUE");
    expect(stateAt(s, s.graceUntil!)).toBe("SUSPENDED");
    await pay(id, at("2027-03-01"), at("2027-03-01"));
    s = await load(id);
    expect(stateAt(s, at("2027-03-01"))).toBe("ACTIVE");
    expect(s.periodStart).toEqual(at("2027-03-01"));
    expect(s.paidThrough).toEqual(at("2027-04-01"));
  });

  it("скасування в кінці періоду зберігає доступ і не приймає нові рахунки", async () => {
    const { id, instance } = await newSubscription();
    await pay(id, at("2027-01-10"), NOW);
    const open = await invoiceFor(id);
    await run((tx) => subs.cancelAtPeriodEnd(tx, id, NOW));
    const s = await load(id);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: open.id } })).status).toBe("VOID");
    expect(stateAt(s, at("2027-02-09"))).toBe("ACTIVE");
    expect(stateAt(s, at("2027-02-10"))).toBe("CANCELED");
    await expect(invoiceFor(id)).rejects.toThrow("скасування");
    await run((tx) => subs.resume(tx, id, NOW));
    await run((tx) => subs.cancelAtPeriodEnd(tx, id, NOW));
    await expect(run((tx) => subs.resume(tx, id, at("2027-02-11")))).rejects.toThrow("завершений");
    // Після кінця періоду можна створити нову: стара закривається датою кінця.
    const next = await run((tx) =>
      subs.createSubscription(tx, { instanceId: instance.id, planVersionId: basic, trialDays: 0, graceDays: 7 }, at("2027-02-11")),
    );
    expect(next.id).not.toBe(id);
    expect((await load(id)).endedAt).toEqual(at("2027-02-10"));
  });

  it("умови пошуку в БД збігаються зі stateAt", async () => {
    await newSubscription({ trialDays: 3 });
    const ended = await newSubscription();
    await run((tx) => subs.endNow(tx, ended.id, NOW));
    const canceledTrial = await newSubscription({ trialDays: 14 });
    await run((tx) => subs.cancelAtPeriodEnd(tx, canceledTrial.id, NOW));
    const all = await db.subscription.findMany();
    for (const days of [0, 3, 14, 30, 31, 35, 38, 60, 400]) {
      const now = addDays(NOW, days);
      for (const wanted of STATES) {
        const found = await db.subscription.findMany({ where: stateWhere(wanted, now), select: { id: true } });
        expect(found.map((s) => s.id).sort(), `${wanted} +${days}`).toEqual(
          all.filter((s) => stateAt(s, now) === wanted).map((s) => s.id).sort(),
        );
      }
    }
    expect((await listSubscriptions({ page: 1, q: "cp5 customer", state: "CANCELED" })).total).toBeGreaterThan(0);
  });
});

describe("C-T01: повтор реєстрації платежу", () => {
  const fields = (invoiceId: string, extra: Record<string, string> = {}) => ({
    id: invoiceId,
    amount: "25.00",
    reference: `ref-${invoiceId}`,
    idempotencyKey: randomUUID(),
    paidAt: new Date().toISOString().slice(0, 10),
    ...ok,
    ...extra,
  });
  async function openInvoice() {
    const { id } = await newSubscription({ now: new Date() });
    return invoiceFor(id, 1, false, new Date());
  }
  const counts = async (subscriptionId: string) => ({
    payments: await db.payment.count({ where: { subscriptionId } }),
    audit: await db.auditLog.count({ where: { targetId: subscriptionId, action: "payment.register" } }),
  });

  it("та сама форма двічі і паралельно: один платіж, одне продовження", async () => {
    const { registerPayment: action } = await actions();
    const invoice = await openInvoice();
    const data = fields(invoice.id);
    const results = await Promise.all([action(form(data)), action(form(data)), action(form(data))]);
    expect(results.filter((r) => !r.errors)).toHaveLength(1);
    const first = await load(invoice.subscriptionId);
    expect((await action(form(data))).errors?.join()).toContain("вже зареєстровано");
    expect((await action(form(fields(invoice.id, { reference: "інший" })))).errors?.join()).toContain("уже оплачений");
    expect((await load(invoice.subscriptionId)).paidThrough).toEqual(first.paidThrough);
    expect(await counts(invoice.subscriptionId)).toEqual({ payments: 1, audit: 1 });
  });

  it("той самий reference на іншому рахунку відхиляється, регістр не важить", async () => {
    const { registerPayment: action } = await actions();
    const [a, b] = [await openInvoice(), await openInvoice()];
    expect((await action(form(fields(a.id, { reference: "abc-1" })))).errors).toBeUndefined();
    expect((await action(form(fields(b.id, { reference: " ABC-1 " })))).errors?.join()).toContain("reference");
    expect(await counts(b.subscriptionId)).toEqual({ payments: 0, audit: 0 });
  });

  it("часткова оплата, переплата, майбутня дата, без підтвердження, без сесії", async () => {
    const { registerPayment: action } = await actions();
    const invoice = await openInvoice();
    const invalid: Record<string, string>[] = [{ amount: "24.99" }, { amount: "25.01" }, { paidAt: "2999-01-01" }, { confirm: "" }];
    for (const extra of invalid) {
      expect((await action(form(fields(invoice.id, extra)))).errors, JSON.stringify(extra)).toBeDefined();
    }
    state.signedIn = false;
    await expect(action(form(fields(invoice.id)))).rejects.toThrow("redirect:/login");
    state.signedIn = true;
    state.origin = "https://evil.example";
    await expect(action(form(fields(invoice.id)))).rejects.toThrow("forbidden");
    expect(await counts(invoice.subscriptionId)).toEqual({ payments: 0, audit: 0 });
  });
});

describe("рахунки та сторно", () => {
  it("один відкритий рахунок; підключення оплачується один раз", async () => {
    const { id } = await newSubscription();
    const first = await invoiceFor(id, 3, true);
    expect(first.amountMinor).toBe(3 * 2500 + 15000);
    await expect(invoiceFor(id)).rejects.toThrow("неоплачений");
    await run((tx) => voidInvoice(tx, first.id, NOW));
    const second = await invoiceFor(id, 1, true);
    await run((tx) =>
      registerPayment(tx, second.id, { amountMinor: second.amountMinor, reference: randomUUID(), idempotencyKey: randomUUID(), paidAt: NOW }, NOW),
    );
    await expect(invoiceFor(id, 1, true)).rejects.toThrow("підключення");
  });

  it("сторно відновлює період, звільняє reference і стосується лише останньої оплати", async () => {
    const { id } = await newSubscription();
    const first = await pay(id, at("2027-01-10"), NOW);
    const second = await pay(id, at("2027-01-11"), at("2027-01-11"));
    expect((await load(id)).paidThrough).toEqual(at("2027-03-10"));
    await expect(reverse(first.payment.id, at("2027-01-12"))).rejects.toThrow("останню");
    await reverse(second.payment.id, at("2027-01-12"));
    expect((await load(id)).paidThrough).toEqual(at("2027-02-10"));
    await expect(reverse(second.payment.id, at("2027-01-12"))).rejects.toThrow("останню");
    await run((tx) =>
      registerPayment(
        tx,
        second.invoice.id,
        { amountMinor: 2500, reference: second.payment.reference, idempotencyKey: randomUUID(), paidAt: at("2027-01-11") },
        at("2027-01-12"),
      ),
    );
    expect((await load(id)).paidThrough).toEqual(at("2027-03-10"));
    expect(await db.payment.count({ where: { subscriptionId: id } })).toBe(3);
  });

  it("сторно єдиної оплати повертає PENDING; у завершеному договорі рахунок анулюється", async () => {
    const a = await newSubscription();
    const paidA = await pay(a.id, at("2027-01-10"), NOW);
    await reverse(paidA.payment.id, NOW);
    expect(await load(a.id)).toMatchObject({ paidThrough: null, graceUntil: null, periodStart: null, anchorDay: null });

    const b = await newSubscription();
    const paidB = await pay(b.id, at("2027-01-10"), NOW);
    await run((tx) => subs.endNow(tx, b.id, NOW));
    await reverse(paidB.payment.id, NOW);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: paidB.invoice.id } })).status).toBe("VOID");
  });
});

describe("C-T03 і правила тарифів", () => {
  it("нова версія тарифу не змінює договір; downgrade діє з кінця періоду, дані лишаються", async () => {
    const plan = await newPlan("Change");
    const v1 = await publishTariff(plan, 4900, ["booking", "cashbox"]);
    const { id, instance } = await newSubscription({ planVersionId: v1.id });
    const paid = await pay(id, at("2027-01-10"), NOW);
    const configBefore = await db.instance.findUniqueOrThrow({ where: { id: instance.id } });

    const v2 = await publishTariff(plan, 9900, ["booking"]);
    expect((await invoiceFor(id)).monthlyMinor).toBe(4900);
    await expect(run((tx) => subs.changePlan(tx, id, basic, NOW))).rejects.toThrow("рахунок");
    const open = await db.invoice.findFirstOrThrow({ where: { subscriptionId: id, status: "OPEN" } });
    await run((tx) => voidInvoice(tx, open.id, NOW));
    await expect(newSubscription({ planVersionId: v1.id })).rejects.toThrow("остання версія");

    await run((tx) => subs.changePlan(tx, id, basic, NOW));
    const s = await load(id);
    expect(termAt(s.terms, at("2027-02-09")).planVersionId).toBe(v1.id);
    expect(termAt(s.terms, at("2027-02-10")).planVersionId).toBe(basic);
    await expect(reverse(paid.payment.id, NOW)).rejects.toThrow("тариф");
    expect((await invoiceFor(id)).monthlyMinor).toBe(2500);

    expect(await db.planVersion.findUniqueOrThrow({ where: { id: v1.id } })).toEqual(v1);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: paid.invoice.id } })).monthlyMinor).toBe(4900);
    expect(await db.instance.findUniqueOrThrow({ where: { id: instance.id } })).toEqual(configBefore);
    expect(v2.monthlyMinor).toBe(9900);
  });

  it("запланований downgrade можна відмінити, навіть коли тариф уже в архіві", async () => {
    const plan = await newPlan("Archived");
    const v1 = await publishTariff(plan, 3000, ["booking"]);
    const { id } = await newSubscription({ planVersionId: v1.id });
    await pay(id, at("2027-01-10"), NOW);
    await run((tx) => setPlanStatus(tx, plan, "ARCHIVED"));
    await expect(newSubscription({ planVersionId: v1.id })).rejects.toThrow("архіві");
    expect((await invoiceFor(id)).monthlyMinor).toBe(3000);
    const open = await db.invoice.findFirstOrThrow({ where: { subscriptionId: id, status: "OPEN" } });
    await run((tx) => voidInvoice(tx, open.id, NOW));
    await run((tx) => subs.changePlan(tx, id, basic, NOW));
    await run((tx) => subs.changePlan(tx, id, v1.id, NOW));
    expect(termAt((await load(id)).terms, at("2027-03-01")).planVersionId).toBe(v1.id);
  });

  it("валюта, друга підписка, perpetual, архів, зміна валюти заказчика", async () => {
    const uah = await newInstance("UAH");
    const input = { planVersionId: basic, trialDays: 0, graceDays: 7 };
    await expect(run((tx) => subs.createSubscription(tx, { ...input, instanceId: uah.id }))).rejects.toThrow("валюта");

    const { id, instance } = await newSubscription({ now: new Date() });
    await expect(run((tx) => subs.createSubscription(tx, { ...input, instanceId: instance.id }))).rejects.toThrow("вже є");
    await expect(run((tx) => setLicense(tx, instance.id, "PERPETUAL", { booking: true }))).rejects.toThrow("підписку");
    await expect(run((tx) => setInstanceStatus(tx, instance.id, "ARCHIVED"))).rejects.toThrow("підписку");
    const customer = await db.customer.findUniqueOrThrow({ where: { id: instance.customerId } });
    const { businessName, timezone, contactName, email, phone, telegram } = customer;
    const fields = { businessName, timezone, contactName, email, phone, telegram, billingCurrency: "EUR" };
    await expect(run((tx) => updateCustomer(tx, customer.id, fields))).rejects.toThrow("валюту");

    await run((tx) => subs.endNow(tx, id));
    await run((tx) => setInstanceStatus(tx, instance.id, "ARCHIVED"));
    await run((tx) => setCustomerStatus(tx, customer.id, "ARCHIVED"));

    const perpetual = await newInstance();
    await run((tx) => setLicense(tx, perpetual.id, "PERPETUAL", { booking: true }));
    await expect(run((tx) => subs.createSubscription(tx, { ...input, instanceId: perpetual.id }))).rejects.toThrow("perpetual");
  });

  it("manifest instance має підтримувати features договору", async () => {
    const { instance } = await newSubscription({ planVersionId: pro, now: new Date() });
    await release("1.1.0", ["booking"], "1.0.0");
    const next = await manifestVersion("1.1.0");
    await expect(
      run((tx) => updateConfig(tx, instance.id, { productVersionId: next.id, source: "" })),
    ).rejects.toThrow("cashbox");
    // Новий instance бере 1.1.0: тариф із cashbox йому не підходить, без cashbox — підходить.
    const fresh = await newInstance();
    const input = { instanceId: fresh.id, trialDays: 0, graceDays: 7 };
    await expect(run((tx) => subs.createSubscription(tx, { ...input, planVersionId: pro }))).rejects.toThrow("cashbox");
    await run((tx) => subs.createSubscription(tx, { ...input, planVersionId: basic }));
  });
});

describe("сповіщення", () => {
  it("за 7/3/1 день без дублів; після пропуску — лише найтерміновіше", async () => {
    const start = at("2030-01-01");
    const { id } = await newSubscription({ trialDays: 10, now: start });
    const types = async (subscriptionId: string) =>
      (await db.notification.findMany({ where: { subscriptionId }, orderBy: { type: "asc" } })).map((n) => n.type);

    await createNotifications(db, addDays(start, 2));
    expect(await types(id)).toEqual([]);
    for (const day of [3, 3, 4, 7, 9]) {
      await createNotifications(db, addDays(start, day));
    }
    expect(await types(id)).toEqual(["DAYS_7", "DAYS_3", "DAYS_1"]);
    expect(await createNotifications(db, addDays(start, 9))).toBe(0);

    const late = await newSubscription({ trialDays: 10, now: start });
    await createNotifications(db, addDays(start, 9.5));
    expect(await types(late.id)).toEqual(["DAYS_1"]);
  });
});

describe("захист у БД", () => {
  it("історію не переписати й не видалити", async () => {
    const { id } = await newSubscription();
    await pay(id, at("2027-01-10"), NOW);
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      for (const sql of [
        'UPDATE "Payment" SET "amountMinor" = 1',
        'UPDATE "Invoice" SET "amountMinor" = 1',
        'DELETE FROM "Payment"',
        'DELETE FROM "Invoice"',
        'DELETE FROM "Subscription"',
        'UPDATE "SubscriptionTerm" SET "effectiveFrom" = now()',
      ]) {
        await expect(client.query(sql), sql).rejects.toThrow("immutable");
      }
      await client.query(readFileSync("scripts/runtime-role.sql", "utf8"));
      await client.query("SET ROLE central_app");
      for (const sql of ['DELETE FROM "Payment"', 'DELETE FROM "Invoice"', 'DELETE FROM "Notification"', 'UPDATE "SubscriptionTerm" SET "seq" = 0']) {
        await expect(client.query(sql), sql).rejects.toThrow("permission denied");
      }
    } finally {
      await client.end();
    }
    // Застосунок із обмеженою роллю має отримувати номери з sequence.
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      await app.query("SET ROLE central_app");
      await app.query(`SELECT nextval(pg_get_serial_sequence('"Invoice"', 'number'))`);
    } finally {
      await app.end();
    }
  });
});
