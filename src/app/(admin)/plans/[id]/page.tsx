import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { pageParam } from "@/lib/forms";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { findPlan, listVersions } from "@/modules/plans/query";
import { ActionForm, Confirmation } from "../../action-form";
import { Pager } from "../../pager";
import { setPlanStatus } from "../actions";
import { Status } from "../../status";

const params = z.object({ page: pageParam });

export default async function PlanPage({ params: route, searchParams }: PageProps<"/plans/[id]">) {
  await requireOwner();
  const { id } = await route;
  const plan = await findPlan(id);
  if (!plan) notFound();
  const { page } = params.parse(await searchParams);
  const { rows, pages } = await listVersions(id, page);
  const archived = plan.status === "ARCHIVED";
  const editable = !archived && plan.product.status === "ACTIVE";

  return (
    <>
      <main>
        <h1>{plan.name}</h1>
        <p>
          <Link href={`/products/${plan.product.slug}`}>{plan.product.name}</Link> <Status value={plan.status} />{" "}
          {plan.latestVersion ? `Остання версія: ${plan.latestVersion}.` : "Ще не опублікований."}
        </p>
        {plan.product.status !== "ACTIVE" && <p>Продукт в архіві: нові версії заборонені.</p>}
        {editable && (
          <p>
            <Link href={`/plans/${id}/draft`}>
              {plan.draft ? "Продовжити чернетку" : plan.latestVersion ? "Нова версія" : "Заповнити чернетку"}
            </Link>
          </p>
        )}

        <h2>Версії</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Версія</th><th>На місяць</th><th>Підключення</th><th>Manifest</th><th>Опублікована (UTC)</th><th>Причина</th></tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id}>
                  <td><Link href={`/plans/${id}/versions/${v.version}`}>{v.version}</Link></td>
                  <td>{formatMoney(v.monthlyMinor, v.currency)} {v.currency}</td>
                  <td>{formatMoney(v.setupMinor, v.currency)} {v.currency}</td>
                  <td>{v.productVersion.version}</td>
                  <td>{v.publishedAt.toISOString().replace("T", " ").slice(0, 19)}</td>
                  <td>{v.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path={`/plans/${id}`} page={page} pages={pages} query={{}} />

        <h2>{archived ? "Відновити з архіву" : "Архівувати"}</h2>
        <ActionForm key={plan.status} action={setPlanStatus} submit={archived ? "Відновити" : "Архівувати"}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="status" value={archived ? "ACTIVE" : "ARCHIVED"} />
          <Confirmation />
        </ActionForm>
      </main>
    </>
  );
}
