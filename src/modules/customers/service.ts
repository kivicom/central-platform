import type { RecordStatus } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import type { z } from "zod";
import { liveWhere } from "../subscriptions/state";
import type { customerFields } from "./schema";

type Fields = z.output<typeof customerFields>;

export async function updateCustomer(tx: Tx, id: string, fields: Fields): Promise<string[]> {
  // Блокування: паралельне створення підписки не пройде між перевіркою валюти та записом.
  await tx.customer.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "ACTIVE" } });
  const current = await tx.customer.findUnique({ where: { id } });
  if (!current) throw new UserError("заказчика не знайдено");
  if (current.status !== "ACTIVE") throw new UserError("заказчик в архіві");
  const changed = (Object.keys(fields) as (keyof Fields)[]).filter((key) => fields[key] !== current[key]);
  if (!changed.length) throw new UserError("нічого не змінилося");
  if (
    changed.includes("billingCurrency") &&
    (await tx.subscription.count({ where: { ...liveWhere(new Date()), customerId: id } }))
  ) {
    throw new UserError("валюту не можна змінити, доки є чинна підписка");
  }
  await tx.customer.update({ where: { id }, data: fields });
  return changed;
}

export async function setCustomerStatus(tx: Tx, id: string, status: RecordStatus) {
  // Спершу UPDATE: він блокує рядок, тож паралельне створення instance чекає (див. lockCustomer).
  const { count } = await tx.customer.updateMany({ where: { id, status: { not: status } }, data: { status } });
  if (!count) throw new UserError("статус уже встановлений");
  if (status === "ARCHIVED" && (await tx.instance.count({ where: { customerId: id, status: "ACTIVE" } }))) {
    throw new UserError("спершу архівуйте всі активні instances заказчика");
  }
}

/** Блокує активного заказчика до кінця транзакції. */
export async function lockCustomer(tx: Tx, id: string) {
  const { count } = await tx.customer.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "ACTIVE" } });
  if (!count) throw new UserError("заказчика не знайдено або він в архіві");
}
