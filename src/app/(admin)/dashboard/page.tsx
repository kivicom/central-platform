import Link from "next/link";
import { z } from "zod";
import { formatMoney } from "@/lib/money";
import { monthOf, monthParam } from "@/lib/month";
import { requireOwner } from "@/modules/auth/guards";
import { summary, type Totals } from "@/modules/dashboard/summary";
import { STATES } from "@/modules/subscriptions/state";
import { Nav } from "../nav";

const params = z.object({ month: monthParam });

type Column = [title: string, value: (t: Totals) => number];
const NOW_COLUMNS: Column[] = [
  ["MRR", (t) => t.mrr],
  ["з них скасовується", (t) => t.mrrCanceling],
  ["Trial (не в MRR)", (t) => t.trialMrr],
  ["Прострочені рахунки", (t) => t.overdue],
  ["Прострочено без рахунку, за міс.", (t) => t.overdueUninvoicedMonthly],
];
const MONTH_COLUMNS: Column[] = [
  ["Фактичні платежі", (t) => t.received],
  ["з них разові підключення", (t) => t.setup],
  ["Витрати", (t) => t.expenses],
  ["з них податки", (t) => t.tax],
  ["Грошовий результат", (t) => t.received - t.expenses],
];

function MoneyTable({ rows, columns }: { rows: (Totals & { currency: string })[]; columns: Column[] }) {
  if (!rows.length) return <p>Даних немає.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr><th>Валюта</th>{columns.map(([title]) => <th key={title}>{title}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.currency}>
              <th>{row.currency}</th>
              {columns.map(([title, value]) => <td key={title}>{formatMoney(value(row), row.currency)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  const { user } = await requireOwner();
  const now = new Date();
  const month = params.parse(await searchParams).month ?? monthOf(now);
  const { counts, currencies, overdueInvoices, overdueUninvoiced } = await summary(month, now);
  const rowsWith = (columns: Column[]) => currencies.filter((row) => columns.some(([, value]) => value(row) !== 0));

  return (
    <>
      <Nav />
      <main>
        <h1>Огляд</h1>
        <p>Вітаю, {user.name}. Суми в різних валютах не складаються й не конвертуються.</p>

        <h2>Зараз</h2>
        <p><strong>Активні підписки: {counts.ACTIVE}</strong></p>
        <p>
          {STATES.map((state) => (
            <span key={state}>
              <Link href={`/subscriptions?state=${state}`}>{state}: {counts[state]}</Link>{" "}
            </span>
          ))}
        </p>
        <p>Прострочених рахунків: {overdueInvoices}. Прострочених підписок без рахунку: {overdueUninvoiced}.</p>
        <MoneyTable rows={rowsWith(NOW_COLUMNS)} columns={NOW_COLUMNS} />
        <p>
          MRR — місячна ціна чинних умов підписок ACTIVE і PAST_DUE. Прострочка — PAST_DUE і SUSPENDED після оплаченого
          періоду.
        </p>

        <h2>За місяць {month} (UTC)</h2>
        <form action="/dashboard">
          <label>
            Місяць
            <input name="month" type="month" defaultValue={month} />
          </label>
          <button>Показати</button>
        </form>
        <MoneyTable rows={rowsWith(MONTH_COLUMNS)} columns={MONTH_COLUMNS} />
        <p>
          <Link href="/payments">Платежі</Link> без сторнованих за датою оплати, <Link href={`/expenses?month=${month}`}>витрати</Link>{" "}
          без анульованих. Продажі perpetual-ліцензій не враховані. Це не бухгалтерський прибуток.
        </p>
      </main>
    </>
  );
}
