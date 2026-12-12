import { requireOwner } from "@/modules/auth/guards";
import { ManifestForm } from "../manifest-form";

export default async function NewProductPage() {
  await requireOwner();
  return (
    <>
      <main>
        <h1>Новий продукт</h1>
        <p>Secrets у manifest не вписуються, лише їхні імена.</p>
        <ManifestForm />
      </main>
    </>
  );
}
