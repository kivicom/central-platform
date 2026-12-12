import Link from "next/link";
import type { Manifest } from "@/modules/catalog/manifest";
import type { findInstance } from "@/modules/instances/query";
import { ActionForm } from "../../action-form";
import * as actions from "../actions";

type Props = {
  instance: NonNullable<Awaited<ReturnType<typeof findInstance>>>;
  deployment: { status: string } | null;
};

/** Викликається лише зі сторінки instance, яка вже перевірила права. */
export function SettingsTab({ instance, deployment }: Props) {
  const { id, product, productVersion } = instance;
  const manifest = productVersion.manifest as Manifest;
  const archived = instance.status === "ARCHIVED";
  const versions = product.versions.some((v) => v.id === productVersion.id)
    ? product.versions
    : [...product.versions, productVersion];
  const hidden = <input type="hidden" name="id" value={id} />;

  return (
    <>
      <section className="card">
        <h2>Публічна конфігурація</h2>
        <p>Revision {instance.configRevision}. Секрети сюди не вписуйте: це публічні дані.</p>
        <details>
          <summary>Схема версії {productVersion.version}</summary>
          <pre className="scroll">{JSON.stringify(manifest.publicConfigSchema, null, 2)}</pre>
        </details>
        {deployment && !archived && (
          <p>
            Версія {productVersion.version}. Щоб змінити її, відкрийте <Link href={`/instances/${id}/upgrade`}>оновлення</Link>.
          </p>
        )}
        {deployment && deployment.status !== "SUCCEEDED" && !archived && (
          <p>Триває розгортання: конфігурацію можна змінити після того, як завершите або відкотите його.</p>
        )}
        {archived || (deployment && deployment.status !== "SUCCEEDED") ? (
          <pre className="scroll">{JSON.stringify(instance.publicConfig, null, 2)}</pre>
        ) : (
          <ActionForm key={`config-${instance.configRevision}`} action={actions.updateConfig} submit="Зберегти" className="wide">
            {hidden}
            {deployment ? (
              <input type="hidden" name="productVersionId" value={productVersion.id} />
            ) : (
              <label>
                Версія manifest
                <select name="productVersionId" defaultValue={productVersion.id}>
                  {versions.map((v) => <option key={v.id} value={v.id}>{v.version}</option>)}
                </select>
              </label>
            )}
            <label>
              Конфігурація (JSON)
              <textarea
                name="source"
                rows={10}
                spellCheck={false}
                defaultValue={instance.publicConfig === null ? "" : JSON.stringify(instance.publicConfig, null, 2)}
              />
            </label>
          </ActionForm>
        )}
      </section>
      <section className="card" id="domains">
        <h2>Домени</h2>
        {instance.domains.map((d) => (
          <ActionForm key={d.id} action={actions.removeDomain} submit="Видалити">
            {hidden}
            <input type="hidden" name="domainId" value={d.id} />
            <code>{d.hostname}</code>{d.component && ` → ${d.component}`}
          </ActionForm>
        ))}
        {!archived && (
          <ActionForm key={`domain-${instance.domains.length}`} action={actions.addDomain} submit="Додати домен">
            {hidden}
            <label>
              Hostname
              <input name="hostname" required maxLength={300} />
            </label>
            {manifest.manifestFormat === 2 && (
              <label>
                Компонент
                <select
                  name="component"
                  defaultValue={manifest.components.find((c) => c.domain && !instance.domains.some((d) => d.component === c.name))?.name ?? ""}
                >
                  <option value="">Без прив&apos;язки</option>
                  {manifest.components.filter((c) => c.domain).map((c) => <option key={c.name}>{c.name}</option>)}
                </select>
              </label>
            )}
          </ActionForm>
        )}
      </section>
    </>
  );
}
