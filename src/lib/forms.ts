import { z } from "zod";

export const reason = z.string().trim().min(3, "від 3 символів").max(500);
export const confirm = z.literal("on", "потрібне підтвердження");
export const recordStatus = z.enum(["ACTIVE", "ARCHIVED"]);
export const pageParam = z.coerce.number().int().min(1).max(100_000).catch(1);
export const searchText = z.string().trim().max(100).optional().catch(undefined);
export const statusFilter = recordStatus.optional().catch(undefined);
export const PAGE_SIZE = 20;
export const pageCount = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE));
