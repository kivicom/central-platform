import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, type Tx } from "../../src/lib/db";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { publishVersion } from "../../src/modules/catalog/service";
import { assignServer, reportStep, rollbackDeployment, startDeployment } from "../../src/modules/deployments/service";
import { STEPS } from "../../src/modules/deployments/steps";
import { addDomain, createInstance, removeDomain, setInstanceStatus, updateConfig } from "../../src/modules/instances/service";
import { createServer, setServerStatus, updateServer } from "../../src/modules/servers/service";

const run = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn);
let customerId = "";
let productId = "";
let counter = 0;

beforeAll(async () => {
  // База спільна з іншими файлами тестів, тому власні slug і назви.
  const manifest = JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8"));
  const parsed = parseManifest(JSON.stringify({ ...manifest, slug: "cp8-demo", name: "cp8" }), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  ({ productId } = await run((tx) =>
    publishVersion(tx, { ...parsed, targetSlug: "", expectedVersion: "", reason: "test", userId: "cp8" }),
  ));
  customerId = (await db.customer.create({ data: { businessName: "CP8", billingCurrency: "USD", timezone: "UTC" } })).id;
});
afterAll(() => db.$disconnect());

// demo-product разом із postgres: 1000 CPU, 768 MB RAM, 3072 MB disk.
const server = (memoryMb = 4096) =>
  run((tx) => createServer(tx, { name: `cp8-${++counter}`, cpuMillis: 8000, memoryMb, diskMb: 100_000 }));

async function instance() {
  const { id } = await run((tx) => createInstance(tx, { customerId, productId, name: `cp8-${++counter}` }));
  const { productVersionId } = await db.instance.findUniqueOrThrow({ where: { id } });
  await run((tx) => updateConfig(tx, id, { productVersionId, source: '{"title":"A"}' }));
  return { id, productVersionId };
}

const domain = (id: string) => run((tx) => addDomain(tx, id, `cp8-${++counter}.example.test`, "app"));

async function ready() {
  const { id: serverId } = await server();
  const created = await instance();
  await run((tx) => assignServer(tx, created.id, serverId));
  const { id: domainId } = await domain(created.id);
  return { ...created, serverId, domainId };
}

const start = (id: string) => run((tx) => startDeployment(tx, id));
const report = (instanceId: string, id: string, step: (typeof STEPS)[number], ok = true) =>
  run((tx) => reportStep(tx, instanceId, { id, step, ok, note: ok ? undefined : "помилка" }));

describe("ємність сервера", () => {
  it("паралельні призначення не перевищують ємність", async () => {
    const { id: serverId } = await server(900);
    const [a, b] = [await instance(), await instance()];
    const results = await Promise.allSettled([a, b].map((i) => run((tx) => assignServer(tx, i.id, serverId))));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.instance.count({ where: { serverId } })).toBe(1);
  });

  it("ємність не можна опустити нижче зайнятої, а сервер з instances не архівується", async () => {
    const { serverId } = await ready();
    const input = { name: `cp8-${++counter}`, cpuMillis: 8000, memoryMb: 100, diskMb: 100_000 };
    await expect(run((tx) => updateServer(tx, serverId, input))).rejects.toThrow(/бракує/);
    await expect(run((tx) => setServerStatus(tx, serverId, "ARCHIVED"))).rejects.toThrow(/активні instances/);
  });

  it("відновлення з архіву перевіряє ємність", async () => {
    const { id: serverId } = await server(900);
    const [a, b] = [await instance(), await instance()];
    await run((tx) => assignServer(tx, a.id, serverId));
    await run((tx) => setInstanceStatus(tx, a.id, "ARCHIVED"));
    await run((tx) => assignServer(tx, b.id, serverId));
    await expect(run((tx) => setInstanceStatus(tx, a.id, "ACTIVE"))).rejects.toThrow(/бракує/);
  });
});

describe("розгортання", () => {
  it("потребує сервер і домен компонента", async () => {
    const { id } = await instance();
    await expect(start(id)).rejects.toThrow(/призначте сервер/);
    await run(async (tx) => assignServer(tx, id, (await createServer(tx, { name: `cp8-${++counter}`, cpuMillis: 1000, memoryMb: 1000, diskMb: 4000 })).id));
    await expect(start(id)).rejects.toThrow(/додайте домен для: app/);
  });

  it("C-T05: збій посередині, повтор без дублів, підписка не створюється", async () => {
    const { id } = await ready();
    const { id: deploymentId } = await start(id);
    await expect(start(id)).rejects.toThrow(/вже є/);
    await report(id, deploymentId, "preflight");
    await report(id, deploymentId, "secrets");
    expect(await report(id, deploymentId, "database", false)).toBe("FAILED");

    // Повтор виконаного кроку не рухає лічильник.
    await expect(report(id, deploymentId, "secrets")).rejects.toThrow(/не очікується/);
    for (const step of STEPS.slice(2)) await report(id, deploymentId, step);

    expect(await db.deployment.findMany({ where: { instanceId: id } })).toMatchObject([
      { status: "SUCCEEDED", completedSteps: STEPS.length },
    ]);
    expect(await db.subscription.count({ where: { instanceId: id } })).toBe(0);
  });

  it("паралельний старт створює одне розгортання", async () => {
    const { id } = await ready();
    await Promise.allSettled([start(id), start(id)]);
    expect(await db.deployment.count({ where: { instanceId: id } })).toBe(1);
  });

  it("поки не відкочене, блокує архів, домен, сервер і зміну конфігурації", async () => {
    const { id, productVersionId, domainId } = await ready();
    const { id: deploymentId } = await start(id);
    const other = await server();
    const change = () => run((tx) => updateConfig(tx, id, { productVersionId, source: '{"title":"B"}' }));

    await expect(change()).rejects.toThrow(/триває розгортання/);
    await expect(run((tx) => setInstanceStatus(tx, id, "ARCHIVED"))).rejects.toThrow(/відкотіть/);
    await expect(run((tx) => removeDomain(tx, id, domainId))).rejects.toThrow(/відкотіть/);
    await expect(run((tx) => assignServer(tx, id, other.id))).rejects.toThrow(/відкотіть/);

    await run((tx) => rollbackDeployment(tx, id, deploymentId, "тест"));
    await expect(report(id, deploymentId, "preflight")).rejects.toThrow(/відкочено/);
    await change();
    await start(id);
    expect(await db.deployment.count({ where: { instanceId: id } })).toBe(2);
  });

  it("чуже розгортання через instance не відмітити; історію не змінити", async () => {
    const [a, b] = [await ready(), await ready()];
    const { id: deploymentId } = await start(a.id);
    await expect(report(b.id, deploymentId, "preflight")).rejects.toThrow(/не знайдено/);
    await report(a.id, deploymentId, "preflight");
    await expect(db.deploymentEvent.deleteMany({ where: { deploymentId } })).rejects.toThrow();
    await expect(db.deployment.delete({ where: { id: deploymentId } })).rejects.toThrow();
  });
});
