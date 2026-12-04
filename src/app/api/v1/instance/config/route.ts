import { db } from "@/lib/db";
import { instanceRoute } from "@/modules/api/instance-route";

export const GET = instanceRoute(async ({ instance }) => {
  const found = await db.instance.findUniqueOrThrow({
    where: { id: instance.id },
    select: { configRevision: true, publicConfig: true, product: { select: { slug: true } } },
  });
  return Response.json({
    instanceId: instance.id,
    productSlug: found.product.slug,
    configRevision: found.configRevision,
    publicConfig: found.publicConfig,
  });
});
