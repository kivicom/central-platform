import type { Tx } from "../../lib/db";

/** terms відсортовані за seq спаданням. Пізніша домовленість перекриває ранішу. */
export function termAt<T extends { effectiveFrom: Date }>(terms: T[], at: Date): T {
  return terms.find((t) => t.effectiveFrom <= at) ?? terms[terms.length - 1]!;
}

export const compatibleVersion = (tx: Tx, id: string) =>
  tx.planVersion.findUniqueOrThrow({ where: { id }, include: { features: { include: { feature: true } } } });
