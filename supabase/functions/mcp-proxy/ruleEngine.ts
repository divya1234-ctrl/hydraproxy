// ⚠️ GENERATED FILE — DO NOT EDIT.
// Kept in step with src/shared/ruleEngine.ts by `npm run sync:rules`, so the
// `mcp-proxy` edge function (Deno, cannot import from src/) interprets repair rules
// exactly as the dashboard and the replay harness do. Edit the source instead.

/**
 * Deterministic declarative repair-rule engine.
 *
 * Rules are DATA, never code. This module interprets a rule set against a captured
 * JSON-RPC call and returns a new call. There is no dynamic evaluation (no `eval`,
 * no `new Function`), no I/O and no clock — the same input always produces the same
 * output, which is what makes "verify before you activate" meaningful.
 *
 * Three consumers, one implementation:
 *  - `mcp-proxy` edge function  → live relay and healing of the next call
 *  - the replay harness         → non-destructive before/after diff of an incident
 *  - the operator dashboard     → rule editor preview and matched-scope summaries
 *
 * The engine cannot execute code, so a repair is limited to what data can express:
 * remap / coerce / rewrite a request, retry a flaky upstream, remap a drifted
 * response, or supply a static fallback.
 *
 * NOTE: the edge function runs on Deno and cannot import from `src/`, so a generated
 * mirror lives beside it at `supabase/functions/mcp-proxy/ruleEngine.ts`. This file is
 * the source of truth; run `npm run sync:rules` after editing, and `npm run check:rules`
 * in CI.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Failure model — the vocabulary shared by the proxy, the incidents list and the UI
// ─────────────────────────────────────────────────────────────────────────────

export const FAILURE_CLASSES = [
  "http_error",
  "jsonrpc_error",
  "timeout",
  "malformed_json",
  "invalid_sse",
  "schema_mismatch",
  "unreachable",
] as const;

export type FailureClass = (typeof FAILURE_CLASSES)[number];

export const FAILURE_LABELS: Record<FailureClass, string> = {
  http_error: "Upstream HTTP error",
  jsonrpc_error: "JSON-RPC error",
  timeout: "Upstream timed out",
  malformed_json: "Malformed JSON",
  invalid_sse: "Malformed SSE stream",
  schema_mismatch: "Schema mismatch",
  unreachable: "Upstream unreachable",
};

export function isFailureClass(value: unknown): value is FailureClass {
  return typeof value === "string" && (FAILURE_CLASSES as readonly string[]).includes(value);
}

// ─────────────────────────────────────────────────────────────────────────────
// Path + coercion primitives
// ─────────────────────────────────────────────────────────────────────────────

export const CAST_TYPES = ["str", "float", "int", "bool", "lower_str"] as const;
export type CastType = (typeof CAST_TYPES)[number];

export function isCastType(value: unknown): value is CastType {
  return typeof value === "string" && (CAST_TYPES as readonly string[]).includes(value);
}

/** Split "items[0].id" into ["items", "0", "id"]. */
export function parsePath(path: string): string[] {
  return path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter((segment) => segment.length > 0);
}

/**
 * Resolve a dot/bracket path (e.g. "data.acctId", "items[0].id") against a value.
 * Returns `undefined` for any path that does not exist. Never throws.
 */
export function resolvePath(source: unknown, path: string): unknown {
  if (path.length === 0) return source;

  let current: unknown = source;
  for (const segment of parsePath(path)) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

const BOOL_TRUE = new Set(["true", "1", "yes", "y", "on"]);
const BOOL_FALSE = new Set(["false", "0", "no", "n", "off"]);

function toStringValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value);
}

function toNumberValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const parsed = Number(value.trim().replace(/[,_]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toBoolValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const token = value.trim().toLowerCase();
    if (BOOL_TRUE.has(token)) return true;
    if (BOOL_FALSE.has(token)) return false;
  }
  return null;
}

/**
 * Apply a single safe coercion. Returns `null` when the value cannot be coerced,
 * which lets the caller fall back to `default`, or skip the operation entirely.
 */
