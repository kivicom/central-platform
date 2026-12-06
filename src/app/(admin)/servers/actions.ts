"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason, recordStatus } from "@/lib/forms";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import * as servers from "@/modules/servers/service";

const refresh = () => revalidatePath("/servers");
const target = (id: string) => ({ targetType: "server", targetId: id });
const size = z.coerce.number().int("ціле число").positive("більше за нуль").max(100_000_000);
const fields = { name: z.string().trim().min(1, "обов'язкова назва").max(60), cpuMillis: size, memoryMb: size, diskMb: size };

export async function createServer(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(z.object(fields), Object.fromEntries(form), async ({ data, tx }) => {
      const { id } = await servers.createServer(tx, data);
      return { action: "server.create", ...target(id) };
    });
    refresh();
  });
}

const update = z.object({ id: z.string(), ...fields });

export async function updateServer(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(update, Object.fromEntries(form), async ({ data: { id, ...data }, tx }) => {
      await servers.updateServer(tx, id, data);
      return { action: "server.update", ...target(id) };
    });
    refresh();
  });
}

const statusChange = z.object({ id: z.string(), status: recordStatus, reason, confirm });

export async function setServerStatus(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(statusChange, Object.fromEntries(form), async ({ data, tx }) => {
      await servers.setServerStatus(tx, data.id, data.status);
      const action = data.status === "ARCHIVED" ? "server.archive" : "server.restore";
      return { action, ...target(data.id), metadata: { reason: data.reason } };
    });
    refresh();
  });
}
