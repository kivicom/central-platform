"use client";

import QRCode from "qrcode";
import { useState } from "react";
import { authClient, authErrorText } from "@/modules/auth/client";

type Setup = { qr: string; secret: string; backupCodes: string[] };

export function SetupForm() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const password = String(new FormData(event.currentTarget).get("password"));
    const { data, error } = await authClient.twoFactor.enable({ password });
    if (error) return setError(authErrorText(error));
    if (!("totpURI" in data)) return setError("Сервер не повернув TOTP.");
    setSetup({
      qr: await QRCode.toDataURL(data.totpURI),
      secret: new URL(data.totpURI).searchParams.get("secret") ?? "",
      backupCodes: data.backupCodes,
    });
  }

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const code = String(new FormData(event.currentTarget).get("code")).trim();
    const { error } = await authClient.twoFactor.verifyTotp({ code });
    if (error) return setError(authErrorText(error));
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- повне перезавантаження після зміни сесії
    window.location.assign("/dashboard");
  }

  return (
    <>
      {!setup ? (
        <form method="post" onSubmit={start}>
          <label>
            Поточний пароль
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <button>Почати</button>
        </form>
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- локальний data URL */}
          <img src={setup.qr} alt="QR-код для застосунку автентифікації" width={200} height={200} />
          <p>
            Або введи вручну: <code>{setup.secret}</code>
          </p>
          <h2>Резервні коди</h2>
          <p>Збережи їх зараз у менеджері паролів: вдруге вони не показуються.</p>
          <ul className="codes">
            {setup.backupCodes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <form method="post" onSubmit={confirm}>
            <label>
              Код з застосунку
              <input name="code" autoComplete="one-time-code" inputMode="numeric" required />
            </label>
            <button>Увімкнути MFA</button>
          </form>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
