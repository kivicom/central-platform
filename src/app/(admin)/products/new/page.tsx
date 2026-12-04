import { requireOwner } from "@/modules/auth/guards";
import { Nav } from "../../nav";
import { ManifestForm } from "../manifest-form";

export default async function NewProductPage() {
  await requireOwner();
  return (
    <>
      <Nav />
      <main>
        <h1>Новий продукт</h1>
        <p>Secrets у manifest не вписуються, лише їхні імена.</p>
        <ManifestForm />
      </main>
    </>
  );
}
