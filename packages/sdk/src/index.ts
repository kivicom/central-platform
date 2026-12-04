/** Клієнт контракту v1 Central Platform. Без runtime-залежностей. */
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";

export const SCHEMA_VERSION = 1;
export const SNAPSHOT_TYP = "entitlement-snapshot";
export const LICENSE_TYP = "offline-license";
export const EVENT_TYPES = [
  "runtime.started",
  "entitlements.applied",
  "entitlements.rejected",
  "safe_mode.entered",
  "safe_mode.exited",
] as const;

export type Status = "NONE" | "PENDING" | "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED" | "CANCELED" | "PERPETUAL";
export type Mode = "FULL" | "SAFE";

export type Claims = {
  schemaVersion: typeof SCHEMA_VERSION;
  instanceId: string;
  productSlug: string;
  planVersionId: string | null;
  revision: number;
  status: Status;
  mode: Mode;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  issuedAt: string;
  /** Лише в snapshot. Offline-ліцензія строку не має. */
  expiresAt?: string;
};

export type Rejection =
  | "malformed"
  | "algorithm"
  | "unknown_key"
  | "signature"
  | "schema"
  | "instance"
  | "product"
  | "expired"
  | "future"
  | "revision";

export class SnapshotRejected extends Error {
  constructor(public reason: Rejection) {
    super(`snapshot відхилено: ${reason}`);
  }
}

export type Expected = { instanceId: string; productSlug: string; publicKeys: Record<string, string | KeyObject> };

const SKEW_MS = 5 * 60_000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const decode = (part: string): unknown => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new SnapshotRejected("malformed");
  }
};

/** Перевіряє підпис і належність. Строк і revision перевіряє клієнт: вони залежать від кешу. */
export function verifyToken(token: string, expected: Expected): { typ: string; claims: Claims } {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) throw new SnapshotRejected("malformed");
  const [head, body, signature] = parts as [string, string, string];
  const header = decode(head);
  if (!isObject(header)) throw new SnapshotRejected("malformed");
  // Алгоритм фіксований: заголовок лише звіряється, нічого не обирає.
  if (header.alg !== "EdDSA" || (header.typ !== SNAPSHOT_TYP && header.typ !== LICENSE_TYP)) {
    throw new SnapshotRejected("algorithm");
  }
  const kid = header.kid;
  if (typeof kid !== "string" || !Object.hasOwn(expected.publicKeys, kid)) throw new SnapshotRejected("unknown_key");
  const source = expected.publicKeys[kid]!;
  const key = typeof source === "string" ? createPublicKey(source) : source;
  if (key.asymmetricKeyType !== "ed25519") throw new SnapshotRejected("algorithm");
  if (!verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) {
    throw new SnapshotRejected("signature");
  }
  const claims = decode(body) as Claims;
  const valid =
    isObject(claims) &&
    claims.schemaVersion === SCHEMA_VERSION &&
    Number.isSafeInteger(claims.revision) &&
    (claims.mode === "FULL" || claims.mode === "SAFE") &&
    isObject(claims.features) &&
    isObject(claims.limits) &&
    !Number.isNaN(Date.parse(claims.issuedAt)) &&
    (header.typ === LICENSE_TYP ? claims.expiresAt === undefined : !Number.isNaN(Date.parse(claims.expiresAt ?? "")));
  if (!valid) throw new SnapshotRejected("schema");
  if (claims.instanceId !== expected.instanceId) throw new SnapshotRejected("instance");
  if (claims.productSlug !== expected.productSlug) throw new SnapshotRejected("product");
  return { typ: header.typ as string, claims };
}

/** seenAt — найпізніший час, який бачив runtime: переведення годинника назад не продовжує snapshot. */
export type Cached = { token: string; seenAt: number };
export type Store = { load(): Promise<Cached | null>; save(value: Cached): Promise<void> };

export function memoryStore(): Store {
  let value: Cached | null = null;
  return {
    load: async () => value,
    save: async (next) => void (value = next),
  };
}

/** Атомарно: тимчасовий файл і rename. */
export function fileStore(path: string): Store {
  return {
    async load() {
      try {
        const value = JSON.parse(await readFile(path, "utf8"));
        return typeof value?.token === "string" && Number.isFinite(value.seenAt) ? value : null;
      } catch {
        return null;
      }
    },
    async save(value) {
      const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
      await rename(temporary, path);
    },
  };
}

