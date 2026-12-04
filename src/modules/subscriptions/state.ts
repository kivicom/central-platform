import type { Prisma } from "../../generated/prisma/client";

export const STATES = ["PENDING", "TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELED"] as const;
export type State = (typeof STATES)[number];

export type Facts = {
  trialEndsAt: Date | null;
  paidThrough: Date | null;
  graceUntil: Date | null;
  cancelAtPeriodEnd: boolean;
  endedAt: Date | null;
};

/** Кінець оплаченого періоду або trial. null — ще нічого не надано. */
export const accessEnd = (s: Pick<Facts, "paidThrough" | "trialEndsAt">) => s.paidThrough ?? s.trialEndsAt;

/** Єдине джерело стану. Умови для пошуку в БД — stateWhere нижче, їх звіряє тест. */
export function stateAt(s: Facts, now: Date): State {
  const end = accessEnd(s);
  if (s.endedAt || (s.cancelAtPeriodEnd && end && now >= end)) return "CANCELED";
  if (s.paidThrough) {
    if (now < s.paidThrough) return "ACTIVE";
    return now < s.graceUntil! ? "PAST_DUE" : "SUSPENDED";
  }
  if (!s.trialEndsAt) return "PENDING";
  return now < s.trialEndsAt ? "TRIAL" : "SUSPENDED";
}

export const accessMode = (state: State) =>
  state === "TRIAL" || state === "ACTIVE" || state === "PAST_DUE" ? "FULL" : "SAFE";

/** Договір не завершений. Умови позитивні: NOT над nullable-полями в SQL губить рядки. */
export const liveWhere = (now: Date) =>
  ({
    endedAt: null,
    OR: [
      { cancelAtPeriodEnd: false },
      { paidThrough: { gt: now } },
      { paidThrough: null, trialEndsAt: { gt: now } },
    ],
  }) satisfies Prisma.SubscriptionWhereInput;

export function stateWhere(state: State, now: Date): Prisma.SubscriptionWhereInput {
  if (state === "CANCELED") {
    return {
      OR: [
        { endedAt: { not: null } },
        { cancelAtPeriodEnd: true, paidThrough: { lte: now } },
        { cancelAtPeriodEnd: true, paidThrough: null, trialEndsAt: { lte: now } },
      ],
    };
  }
  const where: Record<Exclude<State, "CANCELED">, Prisma.SubscriptionWhereInput> = {
    PENDING: { paidThrough: null, trialEndsAt: null },
    TRIAL: { paidThrough: null, trialEndsAt: { gt: now } },
    ACTIVE: { paidThrough: { gt: now } },
    PAST_DUE: { paidThrough: { lte: now }, graceUntil: { gt: now } },
    SUSPENDED: { OR: [{ paidThrough: null, trialEndsAt: { lte: now } }, { graceUntil: { lte: now } }] },
  };
  return { AND: [liveWhere(now), where[state]] };
}
