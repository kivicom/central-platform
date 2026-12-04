import { createHmac } from "node:crypto";
import { handleAuthRequest } from "../../src/modules/auth/handler";

export const ORIGIN = "http://localhost:3000";
let ipCounter = 0;
export const nextIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

/** Мінімальний «браузер»: зберігає cookie між запитами. */
export class Client {
  cookies = new Map<string, string>();
  constructor(public ip = nextIp()) {}

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async call(path: string, body?: unknown, { origin = ORIGIN, method = "POST" } = {}) {
    const headers: Record<string, string> = { "x-real-ip": this.ip, cookie: this.cookieHeader() };
    if (origin) headers.origin = origin;
    if (method !== "GET") headers["content-type"] = "application/json";
    const response = await handleAuthRequest(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method,
        headers,
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      }),
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const [name, value] = [pair!.slice(0, eq), pair!.slice(eq + 1)];
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const text = await response.text();
    return { status: response.status, setCookie: response.headers.getSetCookie(), body: text ? JSON.parse(text) : null };
  }

  async session() {
    return (await this.call("/get-session", undefined, { method: "GET" })).body;
  }
}

/** RFC 6238, SHA-1, 6 цифр, крок 30 с. */
export function totp(uri: string, stepOffset = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...new URL(uri).searchParams.get("secret")!.toUpperCase()]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[19]! & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
