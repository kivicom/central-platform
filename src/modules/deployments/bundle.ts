import { UserError } from "../../lib/errors";
import type { TarFile } from "../../lib/tar";
import type { Manifest, RunnableManifest } from "../catalog/manifest";
import { DATABASES } from "./databases";

export type BundleInput = {
  instanceId: string;
  manifest: Manifest;
  publicConfig: Record<string, unknown>;
  domains: { hostname: string; component: string | null }[];
  /** Для env "from": "central". publicKeys — `kid=<base64 SPKI DER>` через кому. Без ключа підпису — undefined. */
  central?: { baseUrl: string; publicKeys: string };
};

type Component = RunnableManifest["components"][number];

export const projectName = (instanceId: string) => `i-${instanceId.replaceAll("-", "").slice(0, 12)}`;

// Compose підставляє $VAR навіть у literal-значення.
const literal = (value: string) => value.replaceAll("$", () => "$$");
const envName = (component: string) => component.toUpperCase().replaceAll("-", "_");
// Пароль користувача застосунку (app) і окремий пароль адміністратора БД, який застосунок не отримує.
const passwordVar = (component: string) => `DB_PASSWORD_${envName(component)}`;
const rootPasswordVar = (component: string) => `DB_ROOT_PASSWORD_${envName(component)}`;
const initFile = (c: Component) => `db-init-${c.name}.${c.database === "mongo" ? "js" : "sql"}`;

// Виконуються лише при першому старті на порожньому volume. Користувач app не адміністратор:
// Mongo — readWrite лише на базу app (у admin, щоб не міняти authSource), Postgres — власник бази app без superuser.
const MONGO_INIT = `db.getSiblingDB("admin").createUser({
  user: "app",
  pwd: process.env.APP_PASSWORD,
  roles: [{ role: "readWrite", db: "app" }],
});
`;
// .sql, а не .sh: entrypoint завжди віддає його psql і не залежить від прав файлу на сервері.
const POSTGRES_INIT = `\\getenv pw APP_PASSWORD
CREATE ROLE app LOGIN PASSWORD :'pw';
CREATE DATABASE app OWNER app;
`;
const dbService = (component: string) => `${component}-db`;
const logging = { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } };

function databaseUrl(c: Component) {
  const auth = `app:\${${passwordVar(c.name)}-}@${dbService(c.name)}`;
  return c.database === "mongo" ? `mongodb://${auth}:27017/app?authSource=admin` : `postgresql://${auth}:5432/app`;
}

function databaseService(c: Component) {
  const kind = c.database as keyof typeof DATABASES;
  const { image, cpuMillis, memoryMb } = DATABASES[kind];
  const password = `\${${passwordVar(c.name)}-}`;
  const rootPassword = `\${${rootPasswordVar(c.name)}-}`;
  const init = `./${initFile(c)}:/docker-entrypoint-initdb.d/${initFile(c)}:ro`;
  const specific =
    kind === "postgres"
      ? {
          environment: { POSTGRES_USER: "postgres", POSTGRES_PASSWORD: rootPassword, APP_PASSWORD: password },
          volumes: [`${c.name}-data:/var/lib/postgresql/data`, init],
          test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "app", "-d", "app"],
        }
      : {
          command: ["--wiredTigerCacheSizeGB", "0.25"],
          environment: { MONGO_INITDB_ROOT_USERNAME: "root", MONGO_INITDB_ROOT_PASSWORD: rootPassword, APP_PASSWORD: password },
          volumes: [`${c.name}-data:/data/db`, init],
          test: ["CMD", "mongosh", "--quiet", "--eval", "db.adminCommand('ping').ok"],
        };
  const { test, ...settings } = specific;
  return {
    image,
    restart: "unless-stopped",
    ...settings,
    healthcheck: { test, interval: "5s", timeout: "5s", retries: 20 },
    // Лише власна internal-мережа: БД не бачить ні інтернет, ні інші компоненти.
    networks: [`db-${c.name}`],
    cpus: cpuMillis / 1000,
    mem_limit: `${memoryMb}m`,
    pids_limit: 256,
    logging,
  };
}

