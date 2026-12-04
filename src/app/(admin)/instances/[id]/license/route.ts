import { db } from "@/lib/db";
import { requestMeta } from "@/lib/request";
import { currentEntitlements } from "@/modules/api/entitlements";
import { SigningUnavailable } from "@/modules/api/signing";
import { recordAudit } from "@/modules/audit/record";
import { requireOwner } from "@/modules/auth/guards";

/** Файл offline-ліцензії для instance з PERPETUAL. */
export async function GET(request: Request, { params }: RouteContext<"/instances/[id]/license">) {
  const session = await requireOwner();
  const { id } = await params;
  const license = await db.license.findFirst({
    where: { instanceId: id, revokedAt: null, mode: "PERPETUAL", instance: { status: "ACTIVE" } },
  });
  if (!license) return new Response("Чинної perpetual-ліцензії немає", { status: 404 });
  try {
    const { token } = await currentEntitlements(id);
    const body = token();
    await recordAudit({
      action: "license.export",
      actorType: "USER",
      actorId: session.user.id,
      targetType: "Instance",
      targetId: id,
      ...requestMeta(request.headers),
    });
    return new Response(body, {
      headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="license-${id}.jws"` },
    });
  } catch (error) {
    if (error instanceof SigningUnavailable) return new Response("Ключ підпису не налаштований", { status: 503 });
    throw error;
  }
}
