// tsx tests/isolation/make-bundle.ts <instanceId> <літера> <bot image@digest> <site image@digest> <каталог>
// Bundle BeautyTech із реальними образами з локального registry (BT-02).
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { buildBundle } from "../../src/modules/deployments/bundle";

const [instanceId, letter, botImage, siteImage, directory] = process.argv.slice(2) as [string, string, string, string, string];
const manifest = JSON.parse(readFileSync("examples/manifests/beautytech.json", "utf8"));
for (const c of manifest.components) c.image = c.name === "bot" ? botImage : siteImage;
// BT-02 перевіряє ізоляцію без Central: підключення до Central (BT-03) прибираємо.
for (const c of manifest.components) c.env = c.env.filter((e: { from: string; ref?: string }) => e.from !== "central" && e.ref !== "CENTRAL_CREDENTIAL");
manifest.secretRefs = manifest.secretRefs.filter((s: { name: string }) => s.name !== "CENTRAL_CREDENTIAL");
const parsed = parseManifest(JSON.stringify(manifest), ["localhost:5055/"]);
if (!parsed.ok) throw new Error(parsed.errors.join("; "));

mkdirSync(directory, { recursive: true });
const files = buildBundle({
  instanceId,
  manifest: parsed.manifest,
  publicConfig: {
    businessName: `Studio ${letter.toUpperCase()}`,
    timezone: "Europe/Kyiv",
    currency: "UAH",
    // Той самий Telegram ID в обох: ізоляція не повинна залежати від того, що майстри різні.
    masterTelegramId: "777000",
    adminEmail: "owner@bt02.test",
    sitePhone: "+380000000000",
    siteEmail: `${letter}@bt02.test`,
    siteAddress: `Street ${letter}`,
    currencySymbol: "₴",
  },
  domains: [
    { hostname: `bot.${letter}.bt02.test`, component: "bot" },
    { hostname: `site.${letter}.bt02.test`, component: "website" },
  ],
});
for (const file of files) writeFileSync(`${directory}/${file.name}`, file.content);
copyFileSync("deploy/provision.sh", `${directory}/provision.sh`);
chmodSync(`${directory}/provision.sh`, 0o755);
