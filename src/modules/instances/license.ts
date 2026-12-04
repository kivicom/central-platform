import { UserError } from "../../lib/errors";
import { checkFeatureSet, type Scope } from "../catalog/feature-set";
import type { Manifest } from "../catalog/manifest";

export { scopeFromForm, type Scope } from "../catalog/feature-set";

/** Куплені права perpetual-ліцензії. */
export function checkScope(manifest: Manifest, scope: Scope) {
  if (!Object.keys(scope).length) throw new UserError("perpetual-ліцензія потребує хоча б одну feature");
  checkFeatureSet(manifest, scope);
}
