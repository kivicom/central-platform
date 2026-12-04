import Link from "next/link";
import { z } from "zod";
import { formatDate } from "@/lib/format";
import { pageParam } from "@/lib/forms";
import { requireOwner } from "@/modules/auth/guards";
import { listNotifications } from "@/modules/subscriptions/query";
import { Nav } from "../nav";
import { Pager } from "../pager";

const params = z.object({ page: pageParam });
const LABELS = { DAYS_7: "за 7 днів", DAYS_3: "за 3 дні", DAYS_1: "за 1 день" };

export default async function NotificationsPage({ searchParams }: PageProps<"/notifications">) {
  await requireOwner();
  const { page } = params.parse(await searchParams);
  const { rows, total, pages } = await listNotifications(page);

  return (
    <>
      <Nav />
      <main>
        <h1>Сповіщення</h1>
        <p>Створюються командою <code>npm run notifications:run</code>. Email не надсилається.</p>
        <p>Записів: {total}.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>Створене</th><th>Заказчик</th><th>Instance</th><th>Тип</th><th>Кінець періоду</th></tr></thead>
            <tbody>
              {rows.map((n) => {
                const { customer, instance } = n.subscription;
                return (
                  <tr key={n.id}>
                    <td>{formatDate(n.createdAt, customer.timezone)}</td>
                    <td>{customer.businessName}</td>
                    <td><Link href={`/subscriptions/${n.subscriptionId}`}>{instance.name}</Link></td>
                    <td>{LABELS[n.type]}</td>
                    <td>{formatDate(n.periodEnd, customer.timezone)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pager path="/notifications" page={page} pages={pages} query={{}} />
      </main>
    </>
  );
}
