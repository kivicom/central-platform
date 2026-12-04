import { UserError } from "../../lib/errors";
import type { Manifest } from "./manifest";

/** Увімкнені features: boolean → true, limit → число або null (без обмеження). */
export type Scope = Record<string, true | number | null>;

/** Одне правило для ліцензій і тарифів: відомі keys, коректні значення, залежності. */
export function checkFeatureSet(manifest: Manifest, scope: Scope) {
  const features = new Map(manifest.features.map((f) => [f.key, f]));
  for (const key of Object.keys(scope)) {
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
    // NaN не пройде checkFeatureSet.
    scope[f.key] = f.type === "boolean" ? true : limit === "" ? null : /^\d+$/.test(limit) ? Number(limit) : NaN;
  }
  return scope;
}
