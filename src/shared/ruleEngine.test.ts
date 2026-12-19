import { describe, expect, it } from "vitest";

import {
  applyCast,
  applyOps,
  applyOpsDetailed,
  backoffDelayMs,
  describeRule,
  evaluateJsonRpcMessage,
  evaluateJsonReply,
  inspectSse,
  normalizeRuleSet,
  parseRuleRow,
  planRequest,
  planResponse,
  resolvePath,
  retryAttempts,
  retryCovers,
  selectFallback,
  selectRetry,
  selectRules,
  validateContract,
  validateRepairRule,
  type ContractSchema,
  type FallbackRule,
  type RepairRule,
  type RetryRule,
  type RuleSet,
} from "./ruleEngine";

/** The signature of the call everything below heals. */
const accountCall = { method: "tools/call", tool: "get_account" };

/** The shape the client's contract expects. */
const contract: ContractSchema = {
  type: "object",
  required: ["account_id", "balance_usd", "status"],
  properties: {
    account_id: { type: "string" },
    balance_usd: { type: "number" },
    status: { type: "string" },
  },
};

/** What the upstream started returning after it renamed its fields: no `content`. */
const driftedToolResult = {
  data: { acctId: "A-1001", availableBalance: "14,250.75", state: "ACTIVE" },
};

/** The repair an operator would author for exactly that drift. */
const healRule: RepairRule = {
  id: "rule-heal",
  name: "Restore the v1 account shape",
  kind: "response.transform",
  scope: { method: "tools/call", tool: "get_account", failure_class: "schema_mismatch" },
  ops: [
    { op: "unwrap", path: "data" },
    { op: "rename", from: "acctId", to: "account_id" },
    { op: "rename", from: "availableBalance", to: "balance_usd", cast: "float" },
    { op: "rename", from: "state", to: "status", cast: "lower_str" },
    { op: "set", path: "currency", value: "USD" },
    { op: "set", path: "content", value: [{ type: "text", text: "Account A-1001" }] },
  ],
};

const fallbackConfig: FallbackRule = {
  id: "fb",
  kind: "fallback",
  scope: { method: "tools/call" },
  result: { content: [{ type: "text", text: "cached" }] },
};
const fallbackRule: RepairRule = fallbackConfig;

const retryConfig: RetryRule = {
  id: "retry-1",
  kind: "retry",
  scope: accountCall,
  attempts: 3,
  backoff_ms: 100,
  on: ["timeout", "http_error"],
};
const retryRule: RepairRule = retryConfig;

const requestRule: RepairRule = {
  id: "req-1",
  kind: "request.transform",
  scope: { method: "tools/call", tool: "get_account" },
  ops: [{ op: "rename", from: "params.arguments.acctId", to: "params.arguments.accountId" }],
  headers: { "X-Api-Version": "2024-01-01" },
  path: "https://upstream.example.com/mcp/v1",
};

describe("resolvePath", () => {
  it("walks nested object paths", () => {
    expect(resolvePath({ data: { acctId: "A-1001" } }, "data.acctId")).toBe("A-1001");
  });

  it("supports array indices", () => {
    expect(resolvePath({ items: [{ id: 7 }] }, "items[0].id")).toBe(7);
  });

  it("returns undefined for missing paths without throwing", () => {
    expect(resolvePath(driftedToolResult, "data.nope.deep")).toBeUndefined();
    expect(resolvePath(null, "a.b")).toBeUndefined();
    expect(resolvePath("scalar", "a")).toBeUndefined();
  });
});

describe("applyCast", () => {
  it("coerces strings to numbers, tolerating separators and spaces", () => {
    expect(applyCast("14,250.75", "float")).toBe(14250.75);
    expect(applyCast(" 42 ", "int")).toBe(42);
    expect(applyCast(42.9, "int")).toBe(42);
  });

  it("coerces booleans from common spellings", () => {
    expect(applyCast("yes", "bool")).toBe(true);
    expect(applyCast("off", "bool")).toBe(false);
    expect(applyCast(0, "bool")).toBe(false);
  });

  it("lowercases strings and stringifies primitives", () => {
    expect(applyCast("ACTIVE", "lower_str")).toBe("active");
    expect(applyCast(12, "str")).toBe("12");
  });

  it("returns null instead of NaN for uncoercible input", () => {
    expect(applyCast("not-a-number", "float")).toBeNull();
    expect(applyCast(undefined, "str")).toBeNull();
    expect(applyCast("maybe", "bool")).toBeNull();
  });

  it("passes values through untouched when no cast is given", () => {
    const value = { nested: true };
    expect(applyCast(value)).toBe(value);
  });
});

