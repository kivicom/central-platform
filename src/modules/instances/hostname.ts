import { domainToASCII } from "node:url";
import { UserError } from "../../lib/errors";

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lowercase punycode без крапки в кінці. IP, порт, шлях і wildcard відхиляються. */
export function normalizeHostname(input: string): string {
  const raw = input.trim().replace(/\.$/, "");
  // domainToASCII мовчки обрізав би все після / ? # та декодував %, тому спершу відсікаємо.
  const host = /[\s/\\:@?#%*[\]]/.test(raw) ? "" : domainToASCII(raw);
  const labels = host.split(".");
  const valid =
    host.length <= 253 && labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels.at(-1)!);
  if (!valid) throw new UserError("очікується домен на кшталт app.example.com");
  return host;
}