export type Entitlements = {
  source: "snapshot" | "license" | "none";
  mode: Mode;
  status: Status;
  revision: number;
  planVersionId: string | null;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  expiresAt: Date | null;
};

export type RefreshResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: Rejection | "network" | "unauthorized" | "forbidden" | "rate_limited" | "unavailable" | "store" };

export type Options = Expected & {
  baseUrl: string;
  /** Функція дозволяє замінити ключ під час ротації без перезапуску. */
  credential: string | (() => string | Promise<string>);
  store: Store;
  pollMs?: number;
  timeoutMs?: number;
  now?: () => number;
  fetch?: typeof fetch;
  onRefresh?: (result: RefreshResult) => void;
};

export function createEntitlementClient(options: Options) {
  const url = new URL(options.baseUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("baseUrl: http дозволений лише для localhost");
  }
  const clock = options.now ?? Date.now;
  const send = options.fetch ?? fetch;
  const pollMs = options.pollMs ?? 5 * 60_000;

  type State = { token: string; typ: string; claims: Claims; seenAt: number };
  let state: State | null = null;
  let etag: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let failures = 0;
  let fetchedAt = -Infinity;
  let inFlight: Promise<RefreshResult> | null = null;

  const effectiveNow = () => Math.max(clock(), state?.seenAt ?? 0);
  const expired = () => !!state?.claims.expiresAt && effectiveNow() >= Date.parse(state.claims.expiresAt);

  /** Читає кеш (його міг оновити інший процес). Пошкоджений чи чужий кеш ігнорується. */
  async function load(): Promise<void> {
    try {
      const cached = await options.store.load();
      if (!cached) return;
      const { typ, claims } = verifyToken(cached.token, options);
      if (state && claims.revision < state.claims.revision) return;
      const seenAt = Math.max(cached.seenAt, state?.token === cached.token ? state.seenAt : 0);
      state = { token: cached.token, typ, claims, seenAt };
    } catch {
      // Без довіреного кешу runtime лишається в SAFE.
    }
  }

  /** Приймає новий token: підпис, строк, монотонна revision. */
  async function accept(token: string): Promise<boolean> {
    const { typ, claims } = verifyToken(token, options);
    const now = clock();
    const issuedAt = Date.parse(claims.issuedAt);
    if (issuedAt > now + SKEW_MS) throw new SnapshotRejected("future");
    if (claims.expiresAt && Date.parse(claims.expiresAt) <= now - SKEW_MS) throw new SnapshotRejected("expired");
    const current = state?.claims;
    if (current && (claims.revision < current.revision ||
      (claims.revision === current.revision && issuedAt < Date.parse(current.issuedAt)))) {
      throw new SnapshotRejected("revision");
    }
    const changed = claims.revision !== current?.revision;
    // Свіжий підписаний token скидає seenAt: помилково переведений уперед годинник не блокує назавжди.
    const next = { token, typ, claims, seenAt: Math.max(now, issuedAt) };
    await options.store.save({ token, seenAt: next.seenAt });
    state = next;
    return changed;
  }

  async function request(path: string, init: RequestInit = {}) {
    const credential = typeof options.credential === "function" ? await options.credential() : options.credential;
    return send(new URL(`/api/v1/instance/${path}`, url), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      headers: {
        ...(init.headers as Record<string, string>),
        authorization: `Bearer ${credential}`,
        "x-instance-id": options.instanceId,
      },
    });
  }

  const failure = (status: number): RefreshResult => ({
    ok: false,
    error:
      status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 429 ? "rate_limited" : "unavailable",
  });

  /** Запам'ятовує час і без зв'язку: інакше після перезапуску годинник можна перевести назад. */
  async function remember() {
    if (!state) return;
    state.seenAt = Math.max(state.seenAt, clock());
    await options.store.save({ token: state.token, seenAt: state.seenAt }).catch(() => {});
  }

  async function fetchOnce(): Promise<RefreshResult> {
    await load();
    let response: Response;
    let token: unknown;
    try {
      response = await request("entitlements", { headers: etag && state && !expired() ? { "if-none-match": etag } : {} });
      if (response.status === 304) {
        await remember();
        return { ok: true, changed: false };
      }
      // Будь-яка помилка, зокрема 401, не стирає кеш: він діє до expiresAt.
      if (!response.ok) return failure(response.status);
      token = ((await response.json()) as { token?: unknown }).token;
    } catch {
      return { ok: false, error: "network" };
    }
    try {
      const changed = await accept(token as string);
      etag = response.headers.get("etag");
      return { ok: true, changed };
    } catch (error) {
      return { ok: false, error: error instanceof SnapshotRejected ? error.reason : "store" };
    }
  }

  /** Ніколи не кидає виняток: недоступний Central не повинен зупиняти роботу продукту. */
  function refresh(): Promise<RefreshResult> {
    inFlight ??= fetchOnce()
      .then(async (result) => {
        if (!result.ok) await remember();
        fetchedAt = clock();
        failures = result.ok ? 0 : failures + 1;
        try {
          options.onRefresh?.(result);
        } catch {}
        return result;
      })
      .finally(() => (inFlight = null));
    return inFlight;
  }

  function schedule() {
    if (!running) return;
    // Backoff до 1 год і jitter ±20 %, щоб instances не приходили разом.
    const base = Math.min(pollMs * 2 ** Math.min(failures, 6), Math.max(pollMs, 3_600_000));
    timer = setTimeout(() => void refresh().then(schedule), base * (0.8 + Math.random() * 0.4));
    timer.unref?.();
  }

  function current(): Entitlements {
    if (!state) {
      return { source: "none", mode: "SAFE", status: "NONE", revision: 0, planVersionId: null, features: {}, limits: {}, expiresAt: null };
    }
    const { claims } = state;
    return {
      source: state.typ === LICENSE_TYP ? "license" : "snapshot",
      // Прострочений snapshot: features лишаються для читання й завершення, нове заборонене.
      mode: expired() ? "SAFE" : claims.mode,
      status: claims.status,
      revision: claims.revision,
      planVersionId: claims.planVersionId,
      features: { ...claims.features },
      limits: { ...claims.limits },
      expiresAt: claims.expiresAt ? new Date(claims.expiresAt) : null,
    };
  }

  async function post(path: string, body: unknown): Promise<boolean> {
    try {
      const response = await request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return response.status === 202;
    } catch {
      return false;
    }
  }

  return {
    load,
    refresh,
    current,
    /** Для serverless без фонового таймера: викликати в запиті. */
    async refreshIfStale(): Promise<Entitlements> {
      await load();
      if (clock() - fetchedAt >= pollMs) await refresh();
      return current();
    },
    async start() {
      running = true;
      await load();
      await refresh();
      clearTimeout(timer);
      schedule();
    },
    stop() {
      running = false;
      clearTimeout(timer);
    },
    /** Функція придбана. Достатньо для читання, експорту й завершення наявного, зокрема в SAFE. */
    has: (feature: string) => current().features[feature] === true,
    /** Нова платна операція: лише в FULL. */
    canStartNew: (feature: string) => current().mode === "FULL" && current().features[feature] === true,
    /** null — без обмеження; undefined — ліміту немає. */
    limit: (feature: string) => current().limits[feature],
    /** Файл offline-ліцензії, перенесений вручну. Кидає SnapshotRejected. */
    async importLicense(token: string) {
      const trimmed = token.trim();
      if (verifyToken(trimmed, options).typ !== LICENSE_TYP) throw new SnapshotRejected("schema");
      await load();
      await accept(trimmed);
    },
    heartbeat: (body: {
      version: string;
      status: "ok" | "degraded" | "error";
      metrics?: { cpuPercent?: number; memoryMb?: number; diskMb?: number; uptimeSeconds?: number };
    }) => post("heartbeat", { ...body, timestamp: new Date(clock()).toISOString() }),
    /** Повтор з тим самим eventId і timestamp не створює дубль. */
    sendEvent: (event: {
      eventId: string;
      type: (typeof EVENT_TYPES)[number];
      timestamp: string;
      metadata?: { revision?: number; reason?: string };
    }) => post("events", event),
  };
}