describe("applyOps", () => {
  it("renames, coerces, sets, deletes and unwraps in one pass", () => {
    const healed = applyOps(driftedToolResult, [
      { op: "unwrap", path: "data" },
      { op: "rename", from: "acctId", to: "account_id" },
      { op: "coerce", path: "availableBalance", cast: "float" },
      { op: "delete", path: "state" },
      { op: "set", path: "meta.source", value: "proxy" },
    ]);

    expect(healed).toEqual({
      account_id: "A-1001",
      availableBalance: 14250.75,
      meta: { source: "proxy" },
    });
  });

  it("never mutates the input payload", () => {
    const original = JSON.parse(JSON.stringify(driftedToolResult));
    if (healRule.kind === "response.transform") applyOps(driftedToolResult, healRule.ops);
    expect(driftedToolResult).toEqual(original);
  });

  it("reports ops that were a no-op instead of silently dropping them", () => {
    const result = applyOpsDetailed({}, [
      { op: "rename", from: "missing.here", to: "there" },
      { op: "delete", path: "nothing" },
      { op: "coerce", path: "absent", cast: "int" },
      { op: "set", path: "kept", value: 1 },
    ]);

    expect(result.value).toEqual({ kept: 1 });
    expect(result.applied).toEqual(["set kept"]);
    expect(result.skipped).toHaveLength(3);
  });
});

describe("validateContract", () => {
  it("rejects the drifted payload with a human-readable reason", () => {
    const result = validateContract(driftedToolResult, contract);
    expect(result.valid).toBe(false);
    expect(result.missing).toEqual(["account_id", "balance_usd", "status"]);
    expect(result.error).toContain("missing");
  });

  it("flags wrong primitive types", () => {
    const result = validateContract(
      { account_id: "A-1", balance_usd: "14250.75", status: "active" },
      contract,
    );
    expect(result.valid).toBe(false);
    expect(result.typeErrors).toEqual(["balance_usd"]);
  });

  it("treats an absent schema as unconstrained and rejects non-objects", () => {
    expect(validateContract(driftedToolResult, null).valid).toBe(true);
    expect(validateContract("nope", contract).valid).toBe(false);
    expect(validateContract([1, 2], contract).valid).toBe(false);
  });
});

describe("failure classification", () => {
  it("calls a non-JSON body malformed_json", () => {
    expect(evaluateJsonReply("<html>502</html>").failure).toBe("malformed_json");
  });

  it("calls a JSON-RPC error a jsonrpc_error and keeps its message", () => {
    const verdict = evaluateJsonReply(
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }),
      "tools/call",
    );
    expect(verdict.failure).toBe("jsonrpc_error");
    expect(verdict.message).toBe("Invalid params");
  });

  it("calls a tool result with no `content` array a schema_mismatch", () => {
    const verdict = evaluateJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, result: driftedToolResult },
      "tools/call",
    );
    expect(verdict.failure).toBe("schema_mismatch");
    expect(verdict.result).toEqual(driftedToolResult);
  });

  it("accepts a conformant tool result", () => {
    const verdict = evaluateJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: "ok" }], structuredContent: { a: 1 } },
      },
      "tools/call",
    );
    expect(verdict.failure).toBeNull();
  });

  it("leaves non-tools/call replies alone", () => {
    expect(evaluateJsonRpcMessage({ jsonrpc: "2.0", id: 1, result: { tools: [] } }).failure).toBeNull();
  });
});

