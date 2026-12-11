import { db } from "@/lib/db";
import { liveDeployment } from "@/modules/deployments/service";
import { STEPS } from "@/modules/deployments/steps";
import { ActionForm, Confirmation } from "../../action-form";
import * as actions from "../actions";

type Props = { instanceId: string; serverId: string | null; date: (value: Date) => string };

/** Викликається лише зі сторінки instance, яка вже перевірила права. */
export async function DeploymentSection({ instanceId, serverId, date }: Props) {
  const servers = await db.server.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" }, take: 100 });
  const live = await liveDeployment(db, instanceId);
  const events = await db.deploymentEvent.findMany({
    where: { deployment: { instanceId } },
    orderBy: { seq: "desc" },
    take: 50,
  });
  const next = live ? STEPS[live.completedSteps] : undefined;
  const current = live
    ? await db.productVersion.findUnique({ where: { id: live.productVersionId }, include: { product: { include: { versions: true } } } })
    : null;
  const hidden = <input type="hidden" name="id" value={instanceId} />;

  return (
    <>
      <h2>Розгортання</h2>
      <p>Тут лише облік: команди на сервері виконуєте ви. Підписка автоматично не активується.</p>
      {live ? (
        <>
          <p>
            Сервер {servers.find((s) => s.id === live.serverId)?.name}, {live.status}, кроків {live.completedSteps} з {STEPS.length}.
          </p>
          <p><a href={`/instances/${instanceId}/bundle`} download>Завантажити файли запуску</a> (інструкція всередині, секретів немає).</p>
          <ol>
            {STEPS.map((step, i) => (
              <li key={step}>{step}{i < live.completedSteps ? " ✓" : i === live.completedSteps ? " ← наступний" : ""}</li>
            ))}
          </ol>
          {next && (
            <ActionForm key={`${live.completedSteps}-${events.length}`} action={actions.reportStep} submit="Відмітити">
              {hidden}
              <input type="hidden" name="deploymentId" value={live.id} />
              <input type="hidden" name="step" value={next} />
              <label>
                Результат кроку {next}
                <select name="result">
                  <option value="ok">Успішно</option>
                  <option value="failed">Збій</option>
                </select>
              </label>
              <label>
                Примітка (обов&apos;язкова при збої; без паролів і токенів)
                <input name="note" maxLength={200} />
              </label>
            </ActionForm>
          )}
          {live.status === "SUCCEEDED" && current && (
            <details>
              <summary>Оновити до іншої версії (зараз {current.version})</summary>
              <p>Central лише веде облік і готує новий bundle. Потім виконайте на сервері файли з посилання вище; нові секрети згенеруються самі, наявні не змінюються.</p>
              <ActionForm key={`upgrade-${live.productVersionId}`} action={actions.upgradeInstance} submit="Записати оновлення">
                {hidden}
                <label>
                  Версія
                  <select name="productVersionId" defaultValue="">
                    <option value="" disabled>Оберіть</option>
                    {current.product.versions
                      .filter((v) => v.id !== current.id)
                      .map((v) => <option key={v.id} value={v.id}>{v.version}</option>)}
                  </select>
                </label>
                <label>
                  <input type="checkbox" name="allowDowngrade" /> Це відкат на старішу версію
                </label>
                <Confirmation />
              </ActionForm>
            </details>
          )}
          <details>
            <summary>Відкотити</summary>
            <p>Спершу зупиніть runtime і приберіть маршрут на сервері. Volumes не видаляйте.</p>
            <ActionForm key={live.id} action={actions.rollbackDeployment} submit="Позначити відкоченим">
              {hidden}
              <input type="hidden" name="deploymentId" value={live.id} />
              <Confirmation />
            </ActionForm>
          </details>
        </>
      ) : (
        <>
          <ActionForm key={`server-${serverId}`} action={actions.assignServer} submit="Призначити сервер">
            {hidden}
            <label>
              Сервер
              <select name="serverId" defaultValue={serverId ?? ""}>
                <option value="" disabled>Оберіть</option>
                {servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </ActionForm>
          {serverId && (
            <ActionForm action={actions.startDeployment} submit="Почати розгортання">
              {hidden}
            </ActionForm>
          )}
        </>
      )}
      {events.length > 0 && (
        <ul>
          {events.map((e) => (
            <li key={e.seq}>
              {date(e.createdAt)}: {e.step}, {e.ok ? "успішно" : "збій"}{e.note && ` (${e.note})`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
