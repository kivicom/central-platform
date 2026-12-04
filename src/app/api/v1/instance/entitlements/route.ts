import { currentEntitlements } from "@/modules/api/entitlements";
import { instanceRoute } from "@/modules/api/instance-route";

export const GET = instanceRoute(async ({ instance, request }) => {
  const { token, etag } = await currentEntitlements(instance.id);
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  return Response.json({ token: token() }, { headers: { etag } });
});
