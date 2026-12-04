import { z } from "zod";
import { Prisma } from "../generated/prisma/client";
import { UserError } from "./errors";

export type FormState = { errors?: string[]; saved?: boolean; secret?: string };

/** Очікувані помилки стають текстом у формі, решта (redirect, forbidden, збої) летить далі. */
export async function formResult(run: () => Promise<FormState | void>): Promise<FormState> {
  try {
    return { saved: true, ...(await run()) };
  } catch (error) {
    if (error instanceof UserError) return { errors: [error.message] };
    if (error instanceof z.ZodError) {
      return { errors: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    }
    // Унікальний індекс: паралельна або повторна дія.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { errors: ["такий запис уже існує"] };
    }
    throw error;
  }
}
