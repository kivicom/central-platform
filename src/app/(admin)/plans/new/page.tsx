import { requireOwner } from "@/modules/auth/guards";
import { productOptions } from "@/modules/plans/query";
import { ActionForm } from "../../action-form";
import { Nav } from "../../nav";
import { createPlan } from "../actions";

export default async function NewPlanPage() {
  await requireOwner();
  const products = (await productOptions()).filter((p) => p.status === "ACTIVE");

  return (
    <>
      <Nav />
      <main>
        <h1>Новий тариф</h1>
        <p>Назву й продукт потім змінити не можна.</p>
        <ActionForm action={createPlan} submit="Створити">
          <label>
            Продукт
            <select name="productId" required defaultValue="">
              <option value="" disabled>Оберіть</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>
            Назва
            <input name="name" required maxLength={100} />
          </label>
        </ActionForm>
      </main>
    </>
  );
}
