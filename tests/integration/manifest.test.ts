import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareVersions, parseManifest } from "../../src/modules/catalog/manifest";

const prefixes = ["ghcr.io/kivicom/"];
const example = (name: string) => readFileSync(`examples/manifests/${name}.json`, "utf8");
const demo = () => JSON.parse(example("demo-product"));

type Change = (m: ReturnType<typeof demo>) => void;
function errorsAfter(change: Change) {
  const manifest = demo();
  change(manifest);
  const result = parseManifest(JSON.stringify(manifest), prefixes);
  return result.ok ? "" : result.errors.join("\n");
}

describe("приклади manifest", () => {
  it.each(["beautytech", "legaltech", "demo-product"])("%s проходить перевірку", (name) => {
    expect(parseManifest(example(name), prefixes)).toMatchObject({ ok: true });
  });

  it("порядок ключів не змінює hash", () => {
    const reversed = Object.fromEntries(Object.entries(demo()).reverse());
    const a = parseManifest(example("demo-product"), prefixes);
    const b = parseManifest(JSON.stringify(reversed), prefixes);
    expect(a.ok && b.ok && a.sha256 === b.sha256).toBe(true);
  });
});

describe("manifest format 2", () => {
  const cases: [string, Change, RegExp][] = [
    ["невідомий secret", (m) => (m.components[0].env[1].ref = "NOPE"), /невідомий secret NOPE/],
    ["зайвий secret", (m) => m.secretRefs.push({ name: "UNUSED", required: true, source: "manual" }), /UNUSED: не використовується/],
    ["невідомий config key", (m) => (m.components[0].env[2].key = "constructor"), /publicConfigSchema\.properties/],
    ["database без БД", (m) => Object.assign(m.components[0], { database: "none", migrationHook: "none", backupHook: "none" }), /не має database/],
    ["міграції не тієї БД", (m) => (m.components[0].database = "mongo"), /потрібна database postgres/],
    ["невідомий компонент", (m) => (m.components[0].env[3].component = "nope"), /невідомий компонент nope/],
    ["URL компонента без домену", (m) => (m.components[0].domain = false), /не має домену/],
    ["довільне значення env", (m) => m.components[0].env.push({ name: "X_Y", from: "literal", value: "1" }), /from/],
    ["дублікат env", (m) => m.components[0].env.push({ ...m.components[0].env[0] }), /дублікат DATABASE_URL/],
    ["зарезервоване ім'я", (m) => (m.components[0].name = "postgres"), /зарезервоване/],
    ["порт поза межами", (m) => (m.components[0].port = 70000), /port/],
  ];
  it.each(cases)("%s", (_, change, expected) => {
    expect(errorsAfter(change)).toMatch(expected);
  });

  it("format 1 лишається чинним і не приймає полів format 2", () => {
    const v1 = demo();
    v1.manifestFormat = 1;
    delete v1.secretRefs[0].source;
    for (const c of v1.components) for (const key of ["port", "domain", "database", "env"]) delete c[key];
    expect(parseManifest(JSON.stringify(v1), prefixes)).toMatchObject({ ok: true });
    v1.components[0].port = 3000;
    expect(parseManifest(JSON.stringify(v1), prefixes).ok).toBe(false);
  });
});

describe("відхилення", () => {
  const cases: [string, Change, RegExp][] = [
    ["shell-команда", (m) => (m.components[0].command = "rm -rf /"), /command/],
    ["невідомий hook", (m) => (m.components[0].migrationHook = "sh -c x"), /migrationHook/],
    ["образ з тегом", (m) => (m.components[0].image = "ghcr.io/kivicom/demo:latest"), /image/],
    ["чужий registry", (m) => (m.components[0].image = `ghcr.io/kivicom-evil/demo@sha256:${"a".repeat(64)}`), /не входить/],
    ["health з host", (m) => (m.components[0].healthPath = "//evil.example/"), /healthPath/],
    ["health з ..", (m) => (m.components[0].healthPath = "/a/../b"), /healthPath/],
    ["значення secret", (m) => (m.secretRefs[0].value = "123:abc"), /value/],
    ["невідомий key у залежності", (m) => (m.features[0].dependencies = ["nope"]), /невідомий feature key nope/],
    ["залежність від себе", (m) => (m.features[0].dependencies = ["booking"]), /booking → booking/],
    ["цикл", (m) => (m.features[0].dependencies = ["reminders"]), /циклічна залежність/],
    ["залежність від limit", (m) => (m.features[0].dependencies = ["staff_seats"]), /лише від boolean/],
    ["дублікат key", (m) => m.features.push({ ...m.features[0] }), /дублікат booking/],
    ["невірний default", (m) => (m.features[0].default = 1), /default/],
    ["slug new", (m) => (m.slug = "new"), /slug/],
    ["не semver", (m) => (m.version = "1.0"), /version/],
    ["remote $ref", (m) => (m.publicConfigSchema.properties.title = { $ref: "https://evil.example/s.json" }), /\$ref/],
    ["pattern", (m) => (m.publicConfigSchema.properties.title.pattern = "(a+)+$"), /pattern/],
    ["$id", (m) => (m.publicConfigSchema.$id = "https://evil.example/s"), /\$id/],
    ["відкритий корінь", (m) => delete m.publicConfigSchema.additionalProperties, /additionalProperties/],
    ["відсутній $defs", (m) => (m.publicConfigSchema.properties.title = { $ref: "#/$defs/x" }), /publicConfigSchema/],
    ["невідомий type", (m) => (m.publicConfigSchema.properties.title = { type: "text" }), /publicConfigSchema/],
    [
      "циклічний $ref",
      (m) => (m.publicConfigSchema.$defs = { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } }),
      /циклічний \$ref/,
    ],
  ];
  it.each(cases)("%s", (_, change, expected) => {
    expect(errorsAfter(change)).toMatch(expected);
  });

  it("порожній allowlist відхиляє всі образи", () => {
    expect(parseManifest(example("demo-product"), [])).toMatchObject({ ok: false });
  });

  it("не JSON, завеликий і занадто глибокий manifest", () => {
    for (const source of ["{", " ".repeat(65 * 1024), "[".repeat(5000) + "]".repeat(5000)]) {
      expect(parseManifest(source, prefixes).ok).toBe(false);
    }
  });
});

it("версії порівнюються як числа", () => {
  expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
  expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
});

