import { requireOwner } from "@/modules/auth/guards";
import { ActionForm } from "../../action-form";
import { createCustomer } from "../actions";
import { CustomerFields } from "../fields";

export default async function NewCustomerPage() {
  await requireOwner();
  return (
    <>
      <main>
        <h1>Новий клієнт</h1>
        <ActionForm action={createCustomer} submit="Створити">
          <CustomerFields />
        </ActionForm>
      </main>
    </>
  );
}
