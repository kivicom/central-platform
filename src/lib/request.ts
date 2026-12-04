import { appOrigin } from "./env";

/** IP виставляє reverse proxy (Caddy перезаписує заголовок клієнта). */
export const IP_HEADER = "x-real-ip";

export function requestMeta(headers: Headers | undefined) {
  return {
    ip: headers?.get(IP_HEADER) ?? null,
    requestId: headers?.get("x-request-id") ?? crypto.randomUUID(),
  };
}

export function isSameOrigin(headers: Headers): boolean {
  return headers.get("origin") === appOrigin;
}
