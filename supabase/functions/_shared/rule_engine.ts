/**
 * Shared Deno entrypoint for deterministic declarative rule interpretation.
 * The implementation mirror is deployed beside mcp-proxy and stays in sync
 * with src/shared/ruleEngine.ts.
 */
export * from "../mcp-proxy/ruleEngine.ts";

export type MappingSpec = {
  fields?: Array<{
    from: string;
    to: string;
    type?: "string" | "number" | "boolean";
    divideBy?: number;
    transform?: "lowercase" | "uppercase" | "trim";
    fallback?: unknown;
  }>;
  rename?: Record<string, string>;
  casts?: Record<string, "string" | "number" | "boolean" | "lower_str">;
  divide_by?: Record<string, number>;
  defaults?: Record<string, unknown>;
};

function resolvePath(source: unknown, path: string): unknown {
  let current = source;
  for (const segment of path.split(".").filter(Boolean)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split(".").filter(Boolean);
  let current = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    const next = current[segment];
    if (next === null || typeof next !== "object" || Array.isArray(next)) current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  if (segments.length) current[segments[segments.length - 1]] = value;
}

function coerce(value: unknown, type?: "string" | "number" | "boolean" | "lower_str"): unknown {
  if (type === "number") {
    const parsed = typeof value === "number" ? value : Number(String(value).replace(/[,_]/g, ""));
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return ["true", "1", "yes", "on"].includes(value.toLowerCase()) ? true : ["false", "0", "no", "off"].includes(value.toLowerCase()) ? false : undefined;
    return typeof value === "number" ? value !== 0 : undefined;
  }
  if (type === "string" || type === "lower_str") {
    if (value === null || value === undefined) return undefined;
    const stringValue = typeof value === "string" ? value : String(value);
    return type === "lower_str" ? stringValue.toLowerCase() : stringValue;
  }
  return value;
}

export function applyMapping(raw: unknown, spec: MappingSpec): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  if (spec.fields?.length) {
    for (const field of spec.fields) {
      let value = resolvePath(raw, field.from);
      if (value === undefined || value === null) value = field.fallback;
      if (value !== undefined && value !== null) {
        value = coerce(value, field.type);
        if (field.divideBy && typeof value === "number") value /= field.divideBy;
        if (field.transform === "lowercase" && typeof value === "string") value = value.toLowerCase();
        if (field.transform === "uppercase" && typeof value === "string") value = value.toUpperCase();
        if (field.transform === "trim" && typeof value === "string") value = value.trim();
      }
      setPath(result, field.to, value);
    }
  }

  if (spec.rename) {
    for (const [from, to] of Object.entries(spec.rename)) {
      let value = resolvePath(raw, from);
      if (value !== undefined && value !== null) {
        if (spec.casts?.[to] || spec.casts?.[from]) value = coerce(value, spec.casts?.[to] ?? spec.casts?.[from]);
        if (spec.divide_by?.[to] && typeof value === "number") value /= spec.divide_by[to];
        setPath(result, to, value);
      }
    }
  }

  if (spec.defaults) {
    for (const [path, fallback] of Object.entries(spec.defaults)) {
      if (resolvePath(result, path) === undefined) setPath(result, path, fallback);
    }
  }

  return result;
}

export function validateSchema(payload: unknown, expectedSchema: Record<string, unknown>): boolean {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  for (const [key, expected] of Object.entries(expectedSchema)) {
    const value = record[key];
    if (typeof expected === "string") {
      if (expected === "number" && typeof value !== "number") return false;
      if (expected === "string" && typeof value !== "string") return false;
      if (expected === "boolean" && typeof value !== "boolean") return false;
    }
  }
  return true;
}

export function validateMapping(raw: unknown, spec: MappingSpec, expectedSchema: Record<string, unknown>): boolean {
  return validateSchema(applyMapping(raw, spec), expectedSchema);
}
