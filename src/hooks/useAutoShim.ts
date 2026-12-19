import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, isSupabaseConfigured } from "../lib/supabase";
import type { DeclarativeMappingSpec } from "../lib/ruleEngine";

export interface RepairRule {
  id: string;
  name: string;
  tool_name: string;
  match_count: number;
  enabled: boolean;
  mapping_spec: DeclarativeMappingSpec;
}

export interface IncidentEvent {
  id: string;
  incident_code: string;
  summary: string;
  service: string;
  status: "Healed" | "Monitoring" | "Resolved" | "Pending Approval";
  latency_ms: number;
  time_label: string;
  raw_v2?: Record<string, unknown>;
  healed_v1?: Record<string, unknown>;
  applied_rule?: DeclarativeMappingSpec;
}

export function useAutoShim() {
  const [connected, setConnected] = useState(false);
  const [chaosMode, setChaosModeState] = useState<"v1" | "v2">("v1");
  const [healingMode, setHealingModeState] = useState<"autonomous" | "supervised">("autonomous");
  const [rules, setRules] = useState<RepairRule[]>([]);
  const [incidents, setIncidents] = useState<IncidentEvent[]>([]);
  const [callsShimmed, setCallsShimmed] = useState(0);
  const [simulating, setSimulating] = useState(false);

  const loadInitialData = useCallback(async () => {
    if (!supabase) return;
    const [eventsResult, rulesResult, flagsResult] = await Promise.all([
      supabase.from("healing_events").select("id,incident_code,tool_name,service_name,summary,status,latency_ms,raw_v2_payload,applied_rule,healed_v1_payload,created_at").order("created_at", { ascending: false }).limit(50),
      supabase.from("repair_rules").select("id,name,tool_name,match_count,enabled,mapping_spec").order("created_at", { ascending: false }),
      supabase.from("system_flags").select("key,value"),
    ]);

    if (eventsResult.data) {
      setIncidents(eventsResult.data.map((row: any) => ({
        id: row.id,
        incident_code: row.incident_code,
        summary: row.summary ?? row.error_type ?? "Healing event",
        service: row.service_name,
        status: row.status,
        latency_ms: row.latency_ms ?? 0,
        time_label: "Just now",
        raw_v2: row.raw_v2_payload,
        healed_v1: row.healed_v1_payload,
        applied_rule: row.applied_rule,
      })));
      setCallsShimmed(eventsResult.data.length);
    }
    if (rulesResult.data) setRules(rulesResult.data as RepairRule[]);

    for (const row of flagsResult.data ?? []) {
      if (row.key === "chaos_mode") setChaosModeState(row.value === true ? "v2" : "v1");
      if (row.key === "healing_mode") setHealingModeState(row.value === "supervised" ? "supervised" : "autonomous");
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    void loadInitialData();

    const channel = client.channel("autoshim-live-control-plane");
    channel
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "healing_events" }, (payload) => {
        const row = payload.new as any;
        setIncidents((current) => [{
          id: row.id,
          incident_code: row.incident_code,
          summary: row.summary ?? "Healing event",
          service: row.service_name,
          status: row.status,
          latency_ms: row.latency_ms ?? 0,
          time_label: "Just now",
          raw_v2: row.raw_v2_payload,
          healed_v1: row.healed_v1_payload,
          applied_rule: row.applied_rule,
        }, ...current].slice(0, 50));
        setCallsShimmed((count) => count + 1);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "repair_rules" }, (payload) => {
        const row = payload.new as RepairRule;
        setRules((current) => current.map((rule) => rule.id === row.id ? { ...rule, ...row } : rule));
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "repair_rules" }, (payload) => {
        const row = payload.new as RepairRule;
        setRules((current) => current.some((rule) => rule.id === row.id) ? current : [row, ...current]);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "system_flags" }, (payload) => {
        const row = payload.new as { key: string; value: unknown };
        if (row.key === "chaos_mode") setChaosModeState(row.value === true ? "v2" : "v1");
        if (row.key === "healing_mode") setHealingModeState(row.value === "supervised" ? "supervised" : "autonomous");
      })
      .subscribe((status) => setConnected(status === "SUBSCRIBED"));

    return () => { void client.removeChannel(channel); };
  }, [loadInitialData]);

  const setChaosMode = useCallback(async (mode: "v1" | "v2") => {
    setChaosModeState(mode);
    if (supabase) await supabase.from("system_flags").update({ value: mode === "v2" }).eq("key", "chaos_mode");
  }, []);

  const setHealingMode = useCallback(async (mode: "autonomous" | "supervised") => {
    setHealingModeState(mode);
    if (supabase) await supabase.from("system_flags").update({ value: mode }).eq("key", "healing_mode");
  }, []);

  const toggleRule = useCallback(async (ruleId: string) => {
    const target = rules.find((rule) => rule.id === ruleId);
    if (!target) return;
    const enabled = !target.enabled;
    setRules((current) => current.map((rule) => rule.id === ruleId ? { ...rule, enabled } : rule));
    if (supabase) await supabase.from("repair_rules").update({ enabled }).eq("id", ruleId);
  }, [rules]);

  const simulateMcpCall = useCallback(async () => {
    setSimulating(true);
    try {
      if (!supabase) return;
      await supabase.functions.invoke("mcp-proxy", {
        body: { tool: "fetch_customer_account", chaos_mode: chaosMode === "v2", healing_mode: healingMode },
      });
    } finally {
      setSimulating(false);
    }
  }, [chaosMode, healingMode]);

  const kpis = useMemo(() => {
    const healedOrResolved = incidents.filter((incident) => incident.status === "Healed" || incident.status === "Resolved").length;
    return {
      healingSuccessPct: incidents.length ? Number(((healedOrResolved / incidents.length) * 100).toFixed(1)) : 100,
      callsShimmed,
      activeRulesCount: rules.filter((rule) => rule.enabled).length,
      totalRulesCount: rules.length,
      avgHealMs: incidents.length ? Math.round(incidents.reduce((sum, incident) => sum + incident.latency_ms, 0) / incidents.length) : 0,
      isLive: isSupabaseConfigured && connected,
    };
  }, [callsShimmed, connected, incidents, rules]);

  return { kpis, chaosMode, setChaosMode, healingMode, setHealingMode, rules, toggleRule, incidents, simulateMcpCall, simulating };
}