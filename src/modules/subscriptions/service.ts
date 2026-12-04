import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import { checkFeatureSet } from "../catalog/feature-set";
import type { Manifest } from "../catalog/manifest";
import { lockCustomer } from "../customers/service";
import { lockInstance } from "../instances/service";
import { versionTerms } from "../plans/service";
import { compatibleVersion, termAt } from "./terms";
import { addDays } from "./period";
import { accessEnd, liveWhere, stateAt } from "./state";

export const DEFAULT_TRIAL_DAYS = 14;
export const DEFAULT_GRACE_DAYS = 7;

/** Блокує підписку до кінця транзакції: оплати й зміни однієї підписки йдуть по черзі. */
export async function lockSubscription(tx: Tx, id: string) {
  const { count } = await tx.subscription.updateMany({ where: { id }, data: { graceDays: { increment: 0 } } });
  if (!count) throw new UserError("підписку не знайдено");
  // Послідовно: кілька include в транзакції Prisma виконує паралельно на одному з'єднанні (pg@9 це забороняє).
  const subscription = await tx.subscription.findUniqueOrThrow({ where: { id } });
  const instance = await tx.instance.findUniqueOrThrow({ where: { id: subscription.instanceId } });
  const productVersion = await tx.productVersion.findUniqueOrThrow({ where: { id: instance.productVersionId } });
  const terms = await tx.subscriptionTerm.findMany({ where: { subscriptionId: id }, orderBy: { seq: "desc" } });
  return { ...subscription, instance: { ...instance, productVersion }, terms };
}

type Locked = Awaited<ReturnType<typeof lockSubscription>>;

function assertLive(subscription: Locked, now: Date) {
  if (stateAt(subscription, now) === "CANCELED") throw new UserError("договір уже завершений");
}

/** Нові умови можна взяти лише з останньої версії неархівного тарифу тієї ж валюти. */
async function offeredVersion(tx: Tx, planVersionId: string, currency: string, manifest: Manifest) {
  const found = await tx.planVersion.findUnique({ where: { id: planVersionId } });
  if (!found) throw new UserError("версію тарифу не знайдено");
  const plan = await tx.plan.findUniqueOrThrow({ where: { id: found.planId } });
  const version = await compatibleVersion(tx, planVersionId);
  if (plan.status !== "ACTIVE") throw new UserError("тариф в архіві");
  if (version.version !== plan.latestVersion) throw new UserError("це не остання версія тарифу");
  if (version.currency !== currency) {
    throw new UserError(`валюта тарифу ${version.currency} не збігається з валютою заказчика ${currency}`);
  }
  checkFeatureSet(manifest, versionTerms(version).features);
  return version;
}

export async function createSubscription(
  tx: Tx,
  input: { instanceId: string; planVersionId: string; trialDays: number; graceDays: number },
  now = new Date(),
) {
  const found = await tx.instance.findUnique({ where: { id: input.instanceId } });
  if (!found) throw new UserError("instance не знайдено");
  // Порядок блокувань: заказчик → instance → підписка.
  await lockCustomer(tx, found.customerId);
  const instance = await lockInstance(tx, found.id);
  if (instance.licenses[0]?.mode === "PERPETUAL") throw new UserError("instance має perpetual-ліцензію");

  const open = await tx.subscription.findFirst({ where: { instanceId: instance.id, endedAt: null } });
  if (open) {
    if (stateAt(open, now) !== "CANCELED") throw new UserError("у instance вже є чинна підписка");
    await tx.subscription.update({ where: { id: open.id }, data: { endedAt: accessEnd(open)! } });
  }

  const customer = await tx.customer.findUniqueOrThrow({ where: { id: instance.customerId } });
  const manifest = instance.productVersion.manifest as Manifest;
  const version = await offeredVersion(tx, input.planVersionId, customer.billingCurrency, manifest);
  if (version.productId !== instance.productId) throw new UserError("тариф іншого продукту");

  return tx.subscription.create({
    data: {
      instanceId: instance.id,
      customerId: customer.id,
      graceDays: input.graceDays,
      trialEndsAt: input.trialDays ? addDays(now, input.trialDays) : null,
      terms: { create: { planVersionId: version.id, effectiveFrom: now } },
    },
  });
}

async function voidOpenInvoices(tx: Tx, subscriptionId: string, now: Date) {
  await tx.invoice.updateMany({ where: { subscriptionId, status: "OPEN" }, data: { status: "VOID", voidedAt: now } });
}

/** Новий тариф діє з кінця оплаченого періоду (або trial); без пропорційного перерахунку. */
export async function changePlan(tx: Tx, id: string, planVersionId: string, now = new Date()) {
  const subscription = await lockSubscription(tx, id);
  assertLive(subscription, now);
  if (subscription.cancelAtPeriodEnd) throw new UserError("спершу відмініть скасування");
  if (await tx.invoice.count({ where: { subscriptionId: id, status: "OPEN" } })) {
    throw new UserError("спершу анулюйте відкритий рахунок");
  }
  const end = accessEnd(subscription);
  const effectiveFrom = end && end > now ? end : now;
  if (termAt(subscription.terms, effectiveFrom).planVersionId === planVersionId) {
    throw new UserError("ця версія тарифу вже чинна з цієї дати");
  }
  const manifest = subscription.instance.productVersion.manifest as Manifest;
  const current = await compatibleVersion(tx, termAt(subscription.terms, effectiveFrom).planVersionId);
  // Повернення на чинні умови (відміна запланованої зміни) дозволене навіть з архівного тарифу.
  const active = termAt(subscription.terms, now).planVersionId;
  const version =
    planVersionId === active
      ? await compatibleVersion(tx, planVersionId)
      : await offeredVersion(tx, planVersionId, current.currency, manifest);
  if (version.productId !== subscription.instance.productId) throw new UserError("тариф іншого продукту");
  await tx.subscriptionTerm.create({ data: { subscriptionId: id, planVersionId: version.id, effectiveFrom } });
  return { version: version.version, effectiveFrom };
}

export async function cancelAtPeriodEnd(tx: Tx, id: string, now = new Date()) {
  const subscription = await lockSubscription(tx, id);
  const state = stateAt(subscription, now);
  if (state !== "ACTIVE" && state !== "TRIAL") {
    throw new UserError("оплаченого періоду немає: завершіть договір одразу");
  }
  if (subscription.cancelAtPeriodEnd) throw new UserError("скасування вже заплановане");
  await tx.subscription.update({ where: { id }, data: { cancelAtPeriodEnd: true } });
  await voidOpenInvoices(tx, id, now);
}

export async function resume(tx: Tx, id: string, now = new Date()) {
  const subscription = await lockSubscription(tx, id);
  assertLive(subscription, now);
  if (!subscription.cancelAtPeriodEnd) throw new UserError("скасування не заплановане");
  await tx.subscription.update({ where: { id }, data: { cancelAtPeriodEnd: false } });
}

export async function endNow(tx: Tx, id: string, now = new Date()) {
  const subscription = await lockSubscription(tx, id);
  assertLive(subscription, now);
  await tx.subscription.update({ where: { id }, data: { endedAt: now } });
  await voidOpenInvoices(tx, id, now);
}

export const hasLiveSubscription = async (
  tx: Tx,
  where: { instanceId: string } | { customerId: string },
  now = new Date(),
) => (await tx.subscription.count({ where: { ...liveWhere(now), ...where } })) > 0;
