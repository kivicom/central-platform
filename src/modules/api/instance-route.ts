import { requestMeta } from "../../lib/request";
import { authenticateInstance } from "../instances/credentials";
import { allow } from "./rate-limit";
import { SigningUnavailable } from "./signing";

const ERRORS = {
  invalid_request: [400, "Некоректний запит"],
  invalid_credential: [401, "Недійсний credential"],
  forbidden: [403, "Доступ заборонено"],
  conflict: [409, "Конфлікт з раніше надісланими даними"],
  payload_too_large: [413, "Тіло запиту завелике"],
  rate_limited: [429, "Забагато запитів"],
  unavailable: [503, "Сервіс тимчасово недоступний"],
} as const;

export class ApiError extends Error {
  constructor(public code: keyof typeof ERRORS) {
    super(code);
  }
}

const MAX_BODY = 8192;

type Instance = NonNullable<Awaited<ReturnType<typeof authenticateInstance>>>;
type Context = { instance: Instance; request: Request; body: () => Promise<Record<string, unknown>> };

async function readBody(request: Request): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ApiError("payload_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Guard кожного route API v1. Instance визначається лише за credential; Authorization і тіла не логуються. */
export function instanceRoute(handler: (context: Context) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    const { requestId, ip } = requestMeta(request.headers);
    try {
      const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      const instance = token ? await authenticateInstance(token) : null;
      if (!instance) throw new ApiError(allow("failure", ip ?? "unknown") ? "invalid_credential" : "rate_limited");
      if (!allow("instance", instance.id)) throw new ApiError("rate_limited");

      const claimed = (value: unknown) => {
        if (value !== undefined && value !== null && value !== instance.id) throw new ApiError("forbidden");
      };
      claimed(request.headers.get("x-instance-id"));
      const body = async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(await readBody(request));
        } catch (error) {
          throw error instanceof ApiError ? error : new ApiError("invalid_request");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ApiError("invalid_request");
        const { instanceId, ...rest } = parsed as Record<string, unknown>;
        claimed(instanceId);
        return rest;
      };
      return await handler({ instance, request, body });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "unavailable";
      if (!(error instanceof ApiError)) {
        const detail = error instanceof SigningUnavailable ? error.message : error instanceof Error ? error.name : "unknown";
        console.error(`api/v1 ${requestId}: ${detail}`);
      }
      const [status, message] = ERRORS[code];
      return Response.json(
        { code, message, requestId },
        { status, headers: status === 429 ? { "retry-after": "60" } : undefined },
      );
    }
  };
}
