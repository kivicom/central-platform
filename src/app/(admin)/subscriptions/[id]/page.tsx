import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { findSubscription, offeredVersions } from "@/modules/subscriptions/query";
import { accessMode, stateAt } from "@/modules/subscriptions/state";
import { termAt } from "@/modules/subscriptions/terms";
import { ActionForm, Confirmation } from "../../action-form";
import * as actions from "../actions";
import { Status } from "../../status";

export default async function SubscriptionPage({ params }: PageProps<"/subscriptions/[id]">) {
  await requireOwner();
  const { id } = await params;
  const subscription = await findSubscription(id);
  if (!subscription) notFound();

  const { customer, instance, terms } = subscription;
  const now = new Date();
  const state = stateAt(subscription, now);
  const date = (value: Date | null) => (value ? formatDate(value, customer.timezone) : "—");
  const current = termAt(terms, now).planVersion;
  const future = terms.filter((t) => t.effectiveFrom > now && termAt(terms, t.effectiveFrom) === t);
  const next = future.findLast((t) => t.planVersionId !== current.id);
  const live = state !== "CANCELED";
  const open = subscription.invoices.find((i) => i.status === "OPEN");
  const versions = live ? await offeredVersions(instance.productId, current.currency) : [];
  // Поточна версія доступна для відміни запланованої зміни.
  const choices = versions.some((v) => v.id === current.id) ? versions : [current, ...versions];
  const hidden = <input type="hidden" name="id" value={id} />;
  const key = `${state}-${subscription.cancelAtPeriodEnd}-${terms[0]!.seq}-${subscription.invoices.length}`;

  return (
    <>
      <main>
        <h1>Підписка: {instance.name}</h1>
        <p>
          <Link href={`/customers/${customer.id}`}>{customer.businessName}</Link>,{" "}
          <Link href={`/instances/${instance.id}`}>{instance.name}</Link>.
        </p>
        <p>
          <Status value={state} /> (режим {accessMode(state)}). Тариф {current.plan.name} v{current.version}:{" "}
          {formatMoney(current.monthlyMinor, current.currency)} {current.currency}/міс.
        </p>
        {next && (
          <p>З {date(next.effectiveFrom)}: {next.planVersion.plan.name} v{next.planVersion.version}.</p>
        )}
        <ul>
          <li>Trial до: {date(subscription.trialEndsAt)}</li>
          <li>Період з: {date(subscription.periodStart)}</li>
          <li>Оплачено до: {date(subscription.paidThrough)}</li>
          <li>Grace ({subscription.graceDays} дн.) до: {date(subscription.graceUntil)}</li>
          <li>Скасування в кінці періоду: {subscription.cancelAtPeriodEnd ? "так" : "ні"}</li>
          {subscription.endedAt && <li>Завершена: {date(subscription.endedAt)}</li>}
        </ul>

        {live && !subscription.cancelAtPeriodEnd && !open && (
          <>
            <h2>Виставити рахунок</h2>
            <ActionForm key={`invoice-${key}`} action={actions.issueInvoice} submit="Виставити">
              {hidden}
              <label>
                Місяців
                <select name="months">
                  {Array.from({ length: 12 }, (_, i) => <option key={i}>{i + 1}</option>)}
                </select>
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  name="includeSetup"
                  defaultChecked={!subscription.invoices.some((i) => i.status === "PAID" && i.setupMinor > 0)}
                />{" "}
                Додати підключення
              </label>
              <Confirmation />
            </ActionForm>
          </>
        )}

        <h2>Рахунки</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>№</th><th>Місяців</th><th>Сума</th><th>Статус</th></tr></thead>
            <tbody>
              {subscription.invoices.map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/invoices/${i.id}`}>{i.number}</Link></td>
                  <td>{i.months}</td>
                  <td>{formatMoney(i.amountMinor, i.currency)} {i.currency}</td>
                  <td><Status value={i.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {live && !subscription.cancelAtPeriodEnd && !open && (
          <>
            <h2>Змінити тариф</h2>
            <p>Діє з кінця оплаченого періоду або trial, без перерахунку.</p>
            <ActionForm key={`plan-${key}`} action={actions.changePlan} submit="Змінити тариф">
              {hidden}
              <label>
                Новий тариф
                <select name="planVersionId">
                  {choices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.plan.name} v{v.version}: {formatMoney(v.monthlyMinor, v.currency)} {v.currency}/міс
                    </option>
                  ))}
                </select>
              </label>
              <Confirmation />
            </ActionForm>
          </>
        )}

        {live && (state === "ACTIVE" || state === "TRIAL" || subscription.cancelAtPeriodEnd) && (
          <>
            <h2>{subscription.cancelAtPeriodEnd ? "Відмінити скасування" : "Скасувати в кінці періоду"}</h2>
            <ActionForm
              key={`cancel-${key}`}
              action={actions.changeLifecycle}
              submit={subscription.cancelAtPeriodEnd ? "Відмінити скасування" : "Запланувати скасування"}
            >
              {hidden}
              <input type="hidden" name="kind" value={subscription.cancelAtPeriodEnd ? "resume" : "schedule"} />
              <Confirmation />
            </ActionForm>
          </>
        )}
        {live && (
          <details>
            <summary>Завершити договір негайно</summary>
            <p>Доступ переходить у SAFE зараз, відкритий рахунок анулюється. Дані не видаляються.</p>
            <ActionForm action={actions.changeLifecycle} submit="Завершити негайно">
              {hidden}
              <input type="hidden" name="kind" value="end" />
              <Confirmation />
            </ActionForm>
          </details>
        )}

        <h2>Історія умов</h2>
        <ul>
          {terms.map((t) => (
            <li key={t.seq}>{t.planVersion.plan.name} v{t.planVersion.version} з {date(t.effectiveFrom)}</li>
          ))}
        </ul>
        <h2>Журнал</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>Коли</th><th>Дія</th><th>Деталі</th></tr></thead>
            <tbody>
              {subscription.history.map((h) => {
                const meta = (h.metadata ?? {}) as { reason?: string; invoice?: number };
                return (
                  <tr key={h.id}>
                    <td>{date(h.occurredAt)}</td>
                    <td>{h.action}</td>
                    <td>{meta.invoice ? `рахунок ${meta.invoice}. ` : ""}{meta.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
