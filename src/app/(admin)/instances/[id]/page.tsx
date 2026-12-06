import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate } from "@/lib/format";
import { requireOwner } from "@/modules/auth/guards";
import type { Manifest } from "@/modules/catalog/manifest";
import { GRACE_HOURS } from "@/modules/instances/credentials";
import type { Scope } from "@/modules/instances/license";
import { findInstance } from "@/modules/instances/query";
import { ActionForm, Confirmation } from "../../action-form";
import { Nav } from "../../nav";
import * as actions from "../actions";
import { DeploymentSection } from "./deployment";

export default async function InstancePage({ params }: PageProps<"/instances/[id]">) {
  await requireOwner();
  const { id } = await params;
  const instance = await findInstance(id);
  if (!instance) notFound();

  const { customer, product, productVersion } = instance;
  const manifest = productVersion.manifest as Manifest;
  const date = (value: Date) => formatDate(value, customer.timezone);
  const archived = instance.status === "ARCHIVED";
  const license = instance.licenses.find((l) => !l.revokedAt);
  const scope = (license?.scope ?? {}) as Scope;
  const versions = product.versions.some((v) => v.id === productVersion.id)
    ? product.versions
    : [...product.versions, productVersion];
  const hidden = <input type="hidden" name="id" value={id} />;

  return (
    <>
      <Nav />
      <main>
        <h1>{instance.name}</h1>
        <p>
          <Link href={`/customers/${customer.id}`}>{customer.businessName}</Link>,{" "}
          <Link href={`/products/${product.slug}`}>{product.name}</Link> {productVersion.version}, {instance.status}.
        </p>
        <p>ID: <code>{id}</code>. Створений {date(instance.createdAt)}.</p>

        <p>
          <Link href={{ pathname: "/subscriptions", query: { instance: id } }}>Підписки</Link>
          {!archived && license?.mode !== "PERPETUAL" && (
            <> · <Link href={{ pathname: "/subscriptions/new", query: { instance: id } }}>Нова підписка</Link></>
          )}
        </p>

        <p>
          {instance.heartbeat
            ? `Runtime ${instance.heartbeat.version}, ${instance.heartbeat.status}, останній heartbeat ${date(instance.heartbeat.receivedAt)}.`
            : "Heartbeat ще не надходив."}
        </p>

        <h2>Публічна конфігурація</h2>
        <p>Revision {instance.configRevision}. Секрети сюди не вписуйте: це публічні дані.</p>
        <details>
          <summary>Схема версії {productVersion.version}</summary>
          <pre className="scroll">{JSON.stringify(manifest.publicConfigSchema, null, 2)}</pre>
        </details>
        {archived ? (
          <pre className="scroll">{JSON.stringify(instance.publicConfig, null, 2)}</pre>
        ) : (
          <ActionForm key={`config-${instance.configRevision}`} action={actions.updateConfig} submit="Зберегти" className="wide">
            {hidden}
            <label>
              Версія manifest
              <select name="productVersionId" defaultValue={productVersion.id}>
                {versions.map((v) => <option key={v.id} value={v.id}>{v.version}</option>)}
              </select>
            </label>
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

        <h2>Ліцензія</h2>
        <p>{license ? `${license.mode} з ${date(license.issuedAt)}` : "Не задана."}</p>
        {license?.mode === "PERPETUAL" && <p><code>{JSON.stringify(scope)}</code></p>}
        {license?.mode === "PERPETUAL" && !archived && (
          <p><a href={`/instances/${id}/license`} download>Завантажити offline-ліцензію</a></p>
        )}
        {!archived && (
          <ActionForm key={`license-${license?.id}-${productVersion.id}`} action={actions.setLicense} submit="Змінити ліцензію">
            {hidden}
            <label>
              Режим
              <select name="mode" defaultValue={license?.mode ?? "SUBSCRIPTION"}>
                <option>SUBSCRIPTION</option>
                <option>PERPETUAL</option>
              </select>
            </label>
            <fieldset>
              <legend>Куплені features (лише для PERPETUAL)</legend>
              {manifest.features.map((f) => (
                <div key={f.key}>
                  <label className="inline">
                    <input type="checkbox" name={`feature:${f.key}`} defaultChecked={f.key in scope} /> {f.key}
                  </label>
                  {f.type === "limit" && (
                    <label>
                      Ліміт {f.key} (порожньо: без обмеження)
                      <input name={`limit:${f.key}`} inputMode="numeric" defaultValue={String(scope[f.key] ?? "")} />
                    </label>
                  )}
                </div>
              ))}
            </fieldset>
            <Confirmation />
          </ActionForm>
        )}
        {instance.licenses.length > 1 && (
          <ul>
            {instance.licenses.filter((l) => l.revokedAt).map((l) => (
              <li key={l.id}>{l.mode}: {date(l.issuedAt)} → {date(l.revokedAt!)}</li>
            ))}
          </ul>
        )}

        <h2>Credentials</h2>
        {instance.credentials.length === 0 && <p>Чинних ключів немає.</p>}
        {instance.credentials.map((c) => (
          <div key={c.id}>
            <p>
              <code>{c.prefix}…</code> від {date(c.createdAt)}
              {c.expiresAt && `, діє до ${date(c.expiresAt)}`}
            </p>
            <details>
              <summary>Відкликати</summary>
              <ActionForm action={actions.revokeCredential} submit="Відкликати негайно">
                {hidden}
                <input type="hidden" name="credentialId" value={c.id} />
                <Confirmation />
              </ActionForm>
            </details>
          </div>
        ))}
        {!archived && (
          // Без key: форма має пережити оновлення сторінки, щоб показати секрет.
          <ActionForm action={actions.issueCredential} submit="Випустити новий ключ">
            {hidden}
            <label>
              Скільки ще діє попередній ключ
              <select name="graceHours">
                {GRACE_HOURS.map((h) => (
                  <option key={h} value={h}>{h ? `${h} год` : "0: відкликати одразу (витік)"}</option>
                ))}
              </select>
            </label>
            <Confirmation />
          </ActionForm>
        )}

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
                <select name="component">
                  <option value="">Без прив&apos;язки</option>
                  {manifest.components.filter((c) => c.domain).map((c) => <option key={c.name}>{c.name}</option>)}
                </select>
              </label>
            )}
          </ActionForm>
        )}

        {!archived && <DeploymentSection instanceId={id} serverId={instance.serverId} date={date} />}

        <h2>{archived ? "Відновити з архіву" : "Архівувати"}</h2>
        {!archived && <p>Архів відкликає всі ключі.</p>}
        <ActionForm key={instance.status} action={actions.setInstanceStatus} submit={archived ? "Відновити" : "Архівувати"}>
          {hidden}
          <input type="hidden" name="status" value={archived ? "ACTIVE" : "ARCHIVED"} />
          <Confirmation />
        </ActionForm>
      </main>
    </>
  );
}
