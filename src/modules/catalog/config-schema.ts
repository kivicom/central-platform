import { Ajv2020 } from "ajv/dist/2020.js";
import { findCycle } from "./graph";

export const MAX_SCHEMA_BYTES = 32 * 1024;
const DIALECT = "https://json-schema.org/draft/2020-12/schema";

// Allowlist: $id, $dynamicRef, pattern, patternProperties тощо відсутні свідомо
// (завантаження ззовні та ReDoS).
const PLAIN = new Set([
  "title", "description", "default", "examples", "type", "enum", "const", "required",
  "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "minimum", "maximum",
  "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minProperties", "maxProperties",
]);
const SINGLE = new Set(["additionalProperties", "items", "not"]);
const LIST = new Set(["prefixItems", "allOf", "anyOf", "oneOf"]);
const REF = /^#\/\$defs\/([A-Za-z0-9_-]{1,64})$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkConfigSchema(schema: unknown): string[] {
  if (!isObject(schema)) return ["має бути об'єктом"];
  if (Buffer.byteLength(JSON.stringify(schema)) > MAX_SCHEMA_BYTES) return ["більше 32 KiB"];
  if (schema.type !== "object" || schema.additionalProperties !== false) {
    return ['корінь має містити "type": "object" та "additionalProperties": false'];
  }

  const errors: string[] = [];
  const refs = new Map<string, string[]>();

  const walk = (node: unknown, path: string, found: string[], root = false) => {
    if (typeof node === "boolean") return;
    if (!isObject(node)) return void errors.push(`${path}: очікується схема`);
    for (const [key, value] of Object.entries(node)) {
      const at = `${path}/${key}`;
      if (PLAIN.has(key)) continue;
      if (SINGLE.has(key)) walk(value, at, found);
      else if (LIST.has(key) && Array.isArray(value)) value.forEach((v, i) => walk(v, `${at}/${i}`, found));
      else if (key === "properties" && isObject(value)) {
        for (const [name, v] of Object.entries(value)) walk(v, `${at}/${name}`, found);
      } else if (key === "$defs" && root && isObject(value)) {
        for (const [name, v] of Object.entries(value)) {
          const own: string[] = [];
          refs.set(name, own);
          walk(v, `${at}/${name}`, own);
        }
      } else if (key === "$ref") {
        const target = typeof value === "string" ? REF.exec(value)?.[1] : undefined;
        if (target) found.push(target);
        else errors.push(`${at}: дозволені лише локальні посилання #/$defs/<name>`);
      } else if (!(key === "$schema" && root && value === DIALECT)) {
        errors.push(`${at}: ключове слово не дозволене`);
      }
    }
  };

  walk(schema, "#", [], true);
  const cycle = findCycle(refs);
  if (cycle) errors.push(`циклічний $ref: ${cycle.join(" → ")}`);
  if (errors.length) return errors;

  // Решту (типи значень, відсутні $defs, суперечливі типи) перевіряє Ajv.
  try {
    new Ajv2020({ strict: true }).compile(schema);
  } catch (error) {
    return [error instanceof Error ? error.message : "некоректна схема"];
  }
  return [];
}
