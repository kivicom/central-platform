import { recordHeartbeat } from "@/modules/api/ingest";
import { instanceRoute } from "@/modules/api/instance-route";

export const POST = instanceRoute(async ({ instance, body }) => {
  await recordHeartbeat(instance.id, await body());
  return new Response(null, { status: 202 });
});
