"use client";

import { useState } from "react";
import { authClient, authErrorText } from "@/modules/auth/client";

export function PasswordForm({ minLength }: { minLength: number }) {
  const [message, setMessage] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const { error } = await authClient.changePassword({
      currentPassword: String(form.get("currentPassword")),
      newPassword: String(form.get("newPassword")),
      revokeOtherSessions: true,
    });
    if (error) return setMessage(authErrorText(error));
    formElement.reset();
    setMessage("Пароль змінено, інші сесії відкликані.");
  }

  return (
    <form method="post" onSubmit={submit}>
      <label>
        Поточний пароль
        <input name="currentPassword" type="password" autoComplete="current-password" required />
      </label>
      <label>
        Новий пароль (мінімум {minLength})
        <input name="newPassword" type="password" autoComplete="new-password" minLength={minLength} required />
      </label>
      <button>Змінити пароль</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
