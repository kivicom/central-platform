import { notFound } from "next/navigation";
import { requireOwner } from "@/modules/auth/guards";
import { findProduct } from "@/modules/catalog/query";
import { Nav } from "../../../nav";
import { ManifestForm } from "../../manifest-form";

export default async function PublishPage({ params }: PageProps<"/products/[slug]/publish">) {
  await requireOwner();
  const { slug } = await params;
  const product = await findProduct(slug);
  if (!product || product.status !== "ACTIVE") notFound();

  return (
    <>
      <Nav />
      <main>
        <h1>Нова версія: {product.name}</h1>
        <p>Поточна версія {product.manifestVersion}.</p>
        <ManifestForm targetSlug={slug} />
      </main>
    </>
  );
}
