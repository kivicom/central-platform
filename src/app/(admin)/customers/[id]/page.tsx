import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { formatDate } from "@/lib/format";
import { pageParam } from "@/lib/forms";
import { requireOwner } from "@/modules/auth/guards";
import { findCustomer } from "@/modules/customers/query";
import { listInstances } from "@/modules/instances/query";
import { ActionForm, Confirmation } from "../../action-form";
import { InstanceTable } from "../../instances/table";
import { Pager } from "../../pager";
import { setCustomerStatus, updateCustomer } from "../actions";
import { CustomerFields } from "../fields";
import { Status } from "../../status";

export default async function CustomerPage({ params, searchParams }: PageProps<"/customers/[id]">) {
  await requireOwner();
  const { id } = await params;
  const customer = await findCustomer(id);
  if (!customer) notFound();
  const page = z.object({ page: pageParam }).parse(await searchParams).page;
  const instances = await listInstances({ page, customerId: id });
  const archived = customer.status === "ARCHIVED";

  return (
    <>
      <main>
        <h1>{customer.businessName}</h1>
        <p><Status value={customer.status} /> Створений {formatDate(customer.createdAt, customer.timezone)}.</p>

        <h2>Instances</h2>
        {!archived && <p><Link className="button primary" href={`/instances/new?customer=${id}`}>Додати instance</Link></p>}
        <InstanceTable rows={instances.rows} />
        <Pager path={`/customers/${id}`} page={page} pages={instances.pages} query={{}} />

        {!archived && (
          <>
            <h2>Дані клієнта</h2>
            <ActionForm action={updateCustomer} submit="Зберегти">
              <input type="hidden" name="id" value={id} />
              <CustomerFields customer={customer} />
            </ActionForm>
          </>
        )}

        <h2>{archived ? "Відновити з архіву" : "Архівувати"}</h2>
        <ActionForm key={customer.status} action={setCustomerStatus} submit={archived ? "Відновити" : "Архівувати"}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="status" value={archived ? "ACTIVE" : "ARCHIVED"} />
          <Confirmation />
        </ActionForm>
      </main>
    </>
  );
}
