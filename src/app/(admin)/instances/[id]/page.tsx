import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { requireOwner } from "@/modules/auth/guards";
import { liveDeployment } from "@/modules/deployments/service";
import { findInstance } from "@/modules/instances/query";
import { AccessTab } from "./access";
import { ArchiveTab } from "./archive";
import { DeploymentSection } from "./deployment";
import { OverviewTab } from "./overview";
import { SettingsTab } from "./settings";

const TABS = [
  ["overview", "Огляд"],
  ["deploy", "Розгортання"],
  ["settings", "Налаштування"],
  ["access", "Доступ"],
  ["more", "Архів"],
] as const;

export default async function InstancePage({ params, searchParams }: PageProps<"/instances/[id]">) {
  await requireOwner();
  const { id } = await params;
  const instance = await findInstance(id);
  if (!instance) notFound();
  const query = await searchParams;
  const tab = TABS.find(([key]) => key === query.tab)?.[0] ?? "overview";

  const { customer, product, productVersion } = instance;
  const date = (value: Date) => formatDate(value, customer.timezone);
  const archived = instance.status === "ARCHIVED";
  const deployment = await liveDeployment(db, id);
  const badge = archived ? "В архіві" : deployment?.status === "SUCCEEDED" ? "Розгорнутий" : "Не запущений";

  return (
    <>
      <main>
        <p><Link href="/instances">Instances</Link> / {instance.name}</p>
        <h1>
          {instance.name} <span className={badge === "Розгорнутий" ? "badge ok" : "badge"}>{badge}</span>
        </h1>
        <p>Окрема запущена копія продукту для клієнта.</p>
        <dl className="facts">
          <div><dt>Клієнт</dt><dd><Link href={`/customers/${customer.id}`}>{customer.businessName}</Link></dd></div>
          <div><dt>Продукт</dt><dd><Link href={`/products/${product.slug}`}>{product.name}</Link></dd></div>
          <div><dt>Версія</dt><dd>{productVersion.version}</dd></div>
          <div>
            <dt>Адреси</dt>
            <dd>
              {instance.domains.length === 0 ? "ще немає" : instance.domains.map((d) => (
                <div key={d.id}><a href={`https://${d.hostname}`} target="_blank" rel="noreferrer">{d.hostname}</a></div>
              ))}
            </dd>
          </div>
          <div><dt>Створений</dt><dd>{date(instance.createdAt)}</dd></div>
        </dl>
        <details>
          <summary>Технічний ID</summary>
          <code>{id}</code>
        </details>

        <div className="tabs">
          {TABS.map(([key, label]) => (
            <Link key={key} href={`/instances/${id}?tab=${key}`} aria-current={key === tab ? "page" : undefined}>{label}</Link>
          ))}
        </div>

        {tab === "overview" && <OverviewTab instance={instance} deployment={deployment} date={date} />}
        {tab === "deploy" &&
          (archived ? <p>Instance в архіві.</p> : <DeploymentSection instanceId={id} serverId={instance.serverId} date={date} />)}
        {tab === "settings" && <SettingsTab instance={instance} deployment={deployment} />}
        {tab === "access" && <AccessTab instance={instance} date={date} />}
        {tab === "more" && <ArchiveTab instance={instance} archived={archived} />}
      </main>
    </>
  );
}
