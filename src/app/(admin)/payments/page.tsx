import Link from "next/link";
import { z } from "zod";
import { pageParam, searchText } from "@/lib/forms";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { listPayments } from "@/modules/subscriptions/query";
import { Nav } from "../nav";
import { Pager } from "../pager";

const params = z.object({ page: pageParam, q: searchText });

export default async function PaymentsPage({ searchParams }: PageProps<"/payments">) {
  await requireOwner();
  const { page, q } = params.parse(await searchParams);
  const { rows, total, pages } = await listPayments({ page, q });

  return (
    <>
      <Nav />
      <main>
        <h1>Платежі</h1>
        <form action="/payments">
          <label>
            Reference або заказчик
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>Дата оплати</th><th>Заказчик</th><th>Reference</th><th>Сума</th><th>Рахунок</th><th>Стан</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{p.paidAt.toISOString().slice(0, 10)}</td>
                  <td>{p.invoice.customer.businessName}</td>
                  <td><code>{p.reference}</code></td>
                  <td>{formatMoney(p.amountMinor, p.currency)} {p.currency}</td>
                  <td><Link href={`/invoices/${p.invoiceId}`}>{p.invoice.number}</Link></td>
                  <td>{p.reversedAt ? "сторно" : "чинний"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path="/payments" page={page} pages={pages} query={{ q }} />
      </main>
    </>
  );
}
