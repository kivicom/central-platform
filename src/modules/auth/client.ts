"use client";

import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({ plugins: [twoFactorClient()] });

export function authErrorText(error: { status?: number; message?: string }): string {
  if (error.status === 429) return "Забагато спроб. Зачекай хвилину.";
  return error.message || "Не вдалося виконати запит.";
}