export function applyCast(value: unknown, cast?: CastType): unknown {
  switch (cast) {
    case undefined:
      return value;
    case "str":
      return toStringValue(value);
    case "lower_str":
      return toStringValue(value)?.toLowerCase() ?? null;
    case "float":
      return toNumberValue(value);
    case "int": {
      const parsed = toNumberValue(value);
      return parsed === null ? null : Math.trunc(parsed);
    }
    case "bool":
      return toBoolValue(value);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Structural transform ops — the only verbs a repair rule may use
// ─────────────────────────────────────────────────────────────────────────────

export type TransformOp =
  | { op: "set"; path: string; value: unknown }
  | { op: "rename"; from: string; to: string; cast?: CastType; default?: unknown }
  | { op: "delete"; path: string }
  | { op: "coerce"; path: string; cast: CastType }
  | { op: "unwrap"; path: string }
  | { op: "divide"; path: string; by: number };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Immutable set — clones only the containers along the path. */
function setAtPath(target: unknown, segments: string[], value: unknown): unknown {
  if (segments.length === 0) return value;

  const [head, ...rest] = segments;
  const child =
    isPlainObject(target) || Array.isArray(target)
      ? (target as Record<string, unknown>)[head]
      : undefined;
  const nextChild = setAtPath(child, rest, value);

  if (Array.isArray(target)) {
    const copy = target.slice();
    copy[Number(head)] = nextChild;
    return copy;
  }
  return { ...(isPlainObject(target) ? target : {}), [head]: nextChild };
}

/** Immutable delete. Removing an array element shifts the tail, matching `splice`. */
function deleteAtPath(target: unknown, segments: string[]): unknown {
  if (segments.length === 0) return target;
  if (!isPlainObject(target) && !Array.isArray(target)) return target;

  const [head, ...rest] = segments;

  if (rest.length === 0) {
    if (Array.isArray(target)) {
      const copy = target.slice();
      copy.splice(Number(head), 1);
      return copy;
    }
    const copy = { ...target };
    delete copy[head];
    return copy;
  }

  const nextChild = deleteAtPath((target as Record<string, unknown>)[head], rest);
  if (Array.isArray(target)) {
    const copy = target.slice();
    copy[Number(head)] = nextChild;
    return copy;
  }
  return { ...target, [head]: nextChild };
}

export interface OpsResult {
  value: unknown;
  /** Human-readable log of the ops that changed something. */
  applied: string[];
  /** Ops that were a no-op because their source was missing or uncoercible. */
  skipped: string[];
}

/** Apply transform ops in order, immutably, and report what actually happened. */
export function applyOpsDetailed(input: unknown, ops: readonly TransformOp[]): OpsResult {
  let value = input;
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const op of ops ?? []) {
    switch (op.op) {
      case "set": {
        value = setAtPath(value, parsePath(op.path), op.value);
        applied.push(`set ${op.path || "(root)"}`);
        break;
      }
      case "rename": {
        const raw = resolvePath(value, op.from);
        let next = raw === undefined || raw === null ? null : applyCast(raw, op.cast);
        if (next === undefined || next === null) {
          if ("default" in op) next = op.default;
          else {
            skipped.push(`rename ${op.from} → ${op.to} (source missing)`);
            break;
          }
        }
        value = deleteAtPath(value, parsePath(op.from));
        value = setAtPath(value, parsePath(op.to), next);
        applied.push(`rename ${op.from} → ${op.to}`);
        break;
      }
      case "delete": {
        if (resolvePath(value, op.path) === undefined) {
          skipped.push(`delete ${op.path} (absent)`);
          break;
        }
        value = deleteAtPath(value, parsePath(op.path));
        applied.push(`delete ${op.path}`);
        break;
      }
      case "coerce": {
        const cast = applyCast(resolvePath(value, op.path), op.cast);
        if (cast === undefined || cast === null) {
          skipped.push(`coerce ${op.path} (not a ${op.cast})`);
          break;
        }
        value = setAtPath(value, parsePath(op.path), cast);
        applied.push(`coerce ${op.path} as ${op.cast}`);
        break;
      }
      case "unwrap": {
        const inner = resolvePath(value, op.path);
        if (inner === undefined || inner === null) {
          skipped.push(`unwrap ${op.path} (absent)`);
          break;
        }
        value = inner;
        applied.push(`unwrap ${op.path}`);
        break;
      }
      case "divide": {
        const source = resolvePath(value, op.path);
        if (source === undefined || source === null) {
          skipped.push(`divide ${op.path} (absent)`);
          break;
        }
        const divisor = op.by === 0 ? null : op.by;
        const casted = applyCast(source, "float");
        if (typeof casted !== "number" || divisor === null) {
          skipped.push(`divide ${op.path} (not a number)`);
          break;
        }
        value = setAtPath(value, parsePath(op.path), casted / divisor);
        applied.push(`divide ${op.path} by ${op.by}`);
        break;
      }
    }
  }

  return { value, applied, skipped };
}

/** Apply transform ops and return only the new value. */
export function applyOps(input: unknown, ops: readonly TransformOp[]): unknown {
  return applyOpsDetailed(input, ops).value;
}

// ─────────────────────────────────────────────────────────────────────────────
// Contract checking — how `schema_mismatch` is justified, before and after a repair
// ─────────────────────────────────────────────────────────────────────────────

export type PrimitiveType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"
  | "null";

export interface PropertySchema {
  type: PrimitiveType | PrimitiveType[];
}

/** The subset of JSON Schema the contract checker understands. */
export interface ContractSchema {
  type?: "object";
  required?: string[];
  properties?: Record<string, PropertySchema>;
}

export interface ContractResult {
  valid: boolean;
  /** Human-readable summary, present only when invalid. */
  error?: string;
  missing: string[];
  typeErrors: string[];
}

function matchesType(value: unknown, type: PrimitiveType): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "null":
      return value === null;
  }
}

