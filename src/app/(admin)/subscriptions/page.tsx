import Link from "next/link";
import { z } from "zod";
import { formatDay } from "@/lib/format";
import { pageParam, searchText } from "@/lib/forms";
import { requireOwner } from "@/modules/auth/guards";
import { listSubscriptions } from "@/modules/subscriptions/query";
import { accessEnd, accessMode, stateAt, STATES } from "@/modules/subscriptions/state";
import { Pager } from "../pager";
import { Status, statusText } from "../status";

const params = z.object({ page: pageParam, q: searchText, instance: searchText, state: z.enum(STATES).optional().catch(undefined) });

export default async function SubscriptionsPage({ searchParams }: PageProps<"/subscriptions">) {
  await requireOwner();
  const query = params.parse(await searchParams);
  const { rows, now, total, pages } = await listSubscriptions(query);
  const { page, q, state, instance } = query;

  return (
    <>
      <main>
        <h1>Підписки</h1>
        <p>Нова підписка створюється зі сторінки <Link href="/instances">instance</Link>.</p>
        <form action="/subscriptions">
          <label>
            Пошук за клієнтом або instance
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <label>
            Стан
            <select name="state" defaultValue={state ?? ""}>
              <option value="">Усі</option>
              {STATES.map((s) => <option key={s} value={s}>{statusText(s)}</option>)}
            </select>
          </label>
          {instance && <input type="hidden" name="instance" value={instance} />}
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Клієнт</th><th>Instance</th><th>Тариф</th><th>Стан</th><th>Режим</th><th>Доступ до</th></tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const current = stateAt(s, now);
                const end = accessEnd(s);
                return (
                  <tr key={s.id}>
                    <td>{s.customer.businessName}</td>
                    <td><Link href={`/subscriptions/${s.id}`}>{s.instance.name}</Link></td>
                    <td>{s.current.plan.name} v{s.current.version}</td>
                    <td><Status value={current} /></td>
                    <td>{accessMode(current)}</td>
                    <td>{end ? formatDay(end, s.customer.timezone) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pager path="/subscriptions" page={page} pages={pages} query={{ q, state, instance }} />
      </main>
    </>
  );
}
