import type { Scope } from "@/modules/catalog/feature-set";
import type { Manifest } from "@/modules/catalog/manifest";
import { featureInfo } from "./feature-info";

type Props = { product: string; features: Manifest["features"]; selected: Scope };

/** Галочки й ліміти features. Імена полів читає scopeFromForm. */
export function FeatureFields({ product, features, selected }: Props) {
  return (
    <ul className="features">
      {features.map((f) => {
        const info = featureInfo(product, f.key);
        return (
          <li key={f.key}>
            <label className="inline">
              <input type="checkbox" name={`feature:${f.key}`} defaultChecked={f.key in selected} />
              <span>
                <strong>{info?.[0] ?? f.key}</strong> <code>{f.key}</code>
              </span>
            </label>
            <p>
              {info && `${info[1]}. Тариф: ${info[2]}.`}
              {f.dependencies.length > 0 && ` Потребує: ${f.dependencies.map((d) => featureInfo(product, d)?.[0] ?? d).join(", ")}.`}
            </p>
            {f.type === "limit" && (
              <label className="limit">
                Ліміт (порожньо: без обмеження)
                <input name={`limit:${f.key}`} inputMode="numeric" defaultValue={String(selected[f.key] ?? "")} />
              </label>
            )}
          </li>
        );
      })}
    </ul>
  );
}
