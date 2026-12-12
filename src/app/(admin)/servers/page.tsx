import { db } from "@/lib/db";
import { requireOwner } from "@/modules/auth/guards";
import type { Manifest } from "@/modules/catalog/manifest";
import { allocated } from "@/modules/servers/service";
import { ActionForm, Confirmation } from "../action-form";
import { createServer, setServerStatus, updateServer } from "./actions";
import { Status } from "../status";

const FIELDS = [
  ["cpuMillis", "CPU, мілікори (1 ядро = 1000)"],
  ["memoryMb", "RAM, MB"],
  ["diskMb", "Disk, MB"],
] as const;

function Fields({ value }: { value?: { name: string; cpuMillis: number; memoryMb: number; diskMb: number } }) {
  return (
    <>
      <label>
        Назва
        <input name="name" required maxLength={60} defaultValue={value?.name} />
      </label>
      {FIELDS.map(([name, label]) => (
        <label key={name}>
          {label}
          <input name={name} type="number" min={1} required defaultValue={value?.[name]} />
        </label>
      ))}
    </>
  );
}

export default async function ServersPage() {
  await requireOwner();
  // Серверів небагато (CP-14 — мультисерверність), пагінація не потрібна.
  const servers = await db.server.findMany({ orderBy: { name: "asc" }, take: 100 });
  const instances = await db.instance.findMany({
    where: { status: "ACTIVE", serverId: { not: null } },
    include: { productVersion: true },
  });

  return (
    <>
      <main>
        <h1>Сервери</h1>
        <p>Вкажіть лише ємність, віддану instances, без запасу для системи. SSH-доступів і паролів тут не зберігаємо.</p>

        {servers.map((s) => {
          const used = allocated(instances.filter((i) => i.serverId === s.id).map((i) => i.productVersion.manifest as Manifest));
          return (
            <section key={s.id} className="card">
              <h2>{s.name} <Status value={s.status} /></h2>
              <p>
                Зайнято: CPU {used.cpuMillis / 1000} з {s.cpuMillis / 1000} ядер, RAM {used.memoryMb} з {s.memoryMb} MB, диск{" "}
                {used.diskMb} з {s.diskMb} MB.
              </p>
              {s.status === "ACTIVE" && (
                <details>
                  <summary>Змінити</summary>
                  <ActionForm key={s.updatedAt.getTime()} action={updateServer} submit="Зберегти">
                    <input type="hidden" name="id" value={s.id} />
                    <Fields value={s} />
                  </ActionForm>
                </details>
              )}
              <details>
                <summary>{s.status === "ACTIVE" ? "Архівувати" : "Відновити"}</summary>
                <ActionForm key={s.status} action={setServerStatus} submit="Виконати">
                  <input type="hidden" name="id" value={s.id} />
                  <input type="hidden" name="status" value={s.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE"} />
                  <Confirmation />
                </ActionForm>
              </details>
            </section>
          );
        })}

        <details className="add">
          <summary className="button primary">Додати сервер</summary>
          <ActionForm key={servers.length} action={createServer} submit="Додати">
            <Fields />
          </ActionForm>
        </details>
      </main>
    </>
  );
}
