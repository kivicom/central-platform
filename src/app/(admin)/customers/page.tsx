import Link from "next/link";
import { z } from "zod";
import { pageParam, searchText, statusFilter } from "@/lib/forms";
import { requireOwner } from "@/modules/auth/guards";
import { listCustomers } from "@/modules/customers/query";
import { Pager, StatusSelect } from "../pager";
import { Status } from "../status";

const params = z.object({ page: pageParam, q: searchText, status: statusFilter });

export default async function CustomersPage({ searchParams }: PageProps<"/customers">) {
  await requireOwner();
  const { page, q, status } = params.parse(await searchParams);
  const { rows, total, pages } = await listCustomers({ page, q, status });

  return (
    <>
      <main>
        <h1>Клієнти</h1>
        <p><Link className="button primary" href="/customers/new">Додати клієнта</Link></p>
        <form action="/customers">
          <label>
            Пошук за назвою або email
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <StatusSelect value={status} />
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Назва</th><th>Email</th><th>Валюта</th><th>Статус</th></tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td><Link href={`/customers/${c.id}`}>{c.businessName}</Link></td>
                  <td>{c.email ?? "—"}</td>
                  <td>{c.billingCurrency}</td>
                  <td><Status value={c.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path="/customers" page={page} pages={pages} query={{ q, status }} />
      </main>
    </>
  );
}
