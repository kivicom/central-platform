import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { findInvoice } from "@/modules/subscriptions/query";
import { ActionForm, Confirmation } from "../../action-form";
import { registerPayment, reversePayment, voidInvoice } from "../../subscriptions/actions";
import { Status } from "../../status";

export default async function InvoicePage({ params }: PageProps<"/invoices/[id]">) {
  await requireOwner();
  const { id } = await params;
  const invoice = await findInvoice(id);
  if (!invoice) notFound();

  const { customer, planVersion } = invoice;
  const money = (minor: number) => `${formatMoney(minor, invoice.currency)} ${invoice.currency}`;
  const date = (value: Date) => formatDate(value, customer.timezone);
  // paidAt — календарна дата (північ UTC), timezone її не зсуває.
  const day = (value: Date) => value.toISOString().slice(0, 10);

  return (
    <>
      <main>
        <h1>Рахунок №{invoice.number}</h1>
        <p>
          <Link href={`/customers/${customer.id}`}>{customer.businessName}</Link>,{" "}
          <Link href={`/subscriptions/${invoice.subscriptionId}`}>{invoice.subscription.instance.name}</Link>.
        </p>
        <ul>
          <li>Тариф: {planVersion.plan.name} v{planVersion.version}</li>
          <li>{invoice.months} міс. × {money(invoice.monthlyMinor)}</li>
          <li>Підключення: {money(invoice.setupMinor)}</li>
          <li><strong>Разом: {money(invoice.amountMinor)}</strong></li>
          <li>Статус: <Status value={invoice.status} /></li>
          <li>Виставлений: {date(invoice.createdAt)}</li>
        </ul>

        {invoice.status === "OPEN" && (
          <>
            <h2>Зареєструвати оплату</h2>
            <p>Номери карт та інші платіжні дані сюди не вписуйте.</p>
            <ActionForm key={`pay-${invoice.payments.length}`} action={registerPayment} submit="Зареєструвати оплату">
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="idempotencyKey" value={randomUUID()} />
              <label>
                Отримана сума, {invoice.currency}
                <input name="amount" inputMode="decimal" required />
              </label>
              <label>
                Reference (номер переказу чи квитанції)
                <input name="reference" required minLength={3} maxLength={100} />
              </label>
              <label>
                Дата оплати
                <input name="paidAt" type="date" required max={day(new Date())} />
              </label>
              <Confirmation />
            </ActionForm>
            <h2>Анулювати</h2>
            <ActionForm action={voidInvoice} submit="Анулювати рахунок">
              <input type="hidden" name="id" value={id} />
              <Confirmation />
            </ActionForm>
          </>
        )}

        <h2>Платежі</h2>
        {!invoice.payments.length && <p>Немає.</p>}
        {invoice.payments.map((p) => (
          <section key={p.id}>
            <p>
              <code>{p.reference}</code>: {money(p.amountMinor)}, оплачено {day(p.paidAt)}. Період {date(p.periodStart)} →{" "}
              {date(p.periodEnd)}.
              {p.reversedAt && ` Сторновано ${date(p.reversedAt)}: ${p.reversalReason}.`}
            </p>
            {!p.reversedAt && (
              <details>
                <summary>Сторнувати помилковий запис</summary>
                <p>Кошти не повертаються: лише відкат запису та періоду.</p>
                <ActionForm action={reversePayment} submit="Сторнувати">
                  <input type="hidden" name="id" value={p.id} />
                  <Confirmation />
                </ActionForm>
              </details>
            )}
          </section>
        ))}
      </main>
    </>
  );
}
