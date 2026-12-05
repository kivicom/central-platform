import type { RecordStatus } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import type { Manifest } from "../catalog/manifest";
import { DATABASES } from "../deployments/databases";

export type Resources = { cpuMillis: number; memoryMb: number; diskMb: number };
export type ServerInput = Resources & { name: string };

const add = (a: Resources, b: Resources): Resources => ({
  cpuMillis: a.cpuMillis + b.cpuMillis,
  memoryMb: a.memoryMb + b.memoryMb,
  diskMb: a.diskMb + b.diskMb,
});
const none: Resources = { cpuMillis: 0, memoryMb: 0, diskMb: 0 };

/** Компоненти разом з їхніми БД. */
export function manifestResources(manifest: Manifest): Resources {
  return manifest.components
    .flatMap((c) => ("database" in c && c.database !== "none" ? [c.resources, DATABASES[c.database]] : [c.resources]))
    .reduce<Resources>(add, none);
}

/** Сума вимог активних instances сервера. */
export function allocated(manifests: Manifest[]): Resources {
  return manifests.map(manifestResources).reduce(add, none);
}

/** Блокує сервер до кінця транзакції: паралельні призначення не перевищать ємність. */
async function lockServer(tx: Tx, id: string) {
  const { count } = await tx.server.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "ACTIVE" } });
  if (!count) throw new UserError("сервер не знайдено або він в архіві");
  return tx.server.findUniqueOrThrow({ where: { id } });
}

/** Викликати ПІСЛЯ зміни в тій самій транзакції: перевищення відкочує її. */
export async function assertCapacity(tx: Tx, serverId: string) {
  const server = await lockServer(tx, serverId);
  const instances = await tx.instance.findMany({
    where: { serverId, status: "ACTIVE" },
    include: { productVersion: true },
  });
  const used = allocated(instances.map((i) => i.productVersion.manifest as Manifest));
  const over = (["cpuMillis", "memoryMb", "diskMb"] as const).filter((key) => used[key] > server[key]);
  if (over.length) {
    throw new UserError(`на сервері ${server.name} бракує: ${over.map((k) => `${k} ${used[k]} з ${server[k]}`).join(", ")}`);
  }
}

async function checkName(tx: Tx, name: string, exceptId?: string) {
  if (await tx.server.findFirst({ where: { name, id: { not: exceptId } } })) throw new UserError(`сервер ${name} уже є`);
}

export async function createServer(tx: Tx, input: ServerInput) {
  await checkName(tx, input.name);
  return tx.server.create({ data: input });
}

export async function updateServer(tx: Tx, id: string, input: ServerInput) {
  await lockServer(tx, id);
  await checkName(tx, input.name, id);
  await tx.server.update({ where: { id }, data: input });
  await assertCapacity(tx, id);
}

export async function setServerStatus(tx: Tx, id: string, status: RecordStatus) {
  const { count } = await tx.server.updateMany({ where: { id, status: { not: status } }, data: { status } });
  if (!count) throw new UserError("сервер не знайдено або статус уже встановлений");
  if (status === "ARCHIVED" && (await tx.instance.count({ where: { serverId: id, status: "ACTIVE" } }))) {
    throw new UserError("на сервері є активні instances");
  }
}
