import type { Manifest } from "@/modules/catalog/manifest";
import { GRACE_HOURS } from "@/modules/instances/credentials";
import type { Scope } from "@/modules/instances/license";
import type { findInstance } from "@/modules/instances/query";
import { ActionForm, Confirmation } from "../../action-form";
import { FeatureFields } from "../../feature-fields";
import * as actions from "../actions";

type Props = {
  instance: NonNullable<Awaited<ReturnType<typeof findInstance>>>;
  date: (value: Date) => string;
};

/** Викликається лише зі сторінки instance, яка вже перевірила права. */
export function AccessTab({ instance, date }: Props) {
  const { id, productVersion } = instance;
  const manifest = productVersion.manifest as Manifest;
  const archived = instance.status === "ARCHIVED";
  const license = instance.licenses.find((l) => !l.revokedAt);
  const scope = (license?.scope ?? {}) as Scope;
  const hidden = <input type="hidden" name="id" value={id} />;

  return (
    <>
      <section className="card">
        <h2>Ліцензія</h2>
        <p>{license ? `${license.mode} з ${date(license.issuedAt)}` : "Не задана."}</p>
        {license?.mode === "PERPETUAL" && <p><code>{JSON.stringify(scope)}</code></p>}
        {license?.mode === "PERPETUAL" && !archived && (
          <p><a href={`/instances/${id}/license`} download>Завантажити offline-ліцензію</a></p>
        )}
        <p>
          <strong>Підписка:</strong> клієнт платить щомісяця, доступні функції визначає тариф.{" "}
          <strong>Разова купівля:</strong> клієнт платить один раз, функції відмічаються тут і записуються в offline-ліцензію.
        </p>
        {!archived && (
          <ActionForm key={`license-${license?.id}-${productVersion.id}`} action={actions.setLicense} submit="Змінити ліцензію" className="wide">
            {hidden}
            <label>
              Режим
              <select name="mode" defaultValue={license?.mode ?? "SUBSCRIPTION"}>
                <option value="SUBSCRIPTION">Підписка (SUBSCRIPTION)</option>
                <option value="PERPETUAL">Разова купівля (PERPETUAL)</option>
              </select>
            </label>
            <fieldset>
              <legend>Куплені features (лише для PERPETUAL)</legend>
              <FeatureFields product={instance.product.slug} features={manifest.features} selected={scope} />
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

      </section>
      <section className="card">
        <h2>Ключі</h2>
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
      </section>
    </>
  );
}