describe("inspectSse", () => {
  it("collects data payloads from a well-formed stream", () => {
    const verdict = inspectSse('event: message\ndata: {"jsonrpc":"2.0"}\n\n');
    expect(verdict.valid).toBe(true);
    expect(verdict.events).toEqual(['{"jsonrpc":"2.0"}']);
  });

  it("tolerates comments and id fields", () => {
    expect(inspectSse(": keep-alive\ndata: ok\n\n").valid).toBe(true);
  });

  it("rejects unknown fields and streams with no data", () => {
    expect(inspectSse("bogus-field: x\n\n").valid).toBe(false);
    expect(inspectSse("event: message\n\n").valid).toBe(false);
  });
});

describe("rule scoping", () => {
  const set: RuleSet = [
    healRule,
    fallbackRule,
    { ...fallbackRule, id: "off", enabled: false },
  ];

  it("matches on method, tool and failure class", () => {
    const sig = { method: "tools/call", tool: "get_account", failure_class: "schema_mismatch" as const };
    expect(selectRules(set, "response.transform", sig)).toHaveLength(1);
    expect(selectRules(set, "response.transform", { ...sig, tool: "other" })).toHaveLength(0);
    expect(selectRules(set, "response.transform", { ...sig, failure_class: "timeout" })).toHaveLength(0);
  });

  it("skips disabled rules", () => {
    expect(selectRules(set, "fallback", { method: "tools/call" })).toHaveLength(1);
  });

  it("excludes failure-scoped rules before a call has failed", () => {
    const scoped: RepairRule = {
      id: "req-scoped",
      kind: "request.transform",
      scope: { method: "tools/call", failure_class: "timeout" },
      ops: [{ op: "set", path: "params.arguments.retry", value: true }],
    };
    expect(selectRules([scoped], "request.transform", { method: "tools/call" })).toHaveLength(0);
  });

  it("describes a scope in the operator's words", () => {
    expect(describeRule(healRule)).toBe("response.transform · tool get_account · on schema_mismatch");
  });
});

describe("planRequest", () => {
  const call = {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "get_account", arguments: { acctId: "A-1001" } },
  };

  it("rewrites the body, headers and path together", () => {
    const plan = planRequest([requestRule], { method: "tools/call", tool: "get_account" }, { body: call });

    expect(resolvePath(plan.body, "params.arguments.accountId")).toBe("A-1001");
    expect(resolvePath(plan.body, "params.arguments.acctId")).toBeUndefined();
    expect(plan.headers["x-api-version"]).toBe("2024-01-01");
    expect(plan.path).toBe("https://upstream.example.com/mcp/v1");
    expect(plan.ruleIds).toEqual(["req-1"]);
  });

  it("leaves the call untouched when nothing matches", () => {
    const plan = planRequest([requestRule], { method: "tools/call", tool: "other" }, { body: call });
    expect(plan.body).toEqual(call);
    expect(plan.applied).toEqual([]);
    expect(plan.path).toBeNull();
  });
});

describe("planResponse", () => {
  const sig = { method: "tools/call", tool: "get_account", failure_class: "schema_mismatch" as const };

  it("heals the drifted result", () => {
    const healed = planResponse([healRule], sig, driftedToolResult);
    expect(healed.ruleIds).toEqual(["rule-heal"]);
    expect(validateContract(healed.result, contract).valid).toBe(true);
    expect(resolvePath(healed.result, "balance_usd")).toBe(14250.75);
    expect(resolvePath(healed.result, "status")).toBe("active");
  });

  it("does nothing for a different tool", () => {
    const untouched = planResponse([healRule], { ...sig, tool: "other" }, driftedToolResult);
    expect(untouched.result).toEqual(driftedToolResult);
    expect(untouched.applied).toEqual([]);
  });
});

describe("retry and fallback", () => {
  it("only covers the classes it declares", () => {
    const selected = selectRetry([retryRule], accountCall);
    expect(retryCovers(selected, "timeout")).toBe(true);
    expect(retryCovers(selected, "jsonrpc_error")).toBe(false);
    expect(retryCovers(selected, null)).toBe(false);
  });

  it("backs off exponentially and clamps to the ceiling", () => {
    expect(selectRetry([retryRule], accountCall)).toBeDefined();
    expect(selectRetry([retryRule], { method: "tools/list" })).toBeUndefined();
    expect(backoffDelayMs(retryConfig, 0)).toBe(100);
    expect(backoffDelayMs(retryConfig, 2)).toBe(400);
    expect(backoffDelayMs(retryConfig, 20)).toBe(5000);
  });

  it("clamps attempts to what an edge function can afford", () => {
    expect(retryAttempts({ ...retryConfig, attempts: 99 })).toBe(5);
    expect(retryAttempts(undefined)).toBe(1);
  });

  it("returns the matching fallback result", () => {
    expect(selectFallback([fallbackRule], { method: "tools/call" })?.result).toEqual(
      fallbackConfig.result,
    );
    expect(selectFallback([fallbackRule], { method: "tools/list" })).toBeUndefined();
  });
});

