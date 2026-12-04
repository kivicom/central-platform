const WINDOW_MS = 60_000;
export const LIMITS = { instance: 120, failure: 20 } as const;
const windows = new Map<string, { start: number; count: number }>();

/** Фіксоване вікно в пам'яті одного процесу. Повертає false, коли ліміт вичерпано. */
export function allow(kind: keyof typeof LIMITS, key: string, now = Date.now()) {
  if (windows.size > 10_000) windows.clear();
  const id = `${kind}:${key}`;
  let window = windows.get(id);
  if (!window || now - window.start >= WINDOW_MS) windows.set(id, (window = { start: now, count: 0 }));
  return ++window.count <= LIMITS[kind];
}
