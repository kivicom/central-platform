import { db } from "@/lib/db";
import { instanceRoute } from "@/modules/api/instance-route";
import { stateAt } from "@/modules/subscriptions/state";

export const GET = instanceRoute(async ({ instance }) => {
  const found = await db.subscription.findFirst({
    where: { instanceId: instance.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return Response.json({
    status: found ? stateAt(found, new Date()) : "NONE",
    paidThrough: found?.paidThrough ?? null,
    graceUntil: found?.graceUntil ?? null,
    cancelAtPeriodEnd: found?.cancelAtPeriodEnd ?? false,
  });
});
