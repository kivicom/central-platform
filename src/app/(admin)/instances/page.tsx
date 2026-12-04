import { z } from "zod";
import { pageParam, searchText, statusFilter } from "@/lib/forms";
import { requireOwner } from "@/modules/auth/guards";
import { listInstances } from "@/modules/instances/query";
import { Nav } from "../nav";
import { Pager, StatusSelect } from "../pager";
import { InstanceTable } from "./table";

const params = z.object({ page: pageParam, q: searchText, status: statusFilter, product: searchText });

export default async function InstancesPage({ searchParams }: PageProps<"/instances">) {
  await requireOwner();
  const { page, q, status, product } = params.parse(await searchParams);
  const { rows, total, pages } = await listInstances({ page, q, status, product });

  return (
    <>
      <Nav />
      <main>
        <h1>Instances</h1>
        <p>Новий instance створюється зі сторінки заказчика.</p>
        <form action="/instances">
          <label>
            Пошук за назвою або доменом
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <label>
            Slug продукту
            <input name="product" defaultValue={product ?? ""} maxLength={63} />
          </label>
          <StatusSelect value={status} />
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <InstanceTable rows={rows} />
        <Pager path="/instances" page={page} pages={pages} query={{ q, status, product }} />
      </main>
    </>
  );
}
