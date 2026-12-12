import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { projectName } from "@/modules/deployments/bundle";
import { requireOwner } from "@/modules/auth/guards";
import { compareVersions, type Manifest } from "@/modules/catalog/manifest";
import { liveDeployment } from "@/modules/deployments/service";
import { missingConfigKeys } from "@/modules/instances/launch";
import { findInstance } from "@/modules/instances/query";
import { ActionForm, Confirmation } from "../../../action-form";
import { upgradeInstance } from "../../actions";

export default async function UpgradePage({ params, searchParams }: PageProps<"/instances/[id]/upgrade">) {
  await requireOwner();
  const { id } = await params;
  const instance = await findInstance(id);
  if (!instance || instance.status === "ARCHIVED") notFound();
  const { to } = await searchParams;
  const deployment = await liveDeployment(db, id);
  const { productVersion } = instance;
  const versions = [...instance.product.versions].sort((a, b) => compareVersions(b.version, a.version));
  const selected = versions.find((v) => v.id === to);
  const done = selected?.id === productVersion.id;
  const target = selected && !done ? await db.productVersion.findUnique({ where: { id: selected.id } }) : null;
  const schema = target ? (target.manifest as Manifest).publicConfigSchema : null;
  const missing = schema ? missingConfigKeys(schema, instance.publicConfig) : [];
  const downgrade = target ? compareVersions(target.version, productVersion.version) < 0 : false;

  return (
    <>
      <main>
        <p><Link href={`/instances/${id}`}>{instance.name}</Link> / Оновлення</p>
        <h1>Оновлення: {instance.name}</h1>
        {deployment?.status !== "SUCCEEDED" ? (
          <p>
            Оновлювати можна лише успішно розгорнутий instance. <Link href={`/instances/${id}?tab=deploy`}>До розгортання</Link>
          </p>
        ) : done ? (
          <section className="card highlight">
            <h2>Версію {productVersion.version} записано в Central</h2>
            <p>Сервер ще не змінений. Залишилось:</p>
            <ol>
              <li><a href={`/instances/${id}/bundle`} download>Завантажити нові файли запуску</a>.</li>
              <li>
                На сервері зробіть копію <code>compose.yaml</code>. Якщо його правили вручну, порівняйте з новим: розпакування
                перезапише правки.
              </li>
              <li>
                Скопіюйте <code>{projectName(id)}.tar</code> у той самий каталог (<code>secrets.env</code> лишиться) і виконайте:
                <pre className="scroll">{`cd /opt/instances/${projectName(id)}
tar -xf ${projectName(id)}.tar
./provision.sh secrets
./provision.sh database
./provision.sh migrations
./provision.sh runtime
./provision.sh tls
./provision.sh smoke`}</pre>
              </li>
            </ol>
            <p><Link href={`/instances/${id}`}>Готово, до instance</Link></p>
          </section>
        ) : (
          <>
            <section className="card">
              <h2>1. Версія</h2>
              <p>Зараз {productVersion.version}.</p>
              <p className="actions">
                {versions.filter((v) => v.id !== productVersion.id).map((v) => (
                  <Link key={v.id} className={v.id === to ? "button primary" : "button"} href={`/instances/${id}/upgrade?to=${v.id}`}>
                    {v.version}
                  </Link>
                ))}
              </p>
              {versions.length < 2 && <p>Інших версій у каталозі немає.</p>}
            </section>
            {target && schema && (
              <section className="card">
                <h2>2. Конфігурація і підтвердження</h2>
                {missing.length > 0 ? (
                  <p className="error">Версія {target.version} вимагає нових полів: {missing.join(", ")}. Додайте їх у JSON нижче.</p>
                ) : (
                  <p>Нових обов&apos;язкових полів немає: конфігурацію можна не змінювати.</p>
                )}
                <details>
                  <summary>Схема версії {target.version}</summary>
                  <pre className="scroll">{JSON.stringify(schema, null, 2)}</pre>
                </details>
                <ActionForm key={target.id} action={upgradeInstance} submit={`Записати оновлення до ${target.version}`} className="wide">
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="productVersionId" value={target.id} />
                  <label>
                    Конфігурація (JSON)
                    <textarea name="source" rows={10} spellCheck={false} defaultValue={JSON.stringify(instance.publicConfig ?? {}, null, 2)} />
                  </label>
                  {downgrade && (
                    <label className="inline">
                      <input type="checkbox" name="allowDowngrade" required /> Це відкат на старішу версію
                    </label>
                  )}
                  <Confirmation />
                </ActionForm>
              </section>
            )}
          </>
        )}
      </main>
    </>
  );
}
