import { z } from "zod";

/** Звітний місяць «2027-01», календарний, у UTC. */
export const monthParam = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/).optional().catch(undefined);

export const monthOf = (date: Date) => date.toISOString().slice(0, 7);

/** [from, to): початок місяця та початок наступного. */
export function monthRange(month: string) {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return { gte: new Date(Date.UTC(year, number - 1, 1)), lt: new Date(Date.UTC(year, number, 1)) };
}