export function buildBundle({ instanceId, manifest, publicConfig, domains, central }: BundleInput): TarFile[] {
  if (manifest.manifestFormat !== 2) throw new UserError("версію manifest формату 1 розгорнути не можна");
  const project = projectName(instanceId);
  const secrets = new Map(manifest.secretRefs.map((s) => [s.name, s]));
  const hostname = (component: string) => {
    const domain = domains.find((d) => d.component === component);
    if (!domain) throw new UserError(`додайте домен для: ${component}`);
    return domain.hostname;
  };
  const names = new Set(manifest.components.map((c) => c.name));
  const clash = manifest.components.find((c) => c.database !== "none" && names.has(dbService(c.name)));
  if (clash) throw new UserError(`ім'я ${dbService(clash.name)} зайняте компонентом`);

  const environment = (c: Component) =>
    Object.fromEntries(
      c.env.flatMap((e): [string, string][] => {
        switch (e.from) {
          case "secret":
            return [[e.name, `\${${e.ref}-}`]];
          case "database":
            return [[e.name, databaseUrl(c)]];
          case "config": {
            const value = publicConfig[e.key];
            if (value === undefined) return [];
            return [[e.name, literal(typeof value === "string" ? value : JSON.stringify(value))]];
          }
          case "internalUrl":
            return [[e.name, `http://${e.component}:${manifest.components.find((t) => t.name === e.component)!.port}`]];
          case "publicUrl":
            return [[e.name, `https://${hostname(e.component)}`]];
          case "publicHost":
            return [[e.name, hostname(e.component)]];
          case "central": {
            if (e.value === "instanceId") return [[e.name, instanceId]];
            // Без ключа підпису instance не зможе перевірити entitlements: краще не видати bundle, ніж видати непрацездатний.
            if (!central) throw new UserError("налаштуйте ключ підпису entitlements (ENTITLEMENT_SIGNING_*): manifest підключає instance до Central");
            return [[e.name, literal(e.value === "baseUrl" ? central.baseUrl : central.publicKeys)]];
          }
        }
      }),
    );

  const services: Record<string, unknown> = {};
  const networks: Record<string, unknown> = { edge: { name: `${project}_edge` }, app: {} };
  const volumes: Record<string, unknown> = {};
  for (const c of manifest.components) {
    const check = `fetch('http://127.0.0.1:${c.port}${c.healthPath}').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`;
    services[c.name] = {
      image: c.image,
      restart: "unless-stopped",
      environment: environment(c),
      networks: {
        app: {},
        // Caddy спільний для всіх instances, тому alias унікальний.
        ...(c.domain && { edge: { aliases: [`${project}-${c.name}`] } }),
        ...(c.database !== "none" && { [`db-${c.name}`]: {} }),
      },
      healthcheck: { test: ["CMD", "node", "-e", check], interval: "10s", timeout: "5s", retries: 6, start_period: "20s" },
      cpus: c.resources.cpuMillis / 1000,
      mem_limit: `${c.resources.memoryMb}m`,
      pids_limit: 256,
      security_opt: ["no-new-privileges:true"],
      logging,
    };
    if (c.database !== "none") {
      services[dbService(c.name)] = databaseService(c);
      networks[`db-${c.name}`] = { internal: true };
      volumes[`${c.name}-data`] = {};
    }
  }

  // JSON — коректний YAML, тож значення не можуть зламати структуру файла.
  const compose = JSON.stringify({ name: project, services, networks, volumes }, null, 2);

  const published = manifest.components.filter((c) => c.domain);
  const caddy = published
    .map((c) => `${hostname(c.name)} {\n\treverse_proxy ${project}-${c.name}:${c.port} {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n`)
    .join("\n");

  const withDb = manifest.components.filter((c) => c.database !== "none");
  const used = manifest.components.flatMap((c) => c.env.flatMap((e) => (e.from === "secret" ? [secrets.get(e.ref)!] : [])));
  const list = (items: string[]) => `"${[...new Set(items)].join(" ")}"`;
  // Усі значення нижче перевірені при публікації manifest і додаванні домену: літери, цифри, . _ - /
  const meta = [
    `PROJECT=${project}`,
    `GENERATED=${list([...withDb.flatMap((c) => [passwordVar(c.name), rootPasswordVar(c.name)]), ...used.filter((s) => s.source === "generated").map((s) => s.name)])}`,
    `MANUAL_REQUIRED=${list(used.filter((s) => s.source === "manual" && s.required).map((s) => s.name))}`,
    `MANUAL_OPTIONAL=${list(used.filter((s) => s.source === "manual" && !s.required).map((s) => s.name))}`,
    `COMPONENTS=${list(manifest.components.map((c) => c.name))}`,
    `DB_SERVICES=${list(withDb.map((c) => dbService(c.name)))}`,
    `MIGRATE=${list(manifest.components.filter((c) => c.migrationHook === "prisma-migrate-deploy").map((c) => c.name))}`,
    // Бази для provision.sh backup/restore (BT-11): компонент:вид. backupHook "none" — компонент не резервується.
    `BACKUPS=${list(withDb.filter((c) => c.backupHook !== "none").map((c) => `${c.name}:${c.database}`))}`,
    `SMOKE_URLS=${list(published.map((c) => `https://${hostname(c.name)}${c.healthPath}`))}`,
    `DISK_MB=${manifest.components.reduce((sum, c) => sum + c.resources.diskMb + (c.database === "none" ? 0 : DATABASES[c.database].diskMb), 0)}`,
    "",
  ].join("\n");

  return [
    { name: "compose.yaml", content: `${compose}\n` },
    { name: "site.caddy", content: caddy },
    { name: "bundle.env", content: meta },
    ...withDb.map((c) => ({ name: initFile(c), content: c.database === "mongo" ? MONGO_INIT : POSTGRES_INIT })),
  ];
}
