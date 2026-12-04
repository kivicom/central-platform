"use client";

import { useState } from "react";
import { authClient, authErrorText } from "@/modules/auth/client";

export default function TwoFactorPage() {
  const [error, setError] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code")).trim();
    setPending(true);
    setError("");
    const { error } = useBackup
      ? await authClient.twoFactor.verifyBackupCode({ code })
      : await authClient.twoFactor.verifyTotp({ code });
    if (error) {
      setError(authErrorText(error));
      setPending(false);
      return;
    }
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- повне перезавантаження після зміни сесії
    window.location.assign("/dashboard");
  }

  return (
    <main>
      <h1>Другий фактор</h1>
      <form method="post" onSubmit={submit}>
        <label>
          {useBackup ? "Резервний код" : "Код з застосунку"}
          <input name="code" autoComplete="one-time-code" inputMode={useBackup ? "text" : "numeric"} required />
        </label>
        <button disabled={pending}>Підтвердити</button>
        <button type="button" onClick={() => setUseBackup(!useBackup)}>
          {useBackup ? "Ввести код із застосунку" : "Ввести резервний код"}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <a href="/login">Почати вхід спочатку</a>
    </main>
  );
}
