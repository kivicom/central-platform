import { canonicalJson, type Manifest } from "./manifest";

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function byName<T>(label: string, before: T[], after: T[], name: (item: T) => string): string[] {
  const old = new Map(before.map((i) => [name(i), i]));
  const next = new Map(after.map((i) => [name(i), i]));
  return [
    ...[...next].filter(([k]) => !old.has(k)).map(([k]) => `${label}: додано ${k}`),
    ...[...old].filter(([k]) => !next.has(k)).map(([k]) => `${label}: видалено ${k}`),
    ...[...next].filter(([k, v]) => old.has(k) && !same(old.get(k), v)).map(([k]) => `${label}: змінено ${k}`),
  ];
}

export function diffManifests(before: Manifest, after: Manifest): string[] {
  return [
    ...(before.name !== after.name ? [`name: ${before.name} → ${after.name}`] : []),
    ...byName("feature", before.features, after.features, (f) => f.key),
    ...byName("component", before.components, after.components, (c) => c.name),
    ...byName("secret", before.secretRefs, after.secretRefs, (s) => s.name),
    ...(same(before.publicConfigSchema, after.publicConfigSchema) ? [] : ["publicConfigSchema: змінено"]),
  ];
}
