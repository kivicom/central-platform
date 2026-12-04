import Link from "next/link";
import { z } from "zod";
import { AUDIT_ACTIONS } from "@/modules/audit/actions";
import { listAudit } from "@/modules/audit/query";
import { requireOwner } from "@/modules/auth/guards";
import { Nav } from "../nav";

const params = z.object({
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  action: z.enum(AUDIT_ACTIONS).optional().catch(undefined),
});

export default async function AuditPage({ searchParams }: PageProps<"/audit">) {
  await requireOwner();
  const { page, action } = params.parse(await searchParams);
  const { rows, total, pages } = await listAudit({ page, action });
  const href = (to: number) => ({ pathname: "/audit", query: { page: to, ...(action && { action }) } });

  return (
    <>
      <Nav />
      <main>
        <h1>Audit</h1>
        <form action="/audit">
          <label>
            Дія
            <select name="action" defaultValue={action ?? ""}>
              <option value="">Усі</option>
              {AUDIT_ACTIONS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          <button>Фільтрувати</button>
        </form>
        <p>Записів: {total}. Час у UTC.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Час</th><th>Дія</th><th>Результат</th><th>Актор</th><th>Ціль</th><th>IP</th><th>Деталі</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.occurredAt.toISOString().replace("T", " ").slice(0, 19)}</td>
                  <td>{row.action}</td>
                  <td>{row.outcome}</td>
                  <td>{row.actorId ?? row.actorType}</td>
                  <td>{row.targetId ? `${row.targetType}:${row.targetId}` : "—"}</td>
                  <td>{row.ip ?? "—"}</td>
                  <td>{row.metadata ? JSON.stringify(row.metadata) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {page > 1 && <Link href={href(page - 1)}>← Новіші</Link>} {page} / {pages}{" "}
          {page < pages && <Link href={href(page + 1)}>Старіші →</Link>}
        </p>
      </main>
    </>
  );
}