/**
 * Check a payload against an expected contract: all required keys present and every
 * declared property of the right primitive type. An absent schema means "no
 * constraint" and validates everything.
 */
export function validateContract(
  payload: unknown,
  schema?: ContractSchema | null,
): ContractResult {
  const missing: string[] = [];
  const typeErrors: string[] = [];

  if (!schema) return { valid: true, missing, typeErrors };

  if (!isPlainObject(payload)) {
    return {
      valid: false,
      error: "Contract violation — payload is not an object",
      missing,
      typeErrors,
    };
  }

  for (const key of schema.required ?? []) {
    const value = payload[key];
    if (value === undefined || value === null) missing.push(key);
  }

  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    if (!(key in payload)) continue;
    const value = payload[key];
    if (value === undefined || value === null) continue;
    const allowed = Array.isArray(property.type) ? property.type : [property.type];
    if (!allowed.some((type) => matchesType(value, type))) typeErrors.push(key);
  }

  if (missing.length === 0 && typeErrors.length === 0) {
    return { valid: true, missing, typeErrors };
  }

  const parts: string[] = [];
  if (missing.length > 0) parts.push(`missing \`${missing.join("`, `")}\``);
  if (typeErrors.length > 0) parts.push(`wrong type on \`${typeErrors.join("`, `")}\``);

  return { valid: false, error: `Contract violation — ${parts.join("; ")}`, missing, typeErrors };
}

/**
 * The v1 `schema_mismatch` heuristic for `tools/call`.
 *
 * A conformant MCP tool result is an object carrying a `content` array, and — when it
 * carries `structuredContent` at all — an object there too. Anything else is treated as
 * drift worth an incident. The upgrade path is to diff against the tool's declared
 * `outputSchema` from `tools/list`; the heuristic is what v1 can honestly promise.
 */
