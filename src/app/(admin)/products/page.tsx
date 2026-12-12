import Link from "next/link";
import { z } from "zod";
import { requireOwner } from "@/modules/auth/guards";
import { listProducts } from "@/modules/catalog/query";
import { Status, statusText } from "../status";

const params = z.object({
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  q: z.string().trim().max(100).optional().catch(undefined),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional().catch(undefined),
});

export default async function ProductsPage({ searchParams }: PageProps<"/products">) {
  await requireOwner();
  const { page, q, status } = params.parse(await searchParams);
  const { rows, total, pages } = await listProducts({ page, q, status });
  const href = (to: number) => ({
    pathname: "/products",
    query: { page: to, ...(q && { q }), ...(status && { status }) },
  });

  return (
    <>
      <main>
        <h1>Продукти</h1>
        <p><Link className="button primary" href="/products/new">Зареєструвати продукт</Link></p>
        <form action="/products">
          <label>
            Пошук за slug або назвою
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <label>
            Статус
            <select name="status" defaultValue={status ?? ""}>
              <option value="">Усі</option>
              <option value="ACTIVE">{statusText("ACTIVE")}</option>
              <option value="ARCHIVED">{statusText("ARCHIVED")}</option>
            </select>
          </label>
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Slug</th><th>Назва</th><th>Версія</th><th>Статус</th></tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/products/${p.slug}`}>{p.slug}</Link></td>
                  <td>{p.name}</td>
                  <td>{p.manifestVersion}</td>
                  <td><Status value={p.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {page > 1 && <Link href={href(page - 1)}>← Назад</Link>} {page} / {pages}{" "}
          {page < pages && <Link href={href(page + 1)}>Далі →</Link>}
        </p>
      </main>
    </>
  );
}
