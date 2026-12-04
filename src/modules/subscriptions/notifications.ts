import type { NotificationType } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { addDays, DAY } from "./period";
import { accessEnd } from "./state";

function typeFor(msLeft: number): NotificationType {
  if (msLeft <= DAY) return "DAYS_1";
  return msLeft <= 3 * DAY ? "DAYS_3" : "DAYS_7";
}

/**
 * Створює нагадування за 7/3/1 день. Повторний запуск нічого не дублює (unique-ключ);
 * після пропущених запусків створюється лише найтерміновіше.
 */
export async function createNotifications(client: Tx, now = new Date()): Promise<number> {
  const range = { gt: now, lte: addDays(now, 7) };
  const due = await client.subscription.findMany({
    where: {
      endedAt: null,
      cancelAtPeriodEnd: false,
      OR: [{ paidThrough: range }, { paidThrough: null, trialEndsAt: range }],
    },
  });
  const data = due.map((s) => {
    const periodEnd = accessEnd(s)!;
    return { subscriptionId: s.id, periodEnd, type: typeFor(periodEnd.getTime() - now.getTime()) };
  });
  const { count } = await client.notification.createMany({ data, skipDuplicates: true });
  return count;
}
