"use client";

import { useState } from "react";
import { authClient, authErrorText } from "@/modules/auth/client";

export default function LoginPage() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    const { data, error } = await authClient.signIn.email({
      email: String(form.get("email")),
      password: String(form.get("password")),
    });
    if (error) {
      setError(authErrorText(error));
      setPending(false);
      return;
    }
    const needsCode = data && "twoFactorRedirect" in data;
    window.location.assign(needsCode ? "/login/2fa" : "/dashboard");
  }

  return (
    <main>
      <h1>Central Platform</h1>
      {/* method="post": без JS пароль не потрапить в URL */}
      <form method="post" onSubmit={submit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Пароль
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button disabled={pending}>Увійти</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}
