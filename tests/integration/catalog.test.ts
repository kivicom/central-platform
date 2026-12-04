import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../src/lib/db";

// Тут перевіряється каталог. Сам вхід і сесії — в auth.test.ts.
const state = vi.hoisted(() => ({ signedIn: true, origin: "http://localhost:3000" }));
vi.mock("../../src/modules/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? {
              user: { id: "catalog-owner", role: "OWNER", status: "ACTIVE", twoFactorEnabled: true },
              session: { id: "s" },
            }
          : null,
    },
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: state.origin }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

const actions = () => import("../../src/app/(admin)/products/actions");
const demo = () => JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8"));

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

/** Той самий шлях, що й в UI: preview, потім підтвердження. */
async function prepare(manifest: unknown, targetSlug = "") {
  const source = JSON.stringify(manifest);
  const { preview, errors } = await (await actions()).previewManifest(form({ source, targetSlug }));
  if (!preview) throw new Error(errors?.join("; "));
  const fields = {
    source,
    targetSlug,
    sha256: preview.sha256,
    expectedVersion: preview.expectedVersion,
    reason: "test publication",
    confirm: "on",
  };
  return { preview, fields };
}
const publish = async (fields: Record<string, string>) => (await actions()).publishManifest(form(fields));

const product = (slug: string) => db.product.findUnique({ where: { slug } });

beforeEach(() => {
  state.signedIn = true;
  state.origin = "http://localhost:3000";
});
afterAll(() => db.$disconnect());

describe("приймання CP-02", () => {
  it("три продукти реєструються без змін схеми та коду", async () => {
    for (const name of ["beautytech", "legaltech", "demo-product"]) {
      const manifest = JSON.parse(readFileSync(`examples/manifests/${name}.json`, "utf8"));
      const { fields } = await prepare(manifest);
      await expect(publish(fields)).rejects.toThrow(`redirect:/products/${manifest.slug}`);
      const row = await db.product.findUniqueOrThrow({
        where: { slug: manifest.slug },
        include: { features: true },
      });
      expect(row.features).toHaveLength(manifest.features.length);
    }
    expect(await db.auditLog.count({ where: { action: "product.register" } })).toBe(3);
  });
});

describe("доступ", () => {
  const manifest = () => ({ ...demo(), slug: "blocked" });

  it("без сесії та з чужим Origin нічого не записується", async () => {
    const { fields } = await prepare(manifest());
    state.signedIn = false;
    await expect(publish(fields)).rejects.toThrow("redirect:/login");
    await expect(prepare(manifest())).rejects.toThrow("redirect:/login");
    state.signedIn = true;
    state.origin = "https://evil.example";
    await expect(publish(fields)).rejects.toThrow("forbidden");
    expect(await product("blocked")).toBeNull();
  });

  it("без причини, підтвердження або з підміненим manifest не публікується", async () => {
    const { fields } = await prepare(manifest());
    for (const bad of [{ reason: "" }, { confirm: "" }, { source: JSON.stringify({ ...manifest(), name: "X" }) }]) {
      expect((await publish({ ...fields, ...bad })).errors).toHaveLength(1);
    }
    expect(await product("blocked")).toBeNull();
  });
});

describe("версії", () => {
  const next = (version: string) => ({ ...demo(), version });

  it("той самий slug вдруге не реєструється", async () => {
    await expect(prepare(demo())).rejects.toThrow("уже зареєстрований");
  });

  it("версія має зростати, а slug не змінюється", async () => {
    await expect(prepare(next("1.0.0"), "demo-product")).rejects.toThrow("більшою");
    await expect(prepare(next("2.0.0"), "legaltech")).rejects.toThrow("не можна змінити");
  });

  it("видалений key зберігається і не змінює type при поверненні", async () => {
    const without = next("1.1.0");
    without.features = without.features.filter((f: { key: string }) => f.key !== "staff_seats");
    const first = await prepare(without, "demo-product");
    expect(first.preview.changes).toContain("feature: видалено staff_seats");
    const stale = await prepare({ ...without, version: "1.2.0" }, "demo-product");
    await expect(publish(first.fields)).rejects.toThrow("redirect:");

    // Друга публікація з preview, зробленого до першої.
    expect((await publish(stale.fields)).errors?.[0]).toContain("змінився");
    expect(await db.feature.count({ where: { key: "staff_seats", product: { slug: "demo-product" } } })).toBe(1);

    const retyped = next("1.3.0");
    retyped.features[2] = { key: "staff_seats", type: "boolean", default: false };
    await expect(prepare(retyped, "demo-product")).rejects.toThrow("type не можна змінити");
    expect(await db.auditLog.count({ where: { action: "product.version_publish" } })).toBe(1);
  });

  it("опубліковане не можна змінити чи видалити", async () => {
    await expect(db.productVersion.updateMany({ data: { reason: "x" } })).rejects.toThrow(/immutable/);
    await expect(db.productVersionFeature.deleteMany()).rejects.toThrow(/immutable/);
    await expect(db.feature.updateMany({ data: { key: "x" } })).rejects.toThrow(/immutable/);
    await expect(db.$executeRawUnsafe('TRUNCATE "ProductVersion" CASCADE')).rejects.toThrow(/immutable/);
  });

  it("архівований продукт не приймає версії, відновлення фіксується", async () => {
    const { setProductStatus } = await actions();
    const change = (status: string) =>
      setProductStatus(form({ slug: "demo-product", status, reason: "test reason", confirm: "on" }));
    await change("ARCHIVED");
    await expect(prepare(next("2.0.0"), "demo-product")).rejects.toThrow("в архіві");
    await change("ACTIVE");
    expect((await product("demo-product"))?.status).toBe("ACTIVE");
    expect(await db.auditLog.count({ where: { action: { in: ["product.archive", "product.restore"] } } })).toBe(2);
  });
});

describe("пошук", () => {
  it("за назвою без урахування регістру та за статусом", async () => {
    const { listProducts } = await import("../../src/modules/catalog/query");
    expect((await listProducts({ page: 1, q: "LEGAL" })).rows.map((p) => p.slug)).toEqual(["legaltech"]);
    expect((await listProducts({ page: 1, status: "ARCHIVED" })).total).toBe(0);
    expect((await listProducts({ page: 2 })).rows).toHaveLength(0);
  });
});
