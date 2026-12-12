import Link from "next/link";
import { db } from "@/lib/db";
import { projectName } from "@/modules/deployments/bundle";
import { liveDeployment } from "@/modules/deployments/service";
import { STEPS, type Step } from "@/modules/deployments/steps";
import { ActionForm, Confirmation } from "../../action-form";
import * as actions from "../actions";

// Що саме робить кожен крок deploy/provision.sh.
const STEP_INFO: Record<Step, [name: string, text: string]> = {
  preflight: ["Перевірка сервера", "Docker і Caddy працюють, вистачає місця на диску, образи застосунку завантажуються"],
  secrets: ["Паролі й токени", "Генерує паролі та питає те, що вводиться вручну (наприклад токен бота). Лишаються тільки на сервері"],
  database: ["База даних", "Запускає контейнери баз даних цього instance"],
  migrations: ["Структура бази", "Створює або оновлює таблиці"],
  runtime: ["Запуск застосунку", "Піднімає бот і сайт та чекає, доки вони відповідять"],
  tls: ["Домен і HTTPS", "Підключає домен до спільного Caddy, щоб сайт відкривався по HTTPS"],
  smoke: ["Фінальна перевірка", "Відкриває адреси instance і перевіряє, що вони відповідають"],
};
const STATUS_TEXT: Record<string, string> = { IN_PROGRESS: "триває", FAILED: "останній крок зі збоєм", SUCCEEDED: "завершено" };
const EVENT_TEXT: Record<string, string> = { upgrade: "Оновлення версії", downgrade: "Відкат версії", rollback: "Відкат розгортання" };
const stepName = (step: string) => STEP_INFO[step as Step]?.[0] ?? EVENT_TEXT[step] ?? step;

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
  const hidden = <input type="hidden" name="id" value={instanceId} />;

  return (
    <>
      <h2>Розгортання</h2>
      <p>Тут лише облік: команди на сервері виконуєте ви. Підписка автоматично не активується.</p>
      {live ? (
        <>
          <p>
            Сервер {servers.find((s) => s.id === live.serverId)?.name}: {STATUS_TEXT[live.status] ?? live.status}, кроків {live.completedSteps} з {STEPS.length}.
          </p>
          <p><a href={`/instances/${instanceId}/bundle`} download>Завантажити файли запуску</a> (інструкція всередині, секретів немає).</p>
          {next && (
            <>
              <p>На сервері, один раз: розпакуйте завантажений bundle.</p>
              <pre className="scroll">{`umask 077 && mkdir -p /opt/instances/${projectName(instanceId)} && tar -xf ${projectName(instanceId)}.tar -C /opt/instances/${projectName(instanceId)}`}</pre>
              <p>Поточний крок:</p>
              <pre className="scroll">{`cd /opt/instances/${projectName(instanceId)} && ./provision.sh ${next}`}</pre>
              <p>Виконали на сервері: відмітьте результат нижче.</p>
            </>
          )}
          <ol className="checklist">
            {STEPS.map((step, i) => {
              const state = i < live.completedSteps ? "done" : i === live.completedSteps ? "now" : "todo";
              return (
                <li key={step} className={state} aria-current={state === "now" ? "step" : undefined}>
                  <span className="mark" aria-hidden="true">{state === "done" ? "✓" : i + 1}</span>
                  <div>
                    <strong>
                      {STEP_INFO[step][0]} <code>{step}</code>
                    </strong>
                    <small>
                      {state === "done" ? "Зроблено. " : state === "now" ? "Наступний. " : ""}
                      {STEP_INFO[step][1]}.
                    </small>
                  </div>
                </li>
              );
            })}
          </ol>
          {next && (
            <ActionForm key={`${live.completedSteps}-${events.length}`} action={actions.reportStep} submit="Відмітити">
              {hidden}
              <input type="hidden" name="deploymentId" value={live.id} />
              <input type="hidden" name="step" value={next} />
              <label>
                Результат кроку «{stepName(next)}»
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
          {live.status === "SUCCEEDED" && (
            <p><Link className="button" href={`/instances/${instanceId}/upgrade`}>Оновити версію</Link></p>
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
      {events.length > 0 && <h3>Журнал</h3>}
      {events.length > 0 && (
        <ul>
          {events.map((e) => (
            <li key={e.seq}>
              {date(e.createdAt)}: {stepName(e.step)}, {e.ok ? "успішно" : "збій"}{e.note && ` (${e.note})`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
