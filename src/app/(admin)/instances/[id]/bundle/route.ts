import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "@/lib/db";
import { appOrigin } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { tar } from "@/lib/tar";
import { requireOwner } from "@/modules/auth/guards";
import { publicKeyEntry, SigningUnavailable } from "@/modules/api/signing";
import type { Manifest } from "@/modules/catalog/manifest";
import { buildBundle, projectName } from "@/modules/deployments/bundle";

const asset = (name: string) => readFile(join(process.cwd(), "deploy", name), "utf8");

/** Файли запуску для чинного розгортання. Значень секретів тут немає. */
export async function GET(_: Request, { params }: RouteContext<"/instances/[id]/bundle">) {
  await requireOwner();
  const { id } = await params;
  const instance = await db.instance.findFirst({
    where: { id, status: "ACTIVE", deployments: { some: { status: { not: "ROLLED_BACK" } } } },
    include: { productVersion: true },
  });
  if (!instance) return new Response("Спершу почніть розгортання", { status: 404 });
  const domains = await db.domain.findMany({ where: { instanceId: id } });
  let publicKeys: string | null = null;
  try {
    publicKeys = publicKeyEntry();
  } catch (error) {
    if (!(error instanceof SigningUnavailable)) throw error;
  }
  try {
    const files = buildBundle({
      instanceId: id,
      manifest: instance.productVersion.manifest as Manifest,
      publicConfig: (instance.publicConfig ?? {}) as Record<string, unknown>,
      domains,
      ...(publicKeys && { central: { baseUrl: appOrigin, publicKeys } }),
    });
    files.push(
      { name: "provision.sh", content: await asset("provision.sh"), mode: 0o755 },
      { name: "README.md", content: await asset("README.md") },
    );
    return new Response(new Uint8Array(tar(files)), {
      headers: { "content-type": "application/x-tar", "content-disposition": `attachment; filename="${projectName(id)}.tar"` },
    });
  } catch (error) {
    if (error instanceof UserError) return new Response(error.message, { status: 409 });
    throw error;
  }
}
