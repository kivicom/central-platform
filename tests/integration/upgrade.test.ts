import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, type Tx } from "../../src/lib/db";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import {
  assignServer,
  reportStep,
  rollbackDeployment,
  startDeployment,
  upgradeInstance,
} from "../../src/modules/deployments/service";
import { STEPS } from "../../src/modules/deployments/steps";
import { addDomain, createInstance, updateConfig } from "../../src/modules/instances/service";
import { createServer } from "../../src/modules/servers/service";

const run = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn);
let customerId = "";
let productId = "";
let counter = 0;
const versions: Record<string, string> = {};

async function publish(version: string, expectedVersion: string) {
  const manifest = JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8"));
  const parsed = parseManifest(JSON.stringify({ ...manifest, slug: "bt17-demo", name: "bt17", version }), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const result = await run((tx) =>
    publishVersion(tx, { ...parsed, targetSlug: expectedVersion ? "bt17-demo" : "", expectedVersion, reason: "test", userId: "bt17" }),
  );
  const row = await db.productVersion.findFirstOrThrow({ where: { productId: result.productId, version } });
  versions[version] = row.id;
  return result.productId;
}

beforeAll(async () => {
  productId = await publish("1.0.0", "");
  await publish("1.1.0", "1.0.0");
  customerId = (await db.customer.create({ data: { businessName: "BT17", billingCurrency: "USD", timezone: "UTC" } })).id;
});
afterAll(() => db.$disconnect());

/** Розгорнутий і успішно завершений instance на версії 1.0.0. */
async function deployed() {
  const { id: serverId } = await run((tx) =>
    createServer(tx, { name: `bt17-${++counter}`, cpuMillis: 8000, memoryMb: 4096, diskMb: 100_000 }),
  );
  const { id } = await run((tx) => createInstance(tx, { customerId, productId, name: `bt17-${++counter}` }));
  await run((tx) => updateConfig(tx, id, { productVersionId: versions["1.0.0"], source: '{"title":"A"}' }));
  await run((tx) => assignServer(tx, id, serverId));
  await run((tx) => addDomain(tx, id, `bt17-${++counter}.example.test`, "app"));
  const { id: deploymentId } = await run((tx) => startDeployment(tx, id));
  for (const step of STEPS) await run((tx) => reportStep(tx, id, { id: deploymentId, step, ok: true }));
  return { id, deploymentId };
}

const upgrade = (id: string, version: string, extra: { allowDowngrade?: boolean; source?: string } = {}) =>
  run((tx) => upgradeInstance(tx, id, { productVersionId: versions[version], reason: "тест оновлення", allowDowngrade: false, ...extra }));

describe("оновлення розгорнутого instance", () => {
  it("змінює версію без відкоту розгортання і пише подію", async () => {
    const { id, deploymentId } = await deployed();
    const result = await upgrade(id, "1.1.0");
    expect(result).toMatchObject({ from: "1.0.0", to: "1.1.0", downgrade: false });
    expect((await db.instance.findUniqueOrThrow({ where: { id } })).productVersionId).toBe(versions["1.1.0"]);
    const deployment = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
    expect(deployment).toMatchObject({ status: "SUCCEEDED", productVersionId: versions["1.1.0"] });
    const events = await db.deploymentEvent.findMany({ where: { deploymentId, step: "upgrade" } });
    expect(events.map((e) => e.note)).toEqual(["1.0.0 → 1.1.0: тест оновлення"]);
    expect(await db.deployment.count({ where: { instanceId: id } })).toBe(1);
  });

  it("відкат на старішу версію лише з явним підтвердженням", async () => {
    const { id, deploymentId } = await deployed();
    await upgrade(id, "1.1.0");
    await expect(upgrade(id, "1.0.0")).rejects.toThrow(/підтвердіть відкат/);
    expect(await upgrade(id, "1.0.0", { allowDowngrade: true })).toMatchObject({ from: "1.1.0", to: "1.0.0", downgrade: true });
    expect(await db.deploymentEvent.count({ where: { deploymentId, step: "downgrade" } })).toBe(1);
  });

  it("відхиляє ту саму версію, чужу версію, незавершене й відкочене розгортання", async () => {
    const { id, deploymentId } = await deployed();
    await expect(upgrade(id, "1.0.0")).rejects.toThrow(/уже на цій версії/);
    await expect(run((tx) => upgradeInstance(tx, id, { productVersionId: "nope", reason: "тест", allowDowngrade: false }))).rejects.toThrow(
      /не належить/,
    );
    await run((tx) => rollbackDeployment(tx, id, deploymentId, "тест"));
    await expect(upgrade(id, "1.1.0")).rejects.toThrow(/розгортання немає/);
  });

  it("не чіпає розгортання, що ще триває", async () => {
    const { id: serverId } = await run((tx) =>
      createServer(tx, { name: `bt17-${++counter}`, cpuMillis: 8000, memoryMb: 4096, diskMb: 100_000 }),
    );
    const { id } = await run((tx) => createInstance(tx, { customerId, productId, name: `bt17-${++counter}` }));
    await run((tx) => updateConfig(tx, id, { productVersionId: versions["1.0.0"], source: '{"title":"A"}' }));
    await run((tx) => assignServer(tx, id, serverId));
    await run((tx) => addDomain(tx, id, `bt17-${++counter}.example.test`, "app"));
    await run((tx) => startDeployment(tx, id));
    await expect(upgrade(id, "1.1.0")).rejects.toThrow(/успішне розгортання/);
  });

  it("не пропускає конфігурацію, що не проходить схему нової версії", async () => {
    const { id } = await deployed();
    await expect(upgrade(id, "1.1.0", { source: '{"nope":1}' })).rejects.toThrow();
    expect((await db.instance.findUniqueOrThrow({ where: { id } })).productVersionId).toBe(versions["1.0.0"]);
  });

  it("паралельні оновлення дають один результат", async () => {
    const { id } = await deployed();
    const results = await Promise.allSettled([upgrade(id, "1.1.0"), upgrade(id, "1.1.0")]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });
});
