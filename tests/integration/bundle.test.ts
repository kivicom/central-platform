import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tar } from "../../src/lib/tar";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { buildBundle } from "../../src/modules/deployments/bundle";

function bundle(name: string, publicConfig: Record<string, unknown>) {
  const parsed = parseManifest(readFileSync(`examples/manifests/${name}.json`, "utf8"), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const domains = parsed.manifest.components.map((c) => ({ component: c.name, hostname: `${c.name}.example.test` }));
  const files = buildBundle({ instanceId: "11111111-2222-3333-4444-555555555555", manifest: parsed.manifest, publicConfig, domains });
  const get = (file: string) => files.find((f) => f.name === file)!.content;
  return { compose: JSON.parse(get("compose.yaml")), caddy: get("site.caddy"), meta: get("bundle.env") };
}

describe("bundle", () => {
  const { compose, caddy, meta } = bundle("beautytech", {
    businessName: "A",
    timezone: "Europe/Kyiv",
    currency: "UAH",
    masterTelegramId: "1",
    adminEmail: "a$HOME@example.test",
  });

  it("назовні нічого не публікується, БД лише в internal-мережі, ліміти є всюди", () => {
    for (const service of Object.values<Record<string, unknown>>(compose.services)) {
      expect(service).not.toHaveProperty("ports");
      expect(service).toHaveProperty("mem_limit");
      expect(service).toHaveProperty("cpus");
    }
    expect(compose.services["bot-db"].networks).toEqual(["db-bot"]);
    expect(compose.services["website-db"].networks).toEqual(["db-website"]);
    expect(compose.networks["db-bot"]).toEqual({ internal: true });
    expect(Object.keys(compose.services.website.networks)).not.toContain("db-bot");
  });

  it("секрети лише посиланнями, спільний ключ під двома назвами, $ у конфігурації екранований", () => {
    expect(compose.services.bot.environment).toMatchObject({
      BOT_TOKEN: "${BOT_TOKEN-}",
      SITE_API_KEY: "${BOOKING_API_KEY-}",
      SITE_URL: "http://website:3000",
      DOMAIN: "bot.example.test",
      MONGO_URI: "mongodb://app:${DB_PASSWORD_BOT-}@bot-db:27017/app?authSource=admin",
    });
    expect(compose.services.website.environment.ADMIN_EMAIL).toBe("a$$HOME@example.test");
    // Необов'язкова відсутня конфігурація не потрапляє в env.
    expect(compose.services.bot.environment).not.toHaveProperty("ADMIN_TELEGRAM_IDS");
    expect(meta).toContain('GENERATED="DB_PASSWORD_BOT DB_PASSWORD_WEBSITE BOOKING_API_KEY NEXTAUTH_SECRET"');
    expect(meta).toContain('MANUAL_REQUIRED="BOT_TOKEN ADMIN_PASSWORD"');
    expect(meta).toContain('MIGRATE="website"');
    expect(caddy).toContain("reverse_proxy i-111111112222-website:3000");
  });

  it("tar читається системною утилітою і зберігає права", () => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    writeFileSync(join(dir, "b.tar"), tar([{ name: "run.sh", content: "echo ok\n", mode: 0o755 }, { name: "a.txt", content: "x".repeat(513) }]));
    execFileSync("tar", ["-xf", "b.tar"], { cwd: dir });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toHaveLength(513);
    expect(execFileSync("sh", ["run.sh"], { cwd: dir }).toString()).toBe("ok\n");
  });
});
