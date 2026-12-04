import { db } from "../../lib/db";
import { monthRange } from "../../lib/month";
import { stateWhere, STATES, type State } from "../subscriptions/state";
import { termAt } from "../subscriptions/terms";

const empty = () => ({
  // Стан на зараз.
  mrr: 0,
  mrrCanceling: 0, // частина mrr
  trialMrr: 0,
  overdue: 0,
  overdueUninvoicedMonthly: 0,
  // За вибраний місяць.
  received: 0,
  setup: 0, // частина received
  expenses: 0,
  tax: 0, // частина expenses
});
export type Totals = ReturnType<typeof empty>;

/**
 * Показники по валютах: суми різних валют ніколи не складаються.
 * Один знімок БД (REPEATABLE READ), щоб цифри узгоджувалися між собою.
 * Запити послідовні: транзакція тримає одне з'єднання.
 */
export function summary(month: string, now = new Date()) {
  return db.$transaction(
    async (tx) => {
      const byCurrency = new Map<string, Totals>();
      const totals = (currency: string) => {
        let row = byCurrency.get(currency);
        if (!row) byCurrency.set(currency, (row = empty()));
        return row;
      };

      const counts = {} as Record<State, number>;
      for (const state of STATES) counts[state] = await tx.subscription.count({ where: stateWhere(state, now) });

      /** Підписки стану з місячною вартістю чинних на now умов. */
      const priced = async (state: State) => {
        const where = stateWhere(state, now);
        const subscriptions = await tx.subscription.findMany({ where });
        const terms = await tx.subscriptionTerm.findMany({ where: { subscription: where }, orderBy: { seq: "desc" } });
        const versions = await tx.planVersion.findMany({ where: { id: { in: [...new Set(terms.map((t) => t.planVersionId))] } } });
        const versionById = new Map(versions.map((v) => [v.id, v]));
        const termsBySubscription = new Map<string, typeof terms>();
        for (const term of terms) {
          const list = termsBySubscription.get(term.subscriptionId);
          if (list) list.push(term);
          else termsBySubscription.set(term.subscriptionId, [term]);
        }
        return subscriptions.map((s) => {
          const version = versionById.get(termAt(termsBySubscription.get(s.id)!, now).planVersionId)!;
          return { ...s, monthlyMinor: version.monthlyMinor, currency: version.currency };
        });
      };

      const active = await priced("ACTIVE");
      const pastDue = await priced("PAST_DUE");
      for (const s of [...active, ...pastDue]) {
        const row = totals(s.currency);
        row.mrr += s.monthlyMinor;
        if (s.cancelAtPeriodEnd) row.mrrCanceling += s.monthlyMinor;
      }
      for (const s of await priced("TRIAL")) {
        if (!s.cancelAtPeriodEnd) totals(s.currency).trialMrr += s.monthlyMinor;
      }

      // Прострочка: був оплачений період. Trial, що минув без оплати, боргом не є.
      const late = [...pastDue, ...(await priced("SUSPENDED")).filter((s) => s.paidThrough)];
      const open = await tx.invoice.findMany({ where: { status: "OPEN", subscriptionId: { in: late.map((s) => s.id) } } });
      for (const invoice of open) totals(invoice.currency).overdue += invoice.amountMinor;
      const invoiced = new Set(open.map((i) => i.subscriptionId));
      const uninvoiced = late.filter((s) => !invoiced.has(s.id));
      for (const s of uninvoiced) totals(s.currency).overdueUninvoicedMonthly += s.monthlyMinor;

      const range = monthRange(month);
      const paid = { reversedAt: null, paidAt: range };
      const payments = await tx.payment.findMany({ where: paid });
      const invoices = await tx.invoice.findMany({ where: { payments: { some: paid } } });
      const setupByInvoice = new Map(invoices.map((i) => [i.id, i.setupMinor]));
      for (const payment of payments) {
        const row = totals(payment.currency);
        row.received += payment.amountMinor;
        row.setup += setupByInvoice.get(payment.invoiceId)!;
      }

      const expenses = await tx.expense.groupBy({
        by: ["currency", "category"],
        where: { voidedAt: null, spentOn: range },
        _sum: { amountMinor: true },
      });
      for (const group of expenses) {
        const row = totals(group.currency);
        row.expenses += group._sum.amountMinor!;
        if (group.category === "TAX") row.tax += group._sum.amountMinor!;
      }

      return {
        counts,
        overdueInvoices: open.length,
        overdueUninvoiced: uninvoiced.length,
        currencies: [...byCurrency].sort(([a], [b]) => a.localeCompare(b)).map(([currency, row]) => ({ currency, ...row })),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 15_000 },
  );
}