describe("persistence shape", () => {
  it("flattens a repair_rules row into a rule", () => {
    expect(
      parseRuleRow({
        id: "r1",
        name: "Retry on timeout",
        kind: "retry",
        enabled: true,
        scope: { method: "tools/call" },
        config: { attempts: 3, backoff_ms: 200, on: ["timeout"] },
      }),
    ).toEqual({
      id: "r1",
      name: "Retry on timeout",
      kind: "retry",
      enabled: true,
      scope: { method: "tools/call" },
      attempts: 3,
      backoff_ms: 200,
      on: ["timeout"],
    });
  });

  it("drops junk out of a version snapshot", () => {
    const set = normalizeRuleSet([
      { id: "x", kind: "fallback", scope: {}, result: { content: [] } },
      { kind: "not-a-kind" },
      null,
      "nope",
    ]);
    expect(set).toHaveLength(1);
    expect(set[0].kind).toBe("fallback");
  });

  it("survives a snapshot that is not an array", () => {
    expect(normalizeRuleSet(null)).toEqual([]);
    expect(normalizeRuleSet({})).toEqual([]);
  });
});

describe("validateRepairRule", () => {
  it("accepts a well-formed rule", () => {
    expect(validateRepairRule(healRule)).toEqual({ valid: true, errors: [] });
  });

  it("rejects an unknown kind", () => {
    const result = validateRepairRule({ kind: "telepathy" });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("kind");
  });

  it("rejects uncoercible ops and out-of-range retries", () => {
    const bad = validateRepairRule({
      kind: "response.transform",
      ops: [{ op: "coerce", path: "a", cast: "uuid" }],
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors[0]).toContain("cast must be one of");

    const retryBad = validateRepairRule({ kind: "retry", attempts: 50, on: [] });
    expect(retryBad.valid).toBe(false);
    expect(retryBad.errors).toHaveLength(2);
  });

  it("requires a fallback result and validates scopes", () => {
    expect(validateRepairRule({ kind: "fallback" }).valid).toBe(false);
    expect(validateRepairRule({ kind: "fallback", scope: { failure_class: "weird" }, result: 1 }).valid).toBe(false);
    expect(validateRepairRule({ kind: "fallback", result: null }).valid).toBe(true);
  });
});

describe("self-healing loop (the thing the product does)", () => {
  it("detects drift, heals it in one deterministic pass, and passes the contract", () => {
    const payload = { jsonrpc: "2.0", id: 1, result: driftedToolResult };
    const sig = { method: "tools/call", tool: "get_account" };

    // 1. The upstream drifts and the proxy classifies it.
    const drift = evaluateJsonRpcMessage(payload, sig.method);
    expect(drift.failure).toBe("schema_mismatch");

    // 2. The matching rule is applied — exactly what the replay harness rehearses.
    const healed = planResponse([healRule], { ...sig, failure_class: drift.failure }, drift.result);
    expect(healed.applied.length).toBeGreaterThan(0);

    // 3. Re-classifying the healed reply is clean, so the call is healed, not failed.
    const after = evaluateJsonRpcMessage({ ...payload, result: healed.result }, sig.method);
    expect(after.failure).toBeNull();
    expect(validateContract(healed.result, contract).valid).toBe(true);
  });

  it("is deterministic across repeated runs", () => {
    const sig = { method: "tools/call", tool: "get_account", failure_class: "schema_mismatch" as const };
    const first = planResponse([healRule], sig, driftedToolResult);
    const second = planResponse([healRule], sig, driftedToolResult);
    expect(second).toEqual(first);
  });
});
