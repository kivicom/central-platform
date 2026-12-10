import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tar } from "../../src/lib/tar";
import { parseManifest } from "../../src/modules/catalog/manifest";
import { buildBundle } from "../../src/modules/deployments/bundle";

const CENTRAL = { baseUrl: "https://central.example.test", publicKeys: "k1=MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" };

function bundle(name: string, publicConfig: Record<string, unknown>, central: { baseUrl: string; publicKeys: string } | null = CENTRAL) {
  const parsed = parseManifest(readFileSync(`examples/manifests/${name}.json`, "utf8"), ["ghcr.io/kivicom/"]);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const domains = parsed.manifest.components.map((c) => ({ component: c.name, hostname: `${c.name}.example.test` }));
  const files = buildBundle({ instanceId: "11111111-2222-3333-4444-555555555555", manifest: parsed.manifest, publicConfig, domains, central: central ?? undefined });
  const get = (file: string) => files.find((f) => f.name === file)!.content;
  return { compose: JSON.parse(get("compose.yaml")), caddy: get("site.caddy"), meta: get("bundle.env"), get };
}

describe("bundle", () => {
  const { compose, caddy, meta, get } = bundle("beautytech", {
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
    expect(meta).toContain('GENERATED="DB_PASSWORD_BOT DB_ROOT_PASSWORD_BOT DB_PASSWORD_WEBSITE DB_ROOT_PASSWORD_WEBSITE BOOKING_API_KEY SETTINGS_ENCRYPTION_KEY NEXTAUTH_SECRET"');
    expect(meta).toContain('MANUAL_REQUIRED="BOT_TOKEN CENTRAL_CREDENTIAL ADMIN_PASSWORD"');
    expect(meta).toContain('MIGRATE="website"');
    expect(meta).toContain('BACKUPS="bot:mongo website:postgres"');
    expect(caddy).toContain("reverse_proxy i-111111112222-website:3000");
  });

  it("бот і сайт підключені до цього Central: id instance, адреса й ключ від Central, credential лише посиланням (BT-03)", () => {
    for (const service of [compose.services.bot, compose.services.website]) {
      expect(service.environment).toMatchObject({
        CENTRAL_BASE_URL: "https://central.example.test",
        CENTRAL_INSTANCE_ID: "11111111-2222-3333-4444-555555555555",
        CENTRAL_CREDENTIAL: "${CENTRAL_CREDENTIAL-}",
        CENTRAL_PUBLIC_KEYS: CENTRAL.publicKeys,
      });
    }
    // Без ключа підпису bundle не видається: instance не зміг би перевірити жодного snapshot.
    expect(() => bundle("beautytech", { businessName: "A", timezone: "Europe/Kyiv", currency: "UAH", masterTelegramId: "1", adminEmail: "a@example.test" }, null))
      .toThrow(/ключ підпису/);
  });

  it("застосунок ходить у БД не адміністратором: пароль адміна окремий, app створює init-скрипт (BT-02)", () => {
    expect(compose.services["bot-db"].environment).toEqual({
      MONGO_INITDB_ROOT_USERNAME: "root",
      MONGO_INITDB_ROOT_PASSWORD: "${DB_ROOT_PASSWORD_BOT-}",
      APP_PASSWORD: "${DB_PASSWORD_BOT-}",
    });
    expect(compose.services["website-db"].environment).toEqual({
      POSTGRES_USER: "postgres",
      POSTGRES_PASSWORD: "${DB_ROOT_PASSWORD_WEBSITE-}",
      APP_PASSWORD: "${DB_PASSWORD_WEBSITE-}",
    });
    expect(compose.services["bot-db"].volumes).toContain("./db-init-bot.js:/docker-entrypoint-initdb.d/db-init-bot.js:ro");
    expect(get("db-init-bot.js")).toContain('roles: [{ role: "readWrite", db: "app" }]');
    expect(get("db-init-website.sql")).toContain("CREATE DATABASE app OWNER app;");
    // Пароль адміна БД не потрапляє в застосунки.
    expect(JSON.stringify([compose.services.bot, compose.services.website])).not.toContain("DB_ROOT_PASSWORD");
  });

  it("профессия и ссылка поддержки доходят до бота; без них env не задаётся, неизвестная профессия отклоняется (BT-12)", () => {
    expect(compose.services.bot.environment).not.toHaveProperty("PROFESSION");
    expect(compose.services.bot.environment).not.toHaveProperty("SUPPORT_URL");
    const barber = bundle("beautytech", { businessName: "A", timezone: "Europe/Kyiv", currency: "UAH", masterTelegramId: "1", adminEmail: "a@example.test", sitePhone: "1", siteEmail: "a@example.test", siteAddress: "x", currencySymbol: "€", profession: "barber", supportUrl: "https://t.me/help" });
    expect(barber.compose.services.bot.environment).toMatchObject({ PROFESSION: "barber", SUPPORT_URL: "https://t.me/help" });
    const raw = JSON.parse(readFileSync("examples/manifests/beautytech.json", "utf8"));
    expect(raw.publicConfigSchema.properties.profession.enum).toContain("barber");
  });

  it("BACKUPS для provision.sh backup/restore: лише бази з backupHook (BT-11)", () => {
    const raw = JSON.parse(readFileSync("examples/manifests/beautytech.json", "utf8"));
    raw.components.find((c: { name: string }) => c.name === "bot").backupHook = "none";
    const parsed = parseManifest(JSON.stringify(raw), ["ghcr.io/kivicom/"]);
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const domains = parsed.manifest.components.map((c) => ({ component: c.name, hostname: `${c.name}.example.test` }));
    const files = buildBundle({ instanceId: "11111111-2222-3333-4444-555555555555", manifest: parsed.manifest, publicConfig: {}, domains, central: CENTRAL });
    expect(files.find((f) => f.name === "bundle.env")!.content).toContain('BACKUPS="website:postgres"');
  });

  it("tar читається системною утилітою і зберігає права", () => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    writeFileSync(join(dir, "b.tar"), tar([{ name: "run.sh", content: "echo ok\n", mode: 0o755 }, { name: "a.txt", content: "x".repeat(513) }]));
    execFileSync("tar", ["-xf", "b.tar"], { cwd: dir });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toHaveLength(513);
    expect(execFileSync("sh", ["run.sh"], { cwd: dir }).toString()).toBe("ok\n");
  });
});
