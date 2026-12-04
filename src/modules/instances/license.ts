import { UserError } from "../../lib/errors";
import type { Manifest } from "../catalog/manifest";

/** Куплені права: boolean → true, limit → число або null (без обмеження). */
export type Scope = Record<string, true | number | null>;

export function checkScope(manifest: Manifest, scope: Scope) {
  const features = new Map(manifest.features.map((f) => [f.key, f]));
  const keys = Object.keys(scope);
  if (!keys.length) throw new UserError("perpetual-ліцензія потребує хоча б одну feature");
  for (const key of keys) {
    const feature = features.get(key);
    if (!feature) throw new UserError(`feature ${key} відсутня у версії ${manifest.version}`);
    const value = scope[key];
    const valid =
      feature.type === "boolean"
        ? value === true
        : value === null || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 2_147_483_647);
    if (!valid) throw new UserError(`feature ${key}: некоректне значення`);
    const missing = feature.dependencies.filter((dep) => !(dep in scope));
    if (missing.length) throw new UserError(`feature ${key} потребує: ${missing.join(", ")}`);
  }
}

/** Поля форми: feature:<key>=on, limit:<key>=число або порожньо. */
export function scopeFromForm(manifest: Manifest, fields: Record<string, unknown>): Scope {
  const scope: Scope = {};
  for (const f of manifest.features) {
    if (fields[`feature:${f.key}`] !== "on") continue;
    const limit = String(fields[`limit:${f.key}`] ?? "").trim();
    // NaN не пройде checkScope.
    scope[f.key] = f.type === "boolean" ? true : limit === "" ? null : /^\d+$/.test(limit) ? Number(limit) : NaN;
  }
  return scope;
}
