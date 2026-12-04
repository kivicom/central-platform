import { createHash } from "node:crypto";
import { z } from "zod";
import { EVENT_TYPES } from "../../../packages/sdk/src/index";
import { Prisma } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { canonicalJson } from "../catalog/manifest";
import { ApiError } from "./instance-route";

const amount = z.number().min(0).max(1e12);
// Строгі схеми: довільний текст, а з ним і персональні дані, сюди не потрапляє.
const heartbeatSchema = z.strictObject({
  version: z.string().regex(/^[A-Za-z0-9.+_-]{1,64}$/),
  status: z.enum(["ok", "degraded", "error"]),
  timestamp: z.iso.datetime(),
  metrics: z
    .strictObject({ cpuPercent: amount, memoryMb: amount, diskMb: amount, uptimeSeconds: amount })
    .partial()
    .optional(),
});

const eventSchema = z.strictObject({
  eventId: z.uuid(),
  type: z.enum(EVENT_TYPES),
  timestamp: z.iso.datetime(),
  metadata: z
    .strictObject({ revision: z.int().min(0), reason: z.string().regex(/^[a-z_]{1,64}$/) })
    .partial()
    .optional(),
});

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError("invalid_request");
  return result.data;
}

export async function recordHeartbeat(instanceId: string, input: unknown, now = new Date()) {
  const { version, status, timestamp, metrics } = parse(heartbeatSchema, input);
  const data = { version, status, sentAt: new Date(timestamp), receivedAt: now, metrics: metrics ?? Prisma.DbNull };
  await db.instanceHeartbeat.upsert({ where: { instanceId }, create: { instanceId, ...data }, update: data });
}

export async function recordEvent(instanceId: string, input: unknown) {
  const event = parse(eventSchema, input);
  const eventId = event.eventId.toLowerCase();
  const payloadHash = createHash("sha256").update(canonicalJson({ ...event, eventId })).digest("hex");
  const { count } = await db.instanceEvent.createMany({
    data: {
      instanceId,
      eventId,
      type: event.type,
      occurredAt: new Date(event.timestamp),
      metadata: event.metadata ?? Prisma.DbNull,
      payloadHash,
    },
    skipDuplicates: true,
  });
  if (count) return;
  const existing = await db.instanceEvent.findUniqueOrThrow({ where: { instanceId_eventId: { instanceId, eventId } } });
  if (existing.payloadHash !== payloadHash) throw new ApiError("conflict");
}
