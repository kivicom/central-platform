import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import { addDays, DAY, paidPeriod } from "./period";
import { lockSubscription } from "./service";
import { accessEnd, stateAt } from "./state";
import { termAt } from "./terms";

const MAX_MINOR = 2_147_483_647;

export async function issueInvoice(
  tx: Tx,
  subscriptionId: string,
  input: { months: number; includeSetup: boolean },
  now = new Date(),
) {
  const subscription = await lockSubscription(tx, subscriptionId);
  if (stateAt(subscription, now) === "CANCELED") throw new UserError("договір уже завершений");
  if (subscription.cancelAtPeriodEnd) throw new UserError("заплановане скасування: спершу відмініть його");
  if (await tx.invoice.count({ where: { subscriptionId, status: "OPEN" } })) {
    throw new UserError("уже є неоплачений рахунок");
  }
  if (input.includeSetup && (await tx.invoice.count({ where: { subscriptionId, status: "PAID", setupMinor: { gt: 0 } } }))) {
    throw new UserError("підключення вже оплачене");
  }
  // Умови того періоду, який буде оплачений.
  const end = accessEnd(subscription);
  const { planVersionId } = termAt(subscription.terms, end && end > now ? end : now);
  const version = await tx.planVersion.findUniqueOrThrow({ where: { id: planVersionId } });
  const setupMinor = input.includeSetup ? version.setupMinor : 0;
  const amountMinor = input.months * version.monthlyMinor + setupMinor;
  if (amountMinor > MAX_MINOR) throw new UserError("сума завелика");
  return tx.invoice.create({
    data: {
      subscriptionId,
      customerId: subscription.customerId,
      planVersionId,
      months: input.months,
      monthlyMinor: version.monthlyMinor,
      setupMinor,
      amountMinor,
      currency: version.currency,
    },
  });
}

async function lockInvoice(tx: Tx, invoiceId: string) {
  const found = await tx.invoice.findUnique({ where: { id: invoiceId } });
  if (!found) throw new UserError("рахунок не знайдено");
  const subscription = await lockSubscription(tx, found.subscriptionId);
  // Перечитати після блокування: паралельна дія могла змінити статус.
  const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  return { invoice, subscription };
}

export async function voidInvoice(tx: Tx, invoiceId: string, now = new Date()) {
  const { invoice } = await lockInvoice(tx, invoiceId);
  if (invoice.status !== "OPEN") throw new UserError("анулювати можна лише неоплачений рахунок");
  await tx.invoice.update({ where: { id: invoiceId }, data: { status: "VOID", voidedAt: now } });
  return invoice;
}

export const normalizeReference = (value: string) => value.trim().replace(/\s+/g, " ").toUpperCase();

/** Одна транзакція: платіж, статус рахунку та продовження періоду. */
export async function registerPayment(
  tx: Tx,
  invoiceId: string,
  input: { amountMinor: number; reference: string; idempotencyKey: string; paidAt: Date },
  now = new Date(),
) {
  const { invoice, subscription } = await lockInvoice(tx, invoiceId);
  if (await tx.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } })) {
    throw new UserError("цю оплату вже зареєстровано");
  }
  if (invoice.status !== "OPEN") throw new UserError("рахунок уже оплачений або анульований");
  if (stateAt(subscription, now) === "CANCELED") throw new UserError("договір уже завершений");
  if (input.amountMinor !== invoice.amountMinor) {
    throw new UserError("сума не дорівнює сумі рахунку: часткові оплати не підтримуються");
  }
  if (input.paidAt > now) throw new UserError("дата оплати в майбутньому");
  if (input.paidAt.getTime() < now.getTime() - 366 * DAY) throw new UserError("дата оплати старша за рік");
  const reference = normalizeReference(input.reference);
  if (await tx.payment.findFirst({ where: { reference, reversedAt: null } })) {
    throw new UserError("платіж із таким reference уже зареєстрований");
  }

  const period = paidPeriod(subscription, input.paidAt, invoice.months);
  await tx.invoice.update({ where: { id: invoiceId }, data: { status: "PAID" } });
  await tx.payment.create({
    data: {
      invoiceId,
      subscriptionId: subscription.id,
      amountMinor: input.amountMinor,
      currency: invoice.currency,
      reference,
      idempotencyKey: input.idempotencyKey,
      paidAt: input.paidAt,
      periodStart: period.start,
      periodEnd: period.end,
      prevPeriodStart: subscription.periodStart,
      prevPaidThrough: subscription.paidThrough,
      prevAnchorDay: subscription.anchorDay,
      termSeq: subscription.terms[0]!.seq,
    },
  });
  await tx.subscription.update({
    where: { id: subscription.id },
    data: {
      periodStart: period.start,
      paidThrough: period.end,
      graceUntil: addDays(period.end, subscription.graceDays),
      anchorDay: period.anchorDay,
    },
  });
  return { subscriptionId: subscription.id, number: invoice.number, paidThrough: period.end };
}

/** Сторно помилкового запису: лише остання чинна оплата. Повернення коштів — CP-11. */
export async function reversePayment(tx: Tx, paymentId: string, reason: string, now = new Date()) {
  const found = await tx.payment.findUnique({ where: { id: paymentId } });
  if (!found) throw new UserError("платіж не знайдено");
  const { invoice, subscription } = await lockInvoice(tx, found.invoiceId);
  const latest = await tx.payment.findFirst({
    where: { subscriptionId: subscription.id, reversedAt: null },
    // paidThrough чинної підписки однозначно вказує на останню оплату.
    orderBy: { periodEnd: "desc" },
  });
  if (latest?.id !== paymentId) throw new UserError("сторнувати можна лише останню чинну оплату");
  if (subscription.terms[0]!.seq !== latest.termSeq) {
    throw new UserError("після цієї оплати змінювали тариф: сторно неможливе");
  }
  const paidThrough = latest.prevPaidThrough;
  const restored = { paidThrough, graceUntil: paidThrough && addDays(paidThrough, subscription.graceDays) };
  // Стан ПІСЛЯ відкату: заплановане скасування з меншим paidThrough уже могло настати.
  const closed = stateAt({ ...subscription, ...restored }, now) === "CANCELED";
  if (!closed && (await tx.invoice.count({ where: { subscriptionId: subscription.id, status: "OPEN" } }))) {
    throw new UserError("спершу анулюйте відкритий рахунок");
  }

  await tx.payment.update({ where: { id: paymentId }, data: { reversedAt: now, reversalReason: reason } });
  // Завершений договір не потребує нового рахунку до оплати.
  await tx.invoice.update({
    where: { id: invoice.id },
    data: closed ? { status: "VOID", voidedAt: now } : { status: "OPEN" },
  });
  await tx.subscription.update({
    where: { id: subscription.id },
    data: {
      periodStart: latest.prevPeriodStart,
      ...restored,
      anchorDay: latest.prevAnchorDay,
      // Без trial і оплат скасовувати «в кінці періоду» нічого.
      ...(!accessEnd({ paidThrough, trialEndsAt: subscription.trialEndsAt }) && { cancelAtPeriodEnd: false }),
    },
  });
  return { subscriptionId: subscription.id, number: invoice.number };
}
