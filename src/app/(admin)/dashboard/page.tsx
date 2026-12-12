import Link from "next/link";
import { z } from "zod";
import { formatMoney } from "@/lib/money";
import { monthOf, monthParam } from "@/lib/month";
import { requireOwner } from "@/modules/auth/guards";
import { attention } from "@/modules/dashboard/attention";
import { summary, type Totals } from "@/modules/dashboard/summary";
import { STATES, type State } from "@/modules/subscriptions/state";

const params = z.object({ month: monthParam });

const STATE_LABELS: Record<State, string> = {
  PENDING: "Очікують оплати",
  TRIAL: "Пробний період",
  ACTIVE: "Активні",
  PAST_DUE: "Прострочені",
  SUSPENDED: "Призупинені",
  CANCELED: "Скасовані",
};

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
  const tasks = await attention(now);
  if (overdueInvoices) {
    tasks.unshift({ key: "invoices", level: "urgent", text: `Прострочених рахунків: ${overdueInvoices}`, action: "До рахунків", href: "/invoices" });
  }
  if (overdueUninvoiced) {
    tasks.unshift({ key: "uninvoiced", level: "urgent", text: `Прострочених підписок без рахунку: ${overdueUninvoiced}`, action: "До підписок", href: "/subscriptions" });
  }
  const rowsWith = (columns: Column[]) => currencies.filter((row) => columns.some(([, value]) => value(row) !== 0));

  return (
    <main>
      <h1>Огляд</h1>
      <p>Вітаю, {user.name}.</p>

      <section className="card">
        <h2>Потребує уваги{tasks.length > 0 && `: ${tasks.length}`}</h2>
        {tasks.length === 0 ? (
          <p>Нічого термінового.</p>
        ) : (
          <ul className="checklist">
            {tasks.map((task) => (
              <li key={task.key} className={task.level === "urgent" ? "urgent" : undefined}>
                <span className="mark" aria-hidden="true">{task.level === "urgent" ? "!" : "•"}</span>
                <div>{task.text}</div>
                <Link className="button" href={task.href}>{task.action}</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2>Підписки зараз</h2>
        <div className="tiles">
          {STATES.map((state) => (
            <Link key={state} href={`/subscriptions?state=${state}`}>
              <strong>{counts[state]}</strong>
              <span>{STATE_LABELS[state]}</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Регулярний дохід</h2>
        <MoneyTable rows={rowsWith(NOW_COLUMNS)} columns={NOW_COLUMNS} />
        <details>
          <summary>Як це рахується</summary>
          <p>
            MRR — місячна ціна чинних умов підписок ACTIVE і PAST_DUE. Прострочка — PAST_DUE і SUSPENDED після оплаченого
            періоду. Суми в різних валютах не складаються й не конвертуються.
          </p>
        </details>
      </section>

      <section className="card">
        <h2>Гроші за місяць {month} (UTC)</h2>
        <form action="/dashboard" className="row">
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
      </section>
    </main>
  );
}
