import Link from "next/link";
import type { ReactNode } from "react";
import { db } from "@/lib/db";
import { compareVersions, type Manifest } from "@/modules/catalog/manifest";
import { launchState } from "@/modules/instances/launch";
import type { findInstance } from "@/modules/instances/query";

type Props = {
  instance: NonNullable<Awaited<ReturnType<typeof findInstance>>>;
  deployment: { status: string; completedSteps: number } | null;
  date: (value: Date) => string;
};

type StepProps = { state: "done" | "now" | "todo"; mark: string; title: string; text: string; action?: ReactNode };

function Step({ state, mark, title, text, action }: StepProps) {
  return (
    <li className={state} aria-current={state === "now" ? "step" : undefined}>
      <span className="mark" aria-hidden="true">{state === "done" ? "✓" : mark}</span>
      <div>
        <strong>{title}</strong>
        <small>{state === "done" ? "Зроблено. " : ""}{text}</small>
      </div>
      {action}
    </li>
  );
}

/** Викликається лише зі сторінки instance, яка вже перевірила права. */
export async function OverviewTab({ instance, deployment, date }: Props) {
  const { id, customer, product, productVersion } = instance;
  const archived = instance.status === "ARCHIVED";
  if (archived) {
    return (
      <p>
        Instance в архіві. <Link href={`/instances/${id}?tab=more`}>Відновити</Link>
      </p>
    );
  }

  const license = instance.licenses.find((l) => !l.revokedAt);
  const subscription = await db.subscription.findFirst({ where: { instanceId: id, endedAt: null }, select: { id: true, paidThrough: true, trialEndsAt: true } });
  const server = instance.serverId ? await db.server.findUnique({ where: { id: instance.serverId }, select: { name: true } }) : null;
  const state = launchState({
    manifest: productVersion.manifest as Manifest,
    publicConfig: instance.publicConfig,
    domains: instance.domains,
    serverId: instance.serverId,
    deployment,
  });
  const tab = (name: string) => `/instances/${id}?tab=${name}`;
  const button = (href: string, label: string, primary = false) => (
    <Link className={primary ? "button primary" : "button"} href={href}>{label}</Link>
  );
  const stepState = (key: keyof typeof state.done) => (state.done[key] ? "done" : state.next === key ? "now" : "todo");

  const money = (
    <section className="card">
      <h2>Гроші та доступ</h2>
      <p>Запуск не блокують.</p>
      <ol className="checklist">
        <Step
          state={license ? "done" : "todo"} mark="–" title="Ліцензія" text={license ? license.mode : "Не задана"}
          action={button(tab("access"), license ? "Відкрити" : "Задати")}
        />
        <Step
          state={instance.credentials.length ? "done" : "todo"} mark="–" title="Ключ"
          text={instance.credentials.length ? `Чинних ключів: ${instance.credentials.length}` : "Чинних ключів немає"}
          action={button(tab("access"), instance.credentials.length ? "Відкрити" : "Випустити")}
        />
        {license?.mode !== "PERPETUAL" && (
          <Step
            state={subscription ? "done" : "todo"} mark="–" title="Підписка"
            text={
              !subscription ? "Немає"
              : subscription.paidThrough ? `Оплачено до ${date(subscription.paidThrough)}`
              : subscription.trialEndsAt ? `Пробний період до ${date(subscription.trialEndsAt)}`
              : "Ще не оплачена"
            }
            action={
              subscription
                ? button(`/subscriptions/${subscription.id}`, "Відкрити")
                : button(`/subscriptions/new?instance=${id}`, "Створити")
            }
          />
        )}
      </ol>
      <p><Link href={`/subscriptions?instance=${id}`}>Усі підписки instance</Link></p>
    </section>
  );

  if (deployment?.status === "SUCCEEDED") {
    const newer = product.versions
      .filter((v) => compareVersions(v.version, productVersion.version) > 0)
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    return (
      <>
        <section className={newer ? "card highlight" : "card"}>
          <h2>{newer ? `Доступна версія ${newer.version}` : `Версія ${productVersion.version}`}</h2>
          <p>
            {newer
              ? `Зараз ${productVersion.version}. Далі: конфігурація, підтвердження, команди на сервері.`
              : "Новішої версії в каталозі немає."}
          </p>
          <p>{button(`/instances/${id}/upgrade`, newer ? "Оновити" : "Інша версія", Boolean(newer))}</p>
        </section>
        <section className="card">
          <h2>Стан</h2>
          <p>Сервер: {server?.name ?? "не призначений"}.</p>
          <p>
            {instance.heartbeat
              ? `Runtime ${instance.heartbeat.version}, ${instance.heartbeat.status}, останній heartbeat ${date(instance.heartbeat.receivedAt)}.`
              : "Heartbeat ще не надходив."}
          </p>
        </section>
        <section className="card">
          <h2>Що змінити</h2>
          <p className="actions">
            {button(tab("settings"), "Конфігурація")}
            {button(`${tab("settings")}#domains`, "Домени")}
            {button(tab("access"), "Ключі та ліцензія")}
            {button(tab("deploy"), "Журнал розгортання")}
          </p>
        </section>
        {money}
      </>
    );
  }

  const count = 1 + Object.values(state.done).filter(Boolean).length;
  return (
    <>
      <section className="card">
        <h2>Запуск</h2>
        <p>Зроблено {count} з 5.</p>
        {!state.deployable && (
          <p className="error">
            Версію {productVersion.version} (manifest формату 1) розгорнути не можна. Виберіть іншу у вкладці{" "}
            <Link href={tab("settings")}>Налаштування</Link>.
          </p>
        )}
        <ol className="checklist">
          <Step state="done" mark="1" title="Клієнт і продукт" text={`${customer.businessName}, ${product.name} ${productVersion.version}`} />
          <Step
            state={stepState("config")} mark="2" title="Конфігурація"
            text={state.done.config ? "Перевірку пройдено" : "Заповніть: не відповідає схемі версії"}
            action={button(tab("settings"), state.done.config ? "Змінити" : "Заповнити", state.next === "config")}
          />
          <Step
            state={stepState("domains")} mark="3" title="Домени"
            text={state.done.domains ? instance.domains.map((d) => d.hostname).join(", ") || "Не потрібні" : `Бракує домену для: ${state.missingDomains.join(", ")}`}
            action={button(`${tab("settings")}#domains`, state.done.domains ? "Змінити" : "Додати домен", state.next === "domains")}
          />
          <Step
            state={stepState("server")} mark="4" title="Сервер" text={server?.name ?? "Ще не призначений"}
            action={button(tab("deploy"), state.done.server ? "Змінити" : "Призначити", state.next === "server")}
          />
          <Step
            state={stepState("deployment")} mark="5" title="Розгортання"
            text={deployment ? `Крок ${deployment.completedSteps} з 7${deployment.status === "FAILED" ? ", останній зі збоєм" : ""}` : "Файли для сервера й команди. Після кроків 2–4"}
            action={state.next === "deployment" ? button(tab("deploy"), deployment ? "Продовжити" : "Почати", true) : undefined}
          />
        </ol>
      </section>
      {money}
    </>
  );
}
