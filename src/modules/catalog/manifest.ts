import { createHash } from "node:crypto";
import { z } from "zod";
import { checkConfigSchema } from "./config-schema";
import { findCycle } from "./graph";

export const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_DEPTH = 12;
const MAX_ERRORS = 20;

// Затверджений каталог hooks. Тут лише ідентифікатори, виконання — CP-08/10.
export const MIGRATION_HOOKS = ["none", "prisma-migrate-deploy"] as const;
export const BACKUP_HOOKS = ["none", "postgres-dump", "mongo-dump"] as const;

const featureKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const dependencies = z.array(featureKey).max(20).default([]);
const feature = z.discriminatedUnion("type", [
  z.strictObject({ key: featureKey, type: z.literal("boolean"), default: z.boolean(), dependencies }),
  z.strictObject({
    key: featureKey,
    type: z.literal("limit"),
    // null — без обмеження.
    default: z.int().min(0).max(2_147_483_647).nullable(),
    dependencies,
  }),
]);

// repo@sha256:<digest>, без тегів.
const IMAGE = /^[a-z0-9.-]+(:\d{1,5})?(\/[a-z0-9]+([._-]+[a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/;
const healthPath = z
  .string()
  .max(200)
  .regex(/^\/[A-Za-z0-9_./-]*$/)
  .refine((p) => !p.includes("..") && !p.includes("//"), "шлях не може містити .. або //");

const component = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  image: z.string().max(300).regex(IMAGE, "очікується repo@sha256:<64 hex> без тега"),
  healthPath,
  resources: z.strictObject({
    cpuMillis: z.int().min(50).max(32_000),
    memoryMb: z.int().min(32).max(131_072),
    diskMb: z.int().min(64).max(2_097_152),
  }),
  migrationHook: z.enum(MIGRATION_HOOKS),
  backupHook: z.enum(BACKUP_HOOKS),
});

const manifestSchema = z.strictObject({
  manifestFormat: z.literal(1),
  // "new" зайнятий маршрутом /products/new.
  slug: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/).refine((s) => s !== "new", "зарезервований slug"),
  name: z.string().trim().min(1).max(100),
  version: z.string().regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/, "очікується x.y.z"),
  features: z.array(feature).min(1).max(200),
  publicConfigSchema: z.record(z.string(), z.unknown()),
  secretRefs: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
        required: z.boolean(),
        description: z.string().max(200).optional(),
      }),
    )
    .max(50),
  components: z.array(component).min(1).max(5),
});

export type Manifest = z.output<typeof manifestSchema>;
export type ManifestResult = { ok: true; manifest: Manifest; sha256: string } | { ok: false; errors: string[] };

function tooDeep(value: unknown, depth = 0): boolean {
  if (typeof value !== "object" || value === null) return false;
  return depth >= MAX_DEPTH || Object.values(value).some((v) => tooDeep(v, depth + 1));
}

const duplicates = (values: string[]) => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];

function semanticErrors(manifest: Manifest, imagePrefixes: readonly string[]): string[] {
  const errors: string[] = [];
  const unique = (label: string, values: string[]) => {
    for (const value of duplicates(values)) errors.push(`${label}: дублікат ${value}`);
  };
  unique("features", manifest.features.map((f) => f.key));
  unique("secretRefs", manifest.secretRefs.map((s) => s.name));
  unique("components", manifest.components.map((c) => c.name));

  const byKey = new Map(manifest.features.map((f) => [f.key, f]));
  for (const f of manifest.features) {
    unique(`features.${f.key}.dependencies`, f.dependencies);
    for (const dep of f.dependencies) {
      const target = byKey.get(dep);
      if (!target) errors.push(`features.${f.key}: невідомий feature key ${dep}`);
      else if (target.type !== "boolean") errors.push(`features.${f.key}: залежати можна лише від boolean, не від ${dep}`);
    }
  }
  const cycle = findCycle(new Map(manifest.features.map((f) => [f.key, f.dependencies])));
  if (cycle) errors.push(`features: циклічна залежність ${cycle.join(" → ")}`);

  for (const c of manifest.components) {
    if (!imagePrefixes.some((prefix) => c.image.startsWith(prefix))) {
      errors.push(`components.${c.name}.image: registry не входить до дозволених`);
    }
  }
  errors.push(...checkConfigSchema(manifest.publicConfigSchema).map((e) => `publicConfigSchema: ${e}`));
  return errors;
}

/** JSON з відсортованими ключами: однаковий manifest — однаковий hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

export function parseManifest(source: string, imagePrefixes: readonly string[]): ManifestResult {
  const fail = (errors: string[]): ManifestResult => ({ ok: false, errors: errors.slice(0, MAX_ERRORS) });
  if (Buffer.byteLength(source) > MAX_MANIFEST_BYTES) return fail(["manifest більше 64 KiB"]);
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return fail(["це не коректний JSON"]);
  }
  if (tooDeep(json)) return fail([`вкладеність більша за ${MAX_DEPTH}`]);

  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    return fail(parsed.error.issues.map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`));
  }
  const errors = semanticErrors(parsed.data, imagePrefixes);
  if (errors.length) return fail(errors);

  const sha256 = createHash("sha256").update(canonicalJson(parsed.data)).digest("hex");
  return { ok: true, manifest: parsed.data, sha256 };
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return x![0]! - y![0]! || x![1]! - y![1]! || x![2]! - y![2]!;
}