export function inspectToolResult(result: unknown): { ok: boolean; reason?: string } {
  if (!isPlainObject(result)) {
    return { ok: false, reason: "tool result is not an object" };
  }
  if (!Array.isArray(result.content)) {
    return { ok: false, reason: "tool result has no `content` array" };
  }
  if ("structuredContent" in result && !isPlainObject(result.structuredContent)) {
    return { ok: false, reason: "`structuredContent` is not an object" };
  }
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// JSON-RPC + SSE inspection — pure, so the proxy and the replay harness agree
// ─────────────────────────────────────────────────────────────────────────────

export interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface Evaluation {
  /** `null` means the payload is healthy. */
  failure: FailureClass | null;
  message: string | null;
  /** The `result` the payload carried, if any — the thing a repair could rewrite. */
  result: unknown;
}

/** Classify a buffered, non-SSE upstream reply. */
export function evaluateJsonReply(raw: string, method?: string | null): Evaluation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { failure: "malformed_json", message: "Upstream reply was not valid JSON", result: undefined };
  }
  return evaluateJsonRpcMessage(parsed, method);
}

/** Classify an already-parsed JSON-RPC message. */
export function evaluateJsonRpcMessage(parsed: unknown, method?: string | null): Evaluation {
  if (!isPlainObject(parsed)) {
    return { failure: "malformed_json", message: "Upstream reply was not a JSON object", result: undefined };
  }

  const message = parsed as JsonRpcMessage;

  if (message.error !== undefined && message.error !== null) {
    const detail =
      typeof message.error === "object" && message.error.message
        ? message.error.message
        : JSON.stringify(message.error);
    return { failure: "jsonrpc_error", message: detail, result: message.result };
  }

  const effectiveMethod = method ?? (typeof message.method === "string" ? message.method : null);

  if (effectiveMethod === "tools/call") {
    const verdict = inspectToolResult(message.result);
    if (!verdict.ok) {
      return { failure: "schema_mismatch", message: verdict.reason ?? null, result: message.result };
    }
  }

  return { failure: null, message: null, result: message.result };
}

export interface SseInspection {
  valid: boolean;
  /** Concatenated `data:` payloads, one entry per event. */
  events: string[];
  reason?: string;
}

/**
 * Validate SSE framing and collect event payloads. Relay fidelity is the priority, so
 * this only rejects streams whose framing cannot be parsed at all.
 */
export function inspectSse(raw: string): SseInspection {
  const events: string[] = [];
  let buffer: string[] = [];
  let sawData = false;

  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) {
      if (buffer.length > 0) {
        events.push(buffer.join("\n"));
        buffer = [];
      }
      continue;
    }
    if (line.startsWith(":")) continue;

    const colon = line.indexOf(":");
    if (colon === -1) return { valid: false, events, reason: `SSE line without a field: ${line.slice(0, 40)}` };

    const field = line.slice(0, colon);
    if (!["event", "data", "id", "retry"].includes(field)) {
      return { valid: false, events, reason: `Unknown SSE field \`${field}\`` };
    }

    const value = line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") {
      sawData = true;
      buffer.push(value);
    }
  }

  if (buffer.length > 0) events.push(buffer.join("\n"));
  if (!sawData) return { valid: false, events, reason: "Stream contained no `data:` field" };

  return { valid: true, events };
}

// ─────────────────────────────────────────────────────────────────────────────
// The rule model
// ─────────────────────────────────────────────────────────────────────────────

/** What a rule is allowed to act on. Every field is optional; omission = "any". */
export interface RuleScope {
  /** JSON-RPC method, e.g. "tools/call". */
  method?: string;
  /** Tool name, when the scope is narrowed to one tool. */
  tool?: string;
  /** Only fires for this failure class. Request-time rules usually leave it unset. */
  failure_class?: FailureClass;
}

export interface RuleBase {
  id?: string;
  name?: string;
  enabled?: boolean;
  scope?: RuleScope;
}

/** Rewrite the outgoing call: params fields, headers, or the upstream path. */
export interface RequestTransformRule extends RuleBase {
  kind: "request.transform";
  ops?: TransformOp[];
  headers?: Record<string, string>;
  path?: string;
}

