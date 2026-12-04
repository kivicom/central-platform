"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import { parseManifest } from "@/modules/catalog/manifest";
import { CatalogError, planPublication, publishVersion } from "@/modules/catalog/service";
import type { ManifestState } from "./state";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const reason = z.string().trim().min(3).max(500);

/** Лише перевірка: нічого не записує. */
export async function previewManifest(form: FormData): Promise<ManifestState> {
  await requireOwner();
  const result = parseManifest(text(form, "source"), env.ALLOWED_IMAGE_PREFIXES);
  if (!result.ok) return { errors: result.errors };
  const { manifest, sha256 } = result;
  try {
    const { product, changes } = await planPublication(db, manifest, text(form, "targetSlug"));
    return {
      preview: {
        slug: manifest.slug,
        name: manifest.name,
        version: manifest.version,
        sha256,
        expectedVersion: product?.manifestVersion ?? "",
        features: manifest.features.length,
        components: manifest.components.map((c) => c.name),
        changes,
      },
    };
  } catch (error) {
    if (error instanceof CatalogError) return { errors: error.errors };
    throw error;
  }
}

const publication = z.object({
  source: z.string(),
  targetSlug: z.string(),
  expectedVersion: z.string(),
  sha256: z.string(),
  reason,
});

export async function publishManifest(form: FormData): Promise<ManifestState> {
  await requireOwner();
  const input = publication.safeParse(Object.fromEntries(
    Object.keys(publication.shape).map((key) => [key, text(form, key)]),
  ));
  if (!input.success) return { errors: ["вкажіть причину: від 3 до 500 символів"] };
  if (form.get("confirm") !== "on") return { errors: ["потрібне підтвердження"] };
  // Preview не є доказом: усе перевіряється повторно.
  const result = parseManifest(input.data.source, env.ALLOWED_IMAGE_PREFIXES);
  if (!result.ok) return { errors: result.errors };
  if (result.sha256 !== input.data.sha256) return { errors: ["manifest змінився, перевірте його ще раз"] };

  try {
    await ownerMutation(publication, input.data, async ({ data, tx, userId }) => {
      const { productId, isNew } = await publishVersion(tx, {
        ...data,
        manifest: result.manifest,
        sha256: result.sha256,
        userId,
      });
      return {
        action: isNew ? "product.register" : "product.version_publish",
        targetType: "product",
        targetId: productId,
        metadata: { version: result.manifest.version, reason: data.reason },
      };
    });
  } catch (error) {
    if (error instanceof CatalogError) return { errors: error.errors };
    // Паралельна реєстрація того самого slug.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { errors: ["такий продукт або версія вже існує"] };
    }
    throw error;
  }
  revalidatePath("/products");
  redirect(`/products/${result.manifest.slug}`);
}

const statusChange = z.object({
  slug: z.string(),
  status: z.enum(["ACTIVE", "ARCHIVED"]),
  reason,
  confirm: z.literal("on"),
});

export async function setProductStatus(form: FormData) {
  await ownerMutation(statusChange, Object.fromEntries(form), async ({ data, tx }) => {
    const product = await tx.product.findUniqueOrThrow({ where: { slug: data.slug } });
    const { count } = await tx.product.updateMany({
      where: { id: product.id, status: { not: data.status } },
      data: { status: data.status },
    });
    if (!count) throw new Error("статус уже встановлений");
    return {
      action: data.status === "ARCHIVED" ? "product.archive" : "product.restore",
      targetType: "product",
      targetId: product.id,
      metadata: { reason: data.reason },
    };
  });
  revalidatePath("/products", "layout");
}
