import { ActionForm, Confirmation } from "../../action-form";
import * as actions from "../actions";

/** Викликається лише зі сторінки instance, яка вже перевірила права. */
export function ArchiveTab({ instance, archived }: { instance: { id: string; status: string }; archived: boolean }) {
  const hidden = <input type="hidden" name="id" value={instance.id} />;
  return (
    <section className="card">
        <h2>{archived ? "Відновити з архіву" : "Архівувати"}</h2>
        {!archived && <p>Архів відкликає всі ключі.</p>}
        <ActionForm key={instance.status} action={actions.setInstanceStatus} submit={archived ? "Відновити" : "Архівувати"}>
          {hidden}
          <input type="hidden" name="status" value={archived ? "ACTIVE" : "ARCHIVED"} />
          <Confirmation />
        </ActionForm>
    </section>
  );
}
