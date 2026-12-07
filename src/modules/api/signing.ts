import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { env } from "../../lib/env";

export class SigningUnavailable extends Error {}

let cached: { key: KeyObject; kid: string } | null = null;

/** Ключ читається з файла один раз: ротація = новий файл і kid та перезапуск. */
export function signingKey() {
  if (cached) return cached;
  const { ENTITLEMENT_SIGNING_KEY_FILE: file, ENTITLEMENT_SIGNING_KID: kid } = env;
  if (!file || !kid) throw new SigningUnavailable("ключ підпису не налаштований");
  let key: KeyObject;
  try {
    key = createPrivateKey(readFileSync(/* turbopackIgnore: true */ file));
  } catch {
    // Без тексту оригінальної помилки: у ній може бути фрагмент ключа.
    throw new SigningUnavailable("ключ підпису не читається");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new SigningUnavailable("потрібен ключ Ed25519");
  return (cached = { key, kid });
}

/** Публічний ключ для SDK у форматі env instance: `kid=<base64 SPKI DER>`. Кидає SigningUnavailable. */
export function publicKeyEntry(): string {
  const { key, kid } = signingKey();
  return `${kid}=${createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64")}`;
}

/** JWS compact, EdDSA. */
export function signToken(typ: string, claims: object): string {
  const { key, kid } = signingKey();
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "EdDSA", kid, typ })}.${encode(claims)}`;
  return `${input}.${sign(null, Buffer.from(input), key).toString("base64url")}`;
}
