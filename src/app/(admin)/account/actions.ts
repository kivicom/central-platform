"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ownerMutation } from "@/modules/auth/guards";

const profileSchema = z.object({ name: z.string().trim().min(1).max(100) });

export async function updateProfile(form: FormData) {
  await ownerMutation(profileSchema, { name: form.get("name") }, async ({ data, tx, userId }) => {
    await tx.user.update({ where: { id: userId }, data: { name: data.name } });
    // У metadata лише назви полів, без значень.
    return { action: "user.profile_update", targetType: "user", targetId: userId, metadata: { changedFields: ["name"] } };
  });
  revalidatePath("/account");
}

export async function revokeOtherSessions() {
  await ownerMutation(z.object({}), {}, async ({ tx, userId, sessionId }) => {
    const { count } = await tx.session.deleteMany({ where: { userId, id: { not: sessionId } } });
    return { action: "auth.sessions_revoke", targetType: "user", targetId: userId, metadata: { revokedCount: count } };
  });
  revalidatePath("/account");
}
