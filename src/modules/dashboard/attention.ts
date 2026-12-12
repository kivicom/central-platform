import { db } from "../../lib/db";
import { formatDate } from "../../lib/format";
import { compareVersions } from "../catalog/manifest";
import { stateWhere } from "../subscriptions/state";

export type Attention = { key: string; level: "urgent" | "todo"; text: string; action: string; href: string };

const TRIAL_WARNING_DAYS = 14;
const LIMIT = 100;

/** Що потребує дії власника. Кожен пункт веде туди, де це роблять. */
export async function attention(now = new Date()): Promise<Attention[]> {
  const soon = new Date(now.getTime() + TRIAL_WARNING_DAYS * 24 * 60 * 60 * 1000);
  const trials = await db.subscription.findMany({
    where: { AND: [stateWhere("TRIAL", now), { trialEndsAt: { lte: soon } }] },
    include: { instance: { include: { customer: true } } },
    orderBy: { trialEndsAt: "asc" },
    take: LIMIT,
  });
  const instances = await db.instance.findMany({
    where: { status: "ACTIVE" },
    include: {
      productVersion: { select: { version: true } },
      product: { select: { versions: { select: { version: true } } } },
      deployments: { where: { status: { not: "ROLLED_BACK" } }, select: { status: true } },
    },
    orderBy: { createdAt: "desc" },
    take: LIMIT,
  });

  const items: Attention[] = [];
  for (const s of trials) {
    items.push({
      key: `trial-${s.id}`,
      level: "urgent",
      text: `${s.instance.name}: пробний період до ${formatDate(s.trialEndsAt!, s.instance.customer.timezone)}`,
      action: "Відкрити підписку",
      href: `/subscriptions/${s.id}`,
    });
  }
  for (const i of instances) {
    const status = i.deployments[0]?.status;
    const base = `/instances/${i.id}`;
    if (status === "FAILED") {
      items.push({ key: i.id, level: "urgent", text: `${i.name}: збій розгортання`, action: "Розібратися", href: `${base}?tab=deploy` });
    } else if (status !== "SUCCEEDED") {
      items.push({ key: i.id, level: "todo", text: `${i.name}: ще не запущений`, action: "Продовжити запуск", href: base });
    } else {
      const newer = i.product.versions
        .map((v) => v.version)
        .filter((v) => compareVersions(v, i.productVersion.version) > 0)
        .sort(compareVersions)
        .at(-1);
      if (newer) {
        items.push({ key: i.id, level: "todo", text: `${i.name}: доступна версія ${newer}`, action: "Оновити", href: `${base}/upgrade` });
      }
    }
  }
  return items.sort((a, b) => Number(b.level === "urgent") - Number(a.level === "urgent"));
}
