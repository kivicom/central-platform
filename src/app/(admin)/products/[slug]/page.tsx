import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwner } from "@/modules/auth/guards";
import type { Manifest } from "@/modules/catalog/manifest";
import { findProduct, findVersion } from "@/modules/catalog/query";
import { setProductStatus } from "../actions";
import { Status } from "../../status";

export default async function ProductPage({ params }: PageProps<"/products/[slug]">) {
  await requireOwner();
  const { slug } = await params;
  const product = await findProduct(slug);
  if (!product) notFound();
  const manifest = (await findVersion(slug, product.manifestVersion))!.manifest as Manifest;
  const archived = product.status === "ARCHIVED";

  return (
    <>
      <main>
        <h1>{product.name}</h1>
        <p><code>{product.slug}</code>, версія {product.manifestVersion} <Status value={product.status} /></p>
        {!archived && <p><Link className="button primary" href={`/products/${slug}/publish`}>Опублікувати нову версію</Link></p>}

        <h2>Features</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Key</th><th>Тип</th><th>Default</th><th>Залежить від</th></tr>
            </thead>
            <tbody>
              {manifest.features.map((f) => (
                <tr key={f.key}>
                  <td>{f.key}</td>
                  <td>{f.type}</td>
                  <td>{f.default === null ? "без обмеження" : String(f.default)}</td>
                  <td>{f.dependencies.join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>Версії</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Версія</th><th>Опублікована (UTC)</th><th>Причина</th><th>SHA-256</th></tr>
            </thead>
            <tbody>
              {product.versions.map((v) => (
                <tr key={v.version}>
                  <td><Link href={`/products/${slug}/versions/${v.version}`}>{v.version}</Link></td>
                  <td>{v.publishedAt.toISOString().replace("T", " ").slice(0, 19)}</td>
                  <td>{v.reason}</td>
                  <td><code>{v.sha256.slice(0, 12)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>{archived ? "Відновити з архіву" : "Архівувати"}</h2>
        <form action={setProductStatus} key={product.status}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="status" value={archived ? "ACTIVE" : "ARCHIVED"} />
          <label>
            Причина
            <input name="reason" required minLength={3} maxLength={500} />
          </label>
          <label className="inline">
            <input type="checkbox" name="confirm" required /> Підтверджую
          </label>
          <button>{archived ? "Відновити" : "Архівувати"}</button>
        </form>
      </main>
    </>
  );
}