/** Retry the upstream on selected failure classes, with exponential backoff. */
export interface RetryRule extends RuleBase {
  kind: "retry";
  /** Total attempts, including the first one. */
  attempts: number;
  backoff_ms?: number;
  on: FailureClass[];
}

/** Rewrite the JSON-RPC `result` of a drifted (but successfully returned) reply. */
export interface ResponseTransformRule extends RuleBase {
  kind: "response.transform";
  ops: TransformOp[];
}

/** The last resort: hand the client a static result when nothing else worked. */
export interface FallbackRule extends RuleBase {
  kind: "fallback";
  result: unknown;
}

export type RepairRule =
  | RequestTransformRule
  | RetryRule
  | ResponseTransformRule
  | FallbackRule;

export type RuleKind = RepairRule["kind"];

export const RULE_KINDS: readonly RuleKind[] = [
  "request.transform",
  "retry",
  "response.transform",
  "fallback",
];

export type RuleSet = RepairRule[];

export interface CallSignature {
  method?: string | null;
  tool?: string | null;
  failure_class?: FailureClass | null;
}

function matchesScope(scope: RuleScope | undefined, sig: CallSignature): boolean {
  if (!scope) return true;
  if (scope.method && scope.method !== sig.method) return false;
  if (scope.tool && scope.tool !== sig.tool) return false;
  if (scope.failure_class) {
    if (!sig.failure_class) return false;
    if (scope.failure_class !== sig.failure_class) return false;
  }
  return true;
}

/** Rules of one kind that are enabled and whose scope matches the call. */
export function selectRules(set: RuleSet, kind: RuleKind, sig: CallSignature): RepairRule[] {
  return (set ?? []).filter(
    (rule) =>
      !!rule &&
      rule.kind === kind &&
      rule.enabled !== false &&
      matchesScope(rule.scope, sig),
  );
}

/** One-line summary of what a rule will act on — used by the dashboard list. */
export function describeScope(scope?: RuleScope): string {
  const target = scope?.tool
    ? `tool ${scope.tool}`
    : scope?.method
      ? `method ${scope.method}`
      : "any call";
  return scope?.failure_class ? `${target} · on ${scope.failure_class}` : target;
}

