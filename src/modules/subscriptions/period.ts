export const DAY = 86_400_000;
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

/** Календарні місяці в UTC. anchorDay тримає день: 31.01 → 28.02 → 31.03. */
export function addMonths(start: Date, months: number, anchorDay: number): Date {
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const result = new Date(start);
  result.setUTCFullYear(year, month, Math.min(anchorDay, lastDay));
  return result;
}

type Current = {
  trialEndsAt: Date | null;
  paidThrough: Date | null;
  graceUntil: Date | null;
  anchorDay: number | null;
};

/**
 * Період, який оплачує платіж. Вирішує дата фактичної оплати, а не час внесення запису:
 * достроково або в grace — від paidThrough; під час trial — від його кінця; інакше від paidAt.
 */
export function paidPeriod(s: Current, paidAt: Date, months: number) {
  let start = paidAt;
  let anchorDay = paidAt.getUTCDate();
  if (s.paidThrough && (paidAt < s.paidThrough || paidAt < s.graceUntil!)) {
    start = s.paidThrough;
    anchorDay = s.anchorDay!;
  } else if (!s.paidThrough && s.trialEndsAt && paidAt < s.trialEndsAt) {
    start = s.trialEndsAt;
    anchorDay = start.getUTCDate();
  }
  return { start, end: addMonths(start, months, anchorDay), anchorDay };
}
