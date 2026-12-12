import Link from "next/link";
import type { listInstances } from "@/modules/instances/query";
import { Status } from "../status";

export function InstanceTable({ rows }: { rows: Awaited<ReturnType<typeof listInstances>>["rows"] }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr><th>Назва</th><th>Клієнт</th><th>Продукт</th><th>Версія</th><th>Статус</th></tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i.id}>
              <td><Link href={`/instances/${i.id}`}>{i.name}</Link></td>
              <td><Link href={`/customers/${i.customerId}`}>{i.customer.businessName}</Link></td>
              <td>{i.product.slug}</td>
              <td>{i.productVersion.version}</td>
              <td><Status value={i.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