/** Compact label for a rule row, e.g. `retry · tool charge · on timeout`. */
export function describeRule(rule: RepairRule): string {
  return `${rule.kind} · ${describeScope(rule.scope)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Applying a rule set
// ─────────────────────────────────────────────────────────────────────────────

export interface OutboundRequest {
  body: unknown;
  headers?: Record<string, string>;
  path?: string | null;
}

export interface OutboundPlan {
  body: unknown;
  headers: Record<string, string>;
  path: string | null;
  /** Human-readable descriptions of every change that was made. */
  applied: string[];
  ruleIds: string[];
}

/**
 * Apply every matching `request.transform` to an outgoing call. Called with a
 * signature that has no `failure_class`, so failure-scoped rules are excluded by
 * design — pre-flight we have not seen a failure yet.
 */
export function planRequest(
  set: RuleSet,
  sig: CallSignature,
  input: OutboundRequest,
): OutboundPlan {
  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  const ruleIds = new Set<string>();
  const applied: string[] = [];
  let body = input.body;
  let path = input.path ?? null;

  for (const raw of selectRules(set, "request.transform", sig)) {
    const rule = raw as RequestTransformRule;
    const label = rule.id ?? rule.name ?? "request.transform";

    const result = applyOpsDetailed(body, rule.ops ?? []);
    body = result.value;
    result.applied.forEach((entry) => applied.push(`${label}: ${entry}`));
    result.skipped.forEach((entry) => applied.push(`${label}: skipped ${entry}`));
    if (result.applied.length > 0) ruleIds.add(label);

    for (const [name, value] of Object.entries(rule.headers ?? {})) {
      headers[name.toLowerCase()] = value;
      applied.push(`${label}: header ${name.toLowerCase()}`);
      ruleIds.add(label);
    }

    if (rule.path) {
      path = rule.path;
      applied.push(`${label}: path → ${rule.path}`);
      ruleIds.add(label);
    }
  }

  return { body, headers, path, applied, ruleIds: [...ruleIds] };
}

export interface ResponsePlan {
  result: unknown;
  applied: string[];
  ruleIds: string[];
}

/** Apply every matching `response.transform` to a drifted `result`. */
export function planResponse(
  set: RuleSet,
  sig: CallSignature,
  result: unknown,
): ResponsePlan {
  const ruleIds = new Set<string>();
  const applied: string[] = [];
  let value = result;

  for (const raw of selectRules(set, "response.transform", sig)) {
    const rule = raw as ResponseTransformRule;
    const label = rule.id ?? rule.name ?? "response.transform";
    const outcome = applyOpsDetailed(value, rule.ops ?? []);
    value = outcome.value;
    outcome.applied.forEach((entry) => applied.push(`${label}: ${entry}`));
    if (outcome.applied.length > 0) ruleIds.add(label);
  }

  return { result: value, applied, ruleIds: [...ruleIds] };
}

/** The retry policy that governs this call, if any. */
export function selectRetry(set: RuleSet, sig: CallSignature): RetryRule | undefined {
  return selectRules(set, "retry", sig)[0] as RetryRule | undefined;
}

/** The fallback that applies to this failure, if any. */
export function selectFallback(
  set: RuleSet,
  sig: CallSignature,
): { rule: FallbackRule; result: unknown } | undefined {
  const rule = selectRules(set, "fallback", sig)[0] as FallbackRule | undefined;
  return rule ? { rule, result: rule.result } : undefined;
}

export const MAX_RETRY_ATTEMPTS = 5;
export const MAX_BACKOFF_MS = 5000;

/** Total attempts for a retry rule, clamped to something an Edge Function can afford. */
export function retryAttempts(rule?: RetryRule): number {
  if (!rule) return 1;
  const attempts = Math.trunc(Number(rule.attempts));
  if (!Number.isFinite(attempts) || attempts < 1) return 1;
  return Math.min(attempts, MAX_RETRY_ATTEMPTS);
}

/** Exponential backoff for retry `retryIndex` (0-based), capped. */
export function backoffDelayMs(rule: RetryRule, retryIndex: number): number {
  const base = Number(rule.backoff_ms);
  const safeBase = Number.isFinite(base) && base > 0 ? base : 250;
  return Math.min(safeBase * 2 ** retryIndex, MAX_BACKOFF_MS);
}

/** Does the retry rule cover this failure class? */
export function retryCovers(rule: RetryRule | undefined, failure: FailureClass | null): boolean {
  if (!rule || !failure) return false;
  const on = Array.isArray(rule.on) ? rule.on : [];
  return on.includes(failure);
}

// ─────────────────────────────────────────────────────────────────────────────
// Persistence shape — rows in, rule set out
// ─────────────────────────────────────────────────────────────────────────────

/** A `repair_rules` row (the editable working set). */
export interface RuleRow {
  id?: string | null;
  name?: string | null;
  kind?: string | null;
  enabled?: boolean | null;
  scope?: unknown;
  config?: unknown;
}

/** A `rule_versions.rules` entry is a row with its `config` already flattened in. */
export function parseRuleRow(row: unknown): RepairRule | null {
  if (!isPlainObject(row)) return null;
  const kind = row.kind;
  if (typeof kind !== "string" || !RULE_KINDS.includes(kind as RuleKind)) return null;

  const config = isPlainObject(row.config) ? row.config : {};
  const merged: Record<string, unknown> = { ...config, ...row };
  delete merged.config;

  merged.kind = kind;
  merged.scope = isPlainObject(row.scope) ? (row.scope as RuleScope) : {};
  if (typeof merged.id !== "string" || merged.id.length === 0) delete merged.id;
  if (typeof merged.name !== "string") delete merged.name;

  return merged as unknown as RepairRule;
}

/** Normalise whatever lives in `rule_versions.rules` into a usable rule set. */
export function normalizeRuleSet(snapshot: unknown): RuleSet {
  if (!Array.isArray(snapshot)) return [];
  return snapshot
    .map(parseRuleRow)
    .filter((rule): rule is RepairRule => rule !== null);
}

export interface RuleValidation {
  valid: boolean;
  errors: string[];
}

function validateOps(ops: unknown, where: string, errors: string[]): void {
  if (!Array.isArray(ops)) {
    errors.push(`${where} must be an array of ops`);
    return;
  }
  ops.forEach((op, index) => {
    const at = `${where}[${index}]`;
    if (!isPlainObject(op) || typeof op.op !== "string") {
      errors.push(`${at} must be an object with an \`op\``);
      return;
    }
    const hasPath = typeof op.path === "string" || typeof op.from === "string";
    if (!hasPath) errors.push(`${at} needs a \`path\``);
    if (op.op === "set" && !("value" in op)) errors.push(`${at} needs a \`value\``);
    if (op.op === "rename" && typeof op.to !== "string") errors.push(`${at} needs a \`to\``);
    if (op.op === "coerce" && !isCastType(op.cast)) {
      errors.push(`${at}.cast must be one of ${CAST_TYPES.join(", ")}`);
    }
    if (op.op === "rename" && op.cast !== undefined && !isCastType(op.cast)) {
      errors.push(`${at}.cast must be one of ${CAST_TYPES.join(", ")}`);
    }
    if (!["set", "rename", "delete", "coerce", "unwrap", "divide"].includes(op.op)) {
      errors.push(`${at}.op must be one of set, rename, delete, coerce, unwrap, divide`);
    }
  });
}

