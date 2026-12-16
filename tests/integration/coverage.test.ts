import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Свідомо публічні. Новий файл без guard тут не з'явиться сам — тест впаде.
const PUBLIC = new Set([
  "src/app/(public)/login/page.tsx",
  "src/app/(public)/login/2fa/page.tsx",
  "src/app/(public)/pricing/page.tsx",
  "src/app/api/health/route.ts",
  "src/app/api/auth/[...all]/route.ts",
]);

const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f) && !f.startsWith("generated"))
  .map((f) => join("src", f));

const entryPoints = files.filter(
  (f) => /\/(page\.tsx|route\.ts)$/.test(f) || /^\s*["']use server["']/.test(readFileSync(f, "utf8")),
);

// API v1 не використовує сесію власника: кожен метод загорнутий у перевірку credential instance.
const isInstanceApi = (f: string) => f.startsWith(join("src", "app", "api", "v1"));

describe("кожна точка входу захищена", () => {
  it.each(entryPoints.filter(isInstanceApi))("%s: credential instance", (file) => {
    const source = readFileSync(file, "utf8");
    const exported = source.split(/^export /m).slice(1);
    expect(exported.length).toBeGreaterThan(0);
    for (const block of exported) expect(block).toMatch(/^const (GET|POST) = instanceRoute\(/);
  });

  it.each(entryPoints.filter((f) => !PUBLIC.has(f) && !isInstanceApi(f)))("%s", (file) => {
    const source = readFileSync(file, "utf8");
    if (/^\s*["']use server["']/.test(source)) {
      const exported = source.split(/^export /m).slice(1);
      expect(exported.length).toBeGreaterThan(0);
      for (const block of exported) expect(block).toMatch(/await (ownerMutation|requireOwner)\(/);
    } else {
      expect(source).toMatch(/await (requireOwner|requireMfaSetup)\(\)/);
    }
  });
});
