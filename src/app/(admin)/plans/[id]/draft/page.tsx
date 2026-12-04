import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import type { Scope } from "@/modules/catalog/feature-set";
import type { Manifest } from "@/modules/catalog/manifest";
import { currentManifest, findPlan } from "@/modules/plans/query";
import { diffTerms, loadVersion, versionTerms, type Terms } from "@/modules/plans/service";
import { ActionForm, Confirmation } from "../../../action-form";
import { Nav } from "../../../nav";
import * as actions from "../../actions";

export default async function DraftPage({ params }: PageProps<"/plans/[id]/draft">) {
  await requireOwner();
  const { id } = await params;
  const plan = await findPlan(id);
  if (!plan) notFound();
  if (plan.status !== "ACTIVE" || plan.product.status !== "ACTIVE") redirect(`/plans/${id}`);

  const current = await currentManifest(plan.productId, plan.product.manifestVersion);
  const manifest = current.manifest as Manifest;
  const latest = plan.latestVersion ? await loadVersion(db, id, plan.latestVersion) : null;
  const published = latest ? versionTerms(latest) : null;
  const draft = plan.draft ? { ...plan.draft, features: plan.draft.features as Scope } : null;
  const source: Terms | null = draft ?? published;

  // Новий тариф починається з defaults поточного manifest.
  const features: Scope =
    source?.features ??
    Object.fromEntries(
      manifest.features
        .filter((f) => f.type === "limit" || f.default)
        .map((f) => [f.key, f.type === "boolean" ? true : f.default]),
    );
  const known = new Set(manifest.features.map((f) => f.key));
  const dropped = Object.keys(features).filter((key) => !known.has(key));
  const stale = source && source.productVersionId !== current.id;
  const money = (minor: number | undefined) => (source && minor !== undefined ? formatMoney(minor, source.currency) : "");
  const hidden = <input type="hidden" name="id" value={id} />;

  return (
    <>
      <Nav />
      <main>
        <h1>Чернетка: <Link href={`/plans/${id}`}>{plan.name}</Link></h1>
        <p>{plan.product.name}, manifest {current.version}.</p>
        {stale && (
          <p className="error">
            Умови нижче складені для старої версії manifest. Перевірте features і збережіть чернетку заново.
            {dropped.length > 0 && ` Відсутні в ${current.version}: ${dropped.join(", ")}.`}
          </p>
        )}

        <ActionForm key={`draft-${draft?.revision ?? 0}-${current.id}`} action={actions.saveDraft} submit="Зберегти чернетку">
          {hidden}
          <input type="hidden" name="revision" value={draft?.revision ?? 0} />
          <input type="hidden" name="productVersionId" value={current.id} />
          <label>
            Валюта (ISO 4217)
            <input name="currency" required maxLength={3} defaultValue={source?.currency ?? "USD"} />
          </label>
          <label>
            Ціна на місяць
            <input name="monthly" required inputMode="decimal" defaultValue={money(source?.monthlyMinor)} />
          </label>
          <label>
            Разове підключення
            <input name="setup" required inputMode="decimal" defaultValue={money(source?.setupMinor)} />
          </label>
          <fieldset>
            <legend>Features</legend>
            {manifest.features.map((f) => (
              <div key={f.key}>
                <label className="inline">
                  <input type="checkbox" name={`feature:${f.key}`} defaultChecked={f.key in features} /> {f.key}
                  {f.dependencies.length > 0 && ` (потребує: ${f.dependencies.join(", ")})`}
                </label>
                {f.type === "limit" && (
                  <label>
                    Ліміт {f.key} (порожньо: без обмеження)
                    <input name={`limit:${f.key}`} inputMode="numeric" defaultValue={String(features[f.key] ?? "")} />
                  </label>
                )}
              </div>
            ))}
          </fieldset>
        </ActionForm>

        {draft && !stale && (
          <>
            <h2>Публікація версії {plan.latestVersion + 1}</h2>
            <p>
              Збережена чернетка: {formatMoney(draft.monthlyMinor, draft.currency)} {draft.currency} на місяць,
              підключення {formatMoney(draft.setupMinor, draft.currency)} {draft.currency}.
              Незбережені зміни форми не публікуються.
            </p>
            {published ? (
              <>
                <p>Зміни відносно версії {plan.latestVersion}:</p>
                <ul>
                  {diffTerms(published, draft).map((c) => <li key={c}>{c}</li>)}
                </ul>
              </>
            ) : (
              <p>Features: {Object.keys(draft.features).join(", ")}.</p>
            )}
            <ActionForm key={`publish-${draft.revision}`} action={actions.publishPlan} submit="Опублікувати незмінну версію">
              {hidden}
              <input type="hidden" name="revision" value={draft.revision} />
              <Confirmation />
            </ActionForm>
          </>
        )}

        {draft && (
          <ActionForm action={actions.discardDraft} submit="Видалити чернетку">
            {hidden}
          </ActionForm>
        )}
      </main>
    </>
  );
}