/** Shape-check a candidate rule before it is stored or applied (used by the editor). */
export function validateRepairRule(rule: unknown): RuleValidation {
  const errors: string[] = [];

  if (!isPlainObject(rule)) return { valid: false, errors: ["Rule must be a JSON object"] };

  const kind = rule.kind;
  if (typeof kind !== "string" || !RULE_KINDS.includes(kind as RuleKind)) {
    return { valid: false, errors: [`Rule \`kind\` must be one of ${RULE_KINDS.join(", ")}`] };
  }

  if (rule.scope !== undefined && !isPlainObject(rule.scope)) {
    errors.push("`scope` must be an object");
  }
  const scope = (isPlainObject(rule.scope) ? rule.scope : {}) as RuleScope;
  if (scope.failure_class !== undefined && !isFailureClass(scope.failure_class)) {
    errors.push(`scope.failure_class must be one of ${FAILURE_CLASSES.join(", ")}`);
  }

  switch (kind as RuleKind) {
    case "request.transform": {
      validateOps(rule.ops ?? [], "ops", errors);
      if (rule.headers !== undefined && !isPlainObject(rule.headers)) {
        errors.push("`headers` must be an object of header name → value");
      }
      if (rule.path !== undefined && typeof rule.path !== "string") {
        errors.push("`path` must be a string URL");
      }
      break;
    }
    case "response.transform":
      validateOps(rule.ops ?? [], "ops", errors);
      break;
    case "retry": {
      const attempts = Number(rule.attempts);
      if (!Number.isInteger(attempts) || attempts < 1 || attempts > MAX_RETRY_ATTEMPTS) {
        errors.push(`\`attempts\` must be an integer between 1 and ${MAX_RETRY_ATTEMPTS}`);
      }
      if (!Array.isArray(rule.on) || rule.on.length === 0) {
        errors.push("`on` must list at least one failure class");
      } else if (!rule.on.every(isFailureClass)) {
        errors.push(`\`on\` entries must each be one of ${FAILURE_CLASSES.join(", ")}`);
      }
      if (rule.backoff_ms !== undefined && Number(rule.backoff_ms) < 0) {
        errors.push("`backoff_ms` must be zero or greater");
      }
      break;
    }
    case "fallback": {
      if (!("result" in rule)) errors.push("`result` is required — it is what the client receives");
      break;
    }
  }

  return { valid: errors.length === 0, errors };
}
