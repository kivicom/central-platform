import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { findPlan } from "@/modules/plans/query";
import { loadVersion } from "@/modules/plans/service";
import { Nav } from "../../../../nav";

export default async function PlanVersionPage({ params }: PageProps<"/plans/[id]/versions/[version]">) {
  await requireOwner();
  const { id, version: raw } = await params;
  const plan = await findPlan(id);
  const version = /^[1-9]\d{0,8}$/.test(raw) ? await loadVersion(db, id, Number(raw)) : null;
  if (!plan || !version) notFound();

  return (
    <>
      <Nav />
      <main>
        <h1><Link href={`/plans/${id}`}>{plan.name}</Link>, версія {version.version}</h1>
        <p>
          {formatMoney(version.monthlyMinor, version.currency)} {version.currency} на місяць, підключення{" "}
          {formatMoney(version.setupMinor, version.currency)} {version.currency}. Manifest {version.productVersion.version}.
        </p>
        <p>Опублікована {version.publishedAt.toISOString().replace("T", " ").slice(0, 19)} UTC. Причина: {version.reason}</p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Feature</th><th>Увімкнена</th><th>Ліміт</th></tr>
            </thead>
            <tbody>
              {version.features.map((f) => (
                <tr key={f.featureId}>
                  <td>{f.feature.key}</td>
                  <td>{f.enabled ? "так" : "ні"}</td>
                  <td>{f.feature.type === "LIMIT" && f.enabled ? (f.limit ?? "без обмеження") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
