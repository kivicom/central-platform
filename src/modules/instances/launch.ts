import type { Manifest } from "../catalog/manifest";
import { checkConfig } from "./config";

type Input = {
  manifest: Manifest;
  publicConfig: unknown;
  domains: { component: string | null }[];
  serverId: string | null;
  deployment: { status: string } | null;
};

/** Що вже зроблено для запуску. Ті самі умови перевіряє startDeployment. */
export function launchState({ manifest, publicConfig, domains, serverId, deployment }: Input) {
  let config = true;
  try {
    checkConfig(manifest.publicConfigSchema, publicConfig ?? {});
  } catch {
    config = false;
  }
  const deployable = manifest.manifestFormat === 2;
  const missingDomains =
    manifest.manifestFormat === 2
      ? manifest.components.filter((c) => c.domain && !domains.some((d) => d.component === c.name)).map((c) => c.name)
      : [];
  const done = {
    config,
    domains: missingDomains.length === 0,
    server: serverId !== null,
    deployment: deployment?.status === "SUCCEEDED",
  };
  const order = ["config", "domains", "server", "deployment"] as const;
  return { deployable, done, missingDomains, next: order.find((key) => !done[key]) ?? null };
}

/** Обов'язкові за схемою поля, яких ще немає в конфігурації. */
export function missingConfigKeys(schema: Record<string, unknown>, config: unknown): string[] {
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const present = typeof config === "object" && config !== null ? config : {};
  return required.filter((key) => !(key in present));
}
