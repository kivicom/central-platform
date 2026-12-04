import { requireOwner } from "@/modules/auth/guards";
import { ActionForm } from "../../action-form";
import { Nav } from "../../nav";
import { createCustomer } from "../actions";
import { CustomerFields } from "../fields";

export default async function NewCustomerPage() {
  await requireOwner();
  return (
    <>
      <Nav />
      <main>
        <h1>Новий заказчик</h1>
        <ActionForm action={createCustomer} submit="Створити">
          <CustomerFields />
        </ActionForm>
      </main>
    </>
  );
}
