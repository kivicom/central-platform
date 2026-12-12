import { describe, expect, it } from "vitest";
import type { Manifest } from "../../src/modules/catalog/manifest";
import { launchState, missingConfigKeys } from "../../src/modules/instances/launch";

const schema = { type: "object", required: ["name"], properties: { name: { type: "string" } } };
const manifest = {
  manifestFormat: 2,
  publicConfigSchema: schema,
  components: [{ name: "site", domain: true }, { name: "bot", domain: false }],
} as unknown as Manifest;
const empty = { manifest, publicConfig: null, domains: [], serverId: null, deployment: null };

describe("чекліст запуску", () => {
  it("веде по кроках у порядку запуску", () => {
    expect(launchState(empty)).toMatchObject({ next: "config", missingDomains: ["site"] });
    const configured = { ...empty, publicConfig: { name: "a" } };
    expect(launchState(configured).next).toBe("domains");
    const domained = { ...configured, domains: [{ component: "site" }] };
    expect(launchState(domained).next).toBe("server");
    const placed = { ...domained, serverId: "s" };
    expect(launchState({ ...placed, deployment: { status: "FAILED" } }).next).toBe("deployment");
    expect(launchState({ ...placed, deployment: { status: "SUCCEEDED" } }).next).toBeNull();
  });

  it("називає нові обов'язкові поля конфігурації", () => {
    expect(missingConfigKeys(schema, null)).toEqual(["name"]);
    expect(missingConfigKeys(schema, { name: "a" })).toEqual([]);
  });
});
