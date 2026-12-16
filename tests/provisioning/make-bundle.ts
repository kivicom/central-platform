// tsx tests/provisioning/make-bundle.ts <instanceId> <hostname> <image@digest> <каталог>
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { buildBundle } from "../../src/modules/deployments/bundle";

const [instanceId, hostname, image, directory] = process.argv.slice(2) as [string, string, string, string];
const manifest = JSON.parse(readFileSync("examples/manifests/demo-product.json", "utf8"));
// Демо-образ без Prisma, тому міграцій немає.
Object.assign(manifest.components[0], { image, migrationHook: "none" });
const parsed = parseManifest(JSON.stringify(manifest), [process.env.ALLOWED ?? "localhost:5055/"]);
if (!parsed.ok) throw new Error(parsed.errors.join("; "));

mkdirSync(directory, { recursive: true });
const files = buildBundle({
  instanceId,
  manifest: parsed.manifest,
  publicConfig: { title: `demo ${hostname} $HOME` },
  domains: [{ hostname, component: "app" }],
});
for (const file of files) writeFileSync(`${directory}/${file.name}`, file.content);
copyFileSync("deploy/provision.sh", `${directory}/provision.sh`);
chmodSync(`${directory}/provision.sh`, 0o755);
