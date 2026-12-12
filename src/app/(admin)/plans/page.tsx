import Link from "next/link";
import { z } from "zod";
import { pageParam, searchText, statusFilter } from "@/lib/forms";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { listPlans, productOptions } from "@/modules/plans/query";
import { Pager, StatusSelect } from "../pager";
import { Status } from "../status";

const params = z.object({ page: pageParam, q: searchText, status: statusFilter, product: searchText });

export default async function PlansPage({ searchParams }: PageProps<"/plans">) {
  await requireOwner();
  const { page, q, status, product } = params.parse(await searchParams);
  const [{ rows, total, pages }, products] = await Promise.all([
    listPlans({ page, q, status, product }),
    productOptions(),
  ]);

  return (
    <>
      <main>
        <h1>Тарифи</h1>
        <p><Link className="button primary" href="/plans/new">Додати тариф</Link></p>
        <form action="/plans">
          <label>
            Пошук за назвою
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <label>
            Продукт
            <select name="product" defaultValue={product ?? ""}>
              <option value="">Усі</option>
              {products.map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}
            </select>
          </label>
          <StatusSelect value={status} />
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Назва</th><th>Продукт</th><th>Версія</th><th>На місяць</th><th>Підключення</th><th>Чернетка</th><th>Статус</th></tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/plans/${p.id}`}>{p.name}</Link></td>
                  <td>{p.product.name}</td>
                  <td>{p.latestVersion || "—"}</td>
                  <td>{p.latest ? `${formatMoney(p.latest.monthlyMinor, p.latest.currency)} ${p.latest.currency}` : "—"}</td>
                  <td>{p.latest ? `${formatMoney(p.latest.setupMinor, p.latest.currency)} ${p.latest.currency}` : "—"}</td>
                  <td>{p.draft ? "є" : "—"}</td>
                  <td><Status value={p.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path="/plans" page={page} pages={pages} query={{ q, status, product }} />
      </main>
    </>
  );
}
