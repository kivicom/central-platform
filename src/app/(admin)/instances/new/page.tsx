import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireOwner } from "@/modules/auth/guards";
import { findCustomer } from "@/modules/customers/query";
import { ActionForm } from "../../action-form";
import { Nav } from "../../nav";
import { createInstance } from "../actions";

export default async function NewInstancePage({ searchParams }: PageProps<"/instances/new">) {
  await requireOwner();
  const { customer: id } = await searchParams;
  const customer = typeof id === "string" ? await findCustomer(id) : null;
  if (customer?.status !== "ACTIVE") notFound();
  const products = await db.product.findMany({ where: { status: "ACTIVE" }, orderBy: { slug: "asc" } });

  return (
    <>
      <Nav />
      <main>
        <h1>Новий instance: {customer.businessName}</h1>
        <ActionForm action={createInstance} submit="Створити">
          <input type="hidden" name="customerId" value={customer.id} />
          <label>
            Назва
            <input name="name" required maxLength={100} />
          </label>
          <label>
            Продукт
            <select name="productId" required defaultValue="">
              <option value="" disabled>Оберіть</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>{p.name} {p.manifestVersion}</option>
              ))}
            </select>
          </label>
        </ActionForm>
      </main>
    </>
  );
}
