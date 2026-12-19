import { useEffect, useMemo, useState } from "react";
import { getSupabaseStatus } from "./supabase";
import { useAutoShim } from "./hooks/useAutoShim";

const incidents = [
	{
		id: "INC-2841",
		service: "Weather MCP",
		issue: "Schema drift detected",
		status: "Healed",
		time: "2m ago",
		tone: "green",
	},
	{
		id: "INC-2839",
		service: "Stripe Tools",
		issue: "HTTP 429 · retry applied",
		status: "Monitoring",
		time: "8m ago",
		tone: "amber",
	},
	{
		id: "INC-2837",
		service: "CRM Gateway",
		issue: "Timeout · fallback returned",
		status: "Healed",
		time: "14m ago",
		tone: "green",
	},
	{
		id: "INC-2832",
		service: "Search MCP",
		issue: "Malformed JSON-RPC",
		status: "Resolved",
		time: "31m ago",
		tone: "blue",
	},
];

interface RuleRow {
	name: string;
	failures: string;
	enabled: boolean;
}

function Icon({
	name,
}: {
	name:
		| "grid"
		| "pulse"
		| "sliders"
		| "database"
		| "bell"
		| "chevron";
}) {
	const paths = {
		grid: (
			<>
				<rect x="3" y="3" width="7" height="7" rx="1" />
				<rect x="14" y="3" width="7" height="7" rx="1" />
				<rect x="3" y="14" width="7" height="7" rx="1" />
				<rect x="14" y="14" width="7" height="7" rx="1" />
			</>
		),
		pulse: (
			<polyline points="3 12 7 12 10 5 14 19 17 12 21 12" />
		),
		sliders: (
			<>
				<line x1="4" y1="21" x2="4" y2="14" />
				<line x1="4" y1="10" x2="4" y2="3" />
				<line x1="12" y1="21" x2="12" y2="12" />
				<line x1="12" y1="8" x2="12" y2="3" />
				<line x1="20" y1="21" x2="20" y2="16" />
				<line x1="20" y1="12" x2="20" y2="3" />
				<line x1="1" y1="14" x2="7" y2="14" />
				<line x1="9" y1="8" x2="15" y2="8" />
				<line x1="17" y1="16" x2="23" y2="16" />
			</>
		),
		database: (
			<>
				<ellipse cx="12" cy="5" rx="9" ry="3" />
				<path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5" />
				<path d="M3 12c0 1.7 4 3 9 3s9-1.3 9-3" />
			</>
		),
		bell: (
			<>
				<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
				<path d="M13.7 21a2 2 0 0 1-3.4 0" />
			</>
		),
		chevron: <polyline points="9 18 15 12 9 6" />,
	};

	return (
		<svg
			className="icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{paths[name]}
		</svg>
	);
}

const initialRules: RuleRow[] = [
	{ name: "weather-response-coerce", failures: "6 match", enabled: true },
	{ name: "stripe-idempotent-retry", failures: "3 match", enabled: true },
	{ name: "crm-timely-fallback", failures: "2 match", enabled: true },
	{ name: "search-unwrap-result", failures: "1 match", enabled: true },
	{ name: "timeout-static-fallback", failures: "0 match", enabled: false },
	{ name: "http-retry-backoff", failures: "0 match", enabled: false },
];

export default function App() {
	type ActiveView = "Overview" | "Incidents" | "Repair Rules" | "Connections";
	const [activeNav, setActiveNav] = useState<ActiveView>("Overview");
	const [chaosMode, setChaosMode] = useState<"v1" | "v2">("v1");
	const [healingMode, setHealingMode] = useState<"autonomous" | "supervised">("autonomous");
	const [running, setRunning] = useState(false);
	const [ruleRows, setRuleRows] = useState<RuleRow[]>(initialRules);
	const [selectedIncident, setSelectedIncident] = useState<IncidentRow | null>(null);
	const [liveIncidents, setLiveIncidents] = useState<IncidentRow[]>(incidents);
	const [liveStats, setLiveStats] = useState({ calls: 24800, healed: 24500, latencyMs: 42 });
	const [notificationsOpen, setNotificationsOpen] = useState(false);
	const supabase = useMemo(() => getSupabaseStatus(), []);
	const activeRuleCount = ruleRows.filter((rule) => rule.enabled).length;
	const healingSuccess = liveStats.calls > 0 ? (liveStats.healed / liveStats.calls) * 100 : 0;
	const callsDisplay = liveStats.calls >= 1000 ? `${(liveStats.calls / 1000).toFixed(1)}K` : String(liveStats.calls);

	const drawerPayload = selectedIncident?.payload as
		| { v2?: unknown; rule?: unknown; v1?: unknown; drifted?: unknown; healed?: unknown }
		| undefined;
	const rawV2 = drawerPayload?.v2 ?? drawerPayload?.drifted ?? {
		user: { uuid: "cust_901" },
		account_balance_cents: "142050",
		account_state: "ACTIVE",
	};
	const mappingRule = drawerPayload?.rule ?? {
		rename: {
			"user.uuid": "customer_id",
			"account_balance_cents": "balance",
			"account_state": "status",
		},
		casts: { balance: "number", status: "lower_str" },
		divide_by: { balance: 100 },
	};
	const healedV1 = drawerPayload?.v1 ?? drawerPayload?.healed ?? {
		customer_id: "cust_901",
		balance: 1420.5,
		status: "active",
	};

	const live = useAutoShim();

	useEffect(() => {
		setChaosMode(live.chaosMode);
		setHealingMode(live.healingMode);
		setLiveStats((current) => ({
			calls: live.kpis.callsShimmed,
			healed: Math.round(live.kpis.callsShimmed * live.kpis.healingSuccessPct / 100),
			latencyMs: live.kpis.avgHealMs || current.latencyMs,
		}));
		if (live.incidents.length) {
			setLiveIncidents(live.incidents.map((row) => ({
				id: row.incident_code,
				service: row.service,
				issue: row.summary,
				status: row.status,
				time: row.time_label,
				tone: row.status === "Healed" || row.status === "Resolved" ? "green" : row.status === "Monitoring" || row.status === "Pending Approval" ? "amber" : "blue",
				payload: { v2: row.raw_v2, rule: row.applied_rule, v1: row.healed_v1 },
			})));
		}
		if (live.rules.length) {
			setRuleRows(live.rules.map((rule) => ({ name: rule.name, failures: `${rule.match_count} match`, enabled: rule.enabled })));
		}
	}, [live.chaosMode, live.healingMode, live.kpis.callsShimmed, live.kpis.healingSuccessPct, live.kpis.avgHealMs, live.incidents, live.rules]);

	useEffect(() => {
		if (!supabase.connected) return;

		const client = supabase.client;
		const loadEvents = async () => {
			const { data } = await client
				.from("healing_events")
				.select("incident_code,tool_name,service_name,error_type,status,latency_ms,created_at,raw_v2_payload,applied_rule,healed_v1_payload")
				.order("created_at", { ascending: false })
				.limit(8);
			if (data) {
				setLiveIncidents(data.map((row: HealingEventRow) => {
					return {
						id: row.incident_code,
						service: row.service_name,
						issue: row.error_type === "schema_mismatch" ? "Schema drift detected · sandbox verified" : (row.error_type ?? "Healing event"),
						status: row.status,
						time: "Just now",
						tone: row.status === "Healed" ? "green" : "amber",
						payload: {
							v2: row.raw_v2_payload,
							rule: row.applied_rule,
							v1: row.healed_v1_payload,
						},
					};
				}));
			}
		};

		void loadEvents();
		const channel = client
			.channel("autoshim-healing-events")
			.on("postgres_changes", { event: "INSERT", schema: "public", table: "healing_events" }, (payload) => {
				const row = payload.new as HealingEventRow;
				setLiveStats((current) => {
					const calls = current.calls + 1;
					const healed = current.healed + (row.status === "Healed" ? 1 : 0);
					const latencyMs = typeof row.latency_ms === "number" ? row.latency_ms : current.latencyMs;
					return { calls, healed, latencyMs };
				});
				setLiveIncidents((current) => [{
					id: row.incident_code,
					service: row.service_name,
					issue: row.error_type === "schema_mismatch" ? "Schema drift detected · sandbox verified" : (row.error_type ?? "Healing event"),
					status: row.status,
					time: "Just now",
					tone: row.status === "Healed" ? "green" : "amber",
					payload: {
						v2: row.raw_v2_payload,
						rule: row.applied_rule,
						v1: row.healed_v1_payload,
					},
				}, ...current].slice(0, 8));
			})
			.subscribe();

		return () => { void client.removeChannel(channel); };
	}, [supabase]);

	useEffect(() => {
		if (!supabase.connected) return;

		const client = supabase.client;
		const loadRules = async () => {
			const { data } = await client
				.from("repair_rules")
				.select("name,enabled")
				.order("name");
			if (data?.length) {
				setRuleRows((current) => current.map((rule) => {
					const liveRule = data.find((row) => row.name === rule.name);
					return liveRule ? { ...rule, enabled: Boolean(liveRule.enabled) } : rule;
				}));
			}
		};

		void loadRules();
		const ruleChannel = client
			.channel("autoshim-repair-rules")
			.on("postgres_changes", { event: "UPDATE", schema: "public", table: "repair_rules" }, (payload) => {
				const row = payload.new as { name: string; enabled: boolean };
				setRuleRows((current) => current.map((rule) =>
					rule.name === row.name ? { ...rule, enabled: Boolean(row.enabled) } : rule,
				));
			})
			.on("postgres_changes", { event: "INSERT", schema: "public", table: "repair_rules" }, (payload) => {
				const row = payload.new as { name: string; enabled: boolean };
				setRuleRows((current) => current.some((rule) => rule.name === row.name)
					? current
					: [...current, { name: row.name, failures: "0 match", enabled: Boolean(row.enabled) }]);
			})
			.subscribe();

		return () => { void client.removeChannel(ruleChannel); };
	}, [supabase]);

	useEffect(() => {
		if (!selectedIncident) return;
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSelectedIncident(null);
		};
		window.addEventListener("keydown", closeOnEscape);
		return () => window.removeEventListener("keydown", closeOnEscape);
	}, [selectedIncident]);

	useEffect(() => {
		if (!supabase.connected) return;
		const client = supabase.client;

		const loadFlags = async () => {
			const { data } = await client.from("system_flags").select("key,value");
			for (const row of data ?? []) {
				if (row.key === "chaos_mode") setChaosMode(row.value === true ? "v2" : "v1");
				if (row.key === "healing_mode") setHealingMode(row.value === "supervised" ? "supervised" : "autonomous");
			}
		};
		void loadFlags();

		const flagChannel = client
			.channel("autoshim-system-flags")
			.on("postgres_changes", { event: "UPDATE", schema: "public", table: "system_flags" }, (payload) => {
				const row = payload.new as { key: string; value: unknown };
				if (row.key === "chaos_mode") setChaosMode(row.value === true ? "v2" : "v1");
				if (row.key === "healing_mode") setHealingMode(row.value === "supervised" ? "supervised" : "autonomous");
			})
			.subscribe();
		return () => { void client.removeChannel(flagChannel); };
	}, [supabase]);

	const runTestCall = async () => {
		setRunning(true);
		setActiveNav("Overview");
		try {
			if (supabase.connected) {
				await live.simulateMcpCall();
			} else {
				await new Promise((resolve) => setTimeout(resolve, 550));
				const demoIncident: IncidentRow = chaosMode === "v1"
					? { id: `INC-${Math.floor(3000 + Math.random() * 900)}`, service: "Customer Account MCP", issue: "Healthy v1 response", status: "Resolved", time: "Just now", tone: "blue", payload: { v1: { customer_id: "cust_901", balance: 1420.5, status: "active" } } }
					: { id: `INC-${Math.floor(3000 + Math.random() * 900)}`, service: "Customer Account MCP", issue: healingMode === "supervised" ? "Schema drift awaiting approval" : "Schema drift · sandbox verified", status: healingMode === "supervised" ? "Monitoring" : "Healed", time: "Just now", tone: healingMode === "supervised" ? "amber" : "green", payload: { v2: { user: { uuid: "cust_901" }, account_balance_cents: "142050", account_state: "ACTIVE" }, rule: { rename: { "user.uuid": "customer_id", account_balance_cents: "balance", account_state: "status" }, casts: { balance: "number", status: "lower_str" }, divide_by: { balance: 100 } }, v1: { customer_id: "cust_901", balance: 1420.5, status: "active" } } };
				setLiveIncidents((current) => [demoIncident, ...current].slice(0, 8));
				setLiveStats((current) => ({ calls: current.calls + 1, healed: current.healed + (demoIncident.status === "Healed" ? 1 : 0), latencyMs: demoIncident.status === "Healed" ? 7 : 42 }));
			}
		} finally {
			setTimeout(() => setRunning(false), 350);
		}
	};

	const toggleRule = async (ruleName: string) => {
		const nextRule = live.rules.find((rule) => rule.name === ruleName);
		if (nextRule) {
			await live.toggleRule(nextRule.id);
			return;
		}
		setRuleRows((current) => current.map((rule) => rule.name === ruleName ? { ...rule, enabled: !rule.enabled } : rule));
	};

	const toggleChaosMode = async () => {
		const nextMode = chaosMode === "v1" ? "v2" : "v1";
		setChaosMode(nextMode);
		await live.setChaosMode(nextMode);
	};

	return (
		<div className="app-shell">
			<aside className="sidebar">
				<div className="brand">
					<div className="brand-mark">
						<span />
					</div>
					<div>
						<strong>Hydraproxy</strong>
						<small>Control Plane</small>
					</div>
				</div>

				<nav className="nav-list" aria-label="Primary navigation">
					{[
						["Overview", "grid"],
						["Incidents", "pulse"],
						["Repair Rules", "sliders"],
						["Connections", "database"],
					].map(([label, icon]) => (
						<button
							key={label}
							className={
								activeNav === label ? "nav-item active" : "nav-item"
							}
							onClick={() => setActiveNav(label as ActiveView)}
							type="button"
						>
							<Icon
								name={icon as "grid" | "pulse" | "sliders" | "database"}
							/>
							<span>{label}</span>
							{label === "Incidents" && <b>{liveIncidents.length}</b>}
						</button>
					))}
				</nav>

				<div className="sidebar-footer">
					<div className="system-status">
						<span className="status-dot" />
						<div>
							<strong>System operational</strong>
							<small>All regions healthy</small>
						</div>
					</div>
					<div className="operator">
						<div className="avatar">LO</div>
						<div>
							<strong>Local Operator</strong>
							<small>Control plane</small>
						</div>
					</div>
				</div>
			</aside>

			<main className="main">
				<header className="topbar">
					<div>
						<div className="eyebrow">OPERATIONS / OVERVIEW</div>
						<h1>Hydraproxy Operator Dashboard</h1>
					</div>
					<div className="topbar-actions">
						<label className="chaos-control">
							<span>CHAOS MODE</span>
							<button
								type="button"
								className={chaosMode === "v2" ? "chaos-toggle drift" : "chaos-toggle"}
								onClick={() => void toggleChaosMode()}
							>
								<i />{chaosMode === "v1" ? "v1 Healthy" : "v2 Schema Drift"}
							</button>
						</label>
						<label className="healing-control">
							<span>HEALING MODE</span>
							<select value={healingMode} onChange={(event) => {
								const nextMode = event.target.value as "autonomous" | "supervised";
								setHealingMode(nextMode);
								void live.setHealingMode(nextMode);
							}}>
								<option value="autonomous">Autonomous</option>
								<option value="supervised">Supervised</option>
							</select>
						</label>
						<button className="run-button" type="button" onClick={() => void runTestCall()} disabled={running}>
							<span>{running ? "Simulating" : "Simulate MCP Call"}</span>
						</button>
						<span className={live.kpis.isLive ? "environment live" : "environment demo"}>
							<span />{live.kpis.isLive ? "Realtime Connected" : "Local demo mode"}
						</span>
						<button className="icon-button" type="button" aria-label="Notifications" onClick={() => setNotificationsOpen((open) => !open)}>
							<Icon name="bell" />
						</button>
					</div>
				</header>

				<div className="content">
					{activeNav === "Connections" && (
						<section className="connections-view">
							<div className="panel-header"><div><span className="panel-kicker">SUPABASE DATA PLANE</span><h2>Connections</h2></div></div>
							<div className="connection-grid">
								<article><div className="connection-icon">PG</div><div><strong>Postgres</strong><small>{supabase.connected ? "Tables reachable" : "Awaiting workspace integration"}</small></div><span className={supabase.connected ? "health live" : "health demo"}>{supabase.connected ? "Active" : "Demo"}</span></article>
								<article><div className="connection-icon">RT</div><div><strong>Realtime</strong><small>{supabase.connected ? "healing_events subscribed" : "Polling demo feed"}</small></div><span className={supabase.connected ? "health live" : "health demo"}>{supabase.connected ? "Streaming" : "Mock"}</span></article>
								<article><div className="connection-icon">EF</div><div><strong>Edge Functions</strong><small>chaos-target · mcp-proxy</small></div><span className={supabase.connected ? "health live" : "health demo"}>{supabase.connected ? "Deployed" : "Local"}</span></article>
							</div>
						</section>
					)}
					{activeNav === "Overview" && (
						<section className="metrics" aria-label="System metrics">
							<article className="metric-card">
								<div className="metric-label">
									<span>HEALING SUCCESS</span>
									<span className="trend up">↗ 2.4%</span>
								</div>
								<strong>
									{healingSuccess.toFixed(1)}<span>%</span>
								</strong>
								<div className="progress">
									<span style={{ width: `${Math.min(100, healingSuccess).toFixed(1)}%` }} />
								</div>
								<small>Last 24 hours</small>
							</article>
							<article className="metric-card">
								<div className="metric-label">
									<span>CALLS SHIMMED</span>
									<span className="trend up">↗ 12.8%</span>
								</div>
								<strong>
									{callsDisplay}<span>{liveStats.calls >= 1000 ? "" : " calls"}</span>
								</strong>
								<div
									className="spark-bars"
									aria-hidden="true"
								>
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
									<i />
								</div>
								<small>1,024 in the last hour</small>
							</article>
							<article className="metric-card">
								<div className="metric-label">
									<span>ACTIVE RULES</span>
									<span className="trend neutral">{activeRuleCount}/6</span>
								</div>
								<strong>
									{activeRuleCount}<span> / 6</span>
								</strong>
								<div className="rule-dots" aria-hidden="true">
									{Array.from({ length: 6 }, (_, index) => (
										<i key={index} className={index < activeRuleCount ? "" : "off"} />
									))}
								</div>
								<small>{6 - activeRuleCount} rules disabled</small>
							</article>
							<article className="metric-card">
								<div className="metric-label">
									<span>AVG. HEAL TIME</span>
									<span className="trend up">↓ 18ms</span>
								</div>
								<strong>
									{liveStats.latencyMs}<span>ms</span>
								</strong>
								<div className="latency-line">
									<span />
									<b />
								</div>
								<small>Target &lt; 100ms</small>
							</article>
						</section>
					)}

					{activeNav !== "Connections" && (
						<div className={activeNav === "Overview" ? "dashboard-grid" : "dashboard-grid single-view"}>
							{(activeNav === "Overview" || activeNav === "Incidents") && (
								<section className="panel incidents-panel">
									<div className="panel-header">
										<div>
											<span className="panel-kicker">REAL-TIME FEED</span>
											<h2>Recent incidents</h2>
										</div>
										<button
											type="button"
											className="text-button"
											onClick={() => setActiveNav("Incidents")}
										>
											View all <Icon name="chevron" />
										</button>
									</div>
									<div className="incident-table">
										<div className="table-head">
											<span>INCIDENT</span>
											<span>SERVICE</span>
											<span>STATUS</span>
											<span>TIME</span>
										</div>
										{liveIncidents.map((incident) => (
											<button
												className="incident-row"
												type="button"
												key={incident.id}
												onClick={() => setSelectedIncident(incident)}
											>
												<span className="incident-name">
													<b>{incident.id}</b>
													<small>{incident.issue}</small>
												</span>
												<span>{incident.service}</span>
												<span>
													<b
														className={`status-pill ${incident.tone}`}
													>
														{incident.status}
													</b>
												</span>
												<span className="incident-time">
													{incident.time}
												</span>
											</button>
										))}
									</div>
								</section>
							)}

							{(activeNav === "Overview" || activeNav === "Repair Rules") && (
								<section className="panel rules-panel">
									<div className="panel-header">
										<div>
											<span className="panel-kicker">CONFIGURATION</span>
											<h2>Top repair rules</h2>
										</div>
										<button
											type="button"
											className="text-button"
											onClick={() => setActiveNav("Repair Rules")}
										>
											Manage <Icon name="chevron" />
										</button>
									</div>
									<div className="rule-list">
										{ruleRows.map((rule) => (
											<div className="rule-row" key={rule.name}>
												<div className="rule-icon">
													<Icon name="sliders" />
												</div>
												<div className="rule-name">
													<strong>{rule.name}</strong>
													<small>{rule.failures}</small>
												</div>
												<button
													type="button"
													aria-label={`${rule.enabled ? "Disable" : "Enable"} ${rule.name}`}
													aria-pressed={rule.enabled}
													className={rule.enabled ? "toggle on" : "toggle"}
													onClick={() => void toggleRule(rule.name)}
												>
													<i />
												</button>
											</div>
										))}
									</div>
								</section>
							)}
						</div>
					)}
				</div>
			</main>

			{selectedIncident && (
					<>
						<button
							type="button"
							className="drawer-backdrop"
							aria-label="Close incident details"
							onClick={() => setSelectedIncident(null)}
						/>
						<aside className="incident-drawer" role="dialog" aria-modal="true" aria-label={`Incident ${selectedIncident.id}`}>
							<div className="drawer-header">
								<div>
									<span className="panel-kicker">INCIDENT DETAIL</span>
									<h2>{selectedIncident.id}</h2>
								</div>
								<button type="button" className="drawer-close" aria-label="Close drawer" onClick={() => setSelectedIncident(null)}>×</button>
							</div>
							<div className="drawer-summary">
								<span className={`status-pill ${selectedIncident.tone}`}>{selectedIncident.status}</span>
								<strong>{selectedIncident.service}</strong>
								<small>{selectedIncident.issue}</small>
							</div>
							<div className="drawer-section">
								<h3>Raw v2 payload</h3>
								<pre>{JSON.stringify(rawV2, null, 2)}</pre>
							</div>
							<div className="drawer-section">
								<h3>Declarative JSON mapping</h3>
								<pre>{JSON.stringify(mappingRule, null, 2)}</pre>
							</div>
							<div className="drawer-section">
								<h3>Healed v1 output</h3>
								<pre>{JSON.stringify(healedV1, null, 2)}</pre>
							</div>
						</aside>
					</>
				)}

			{notificationsOpen && (
					<div className="notification-popover" role="dialog" aria-label="Notifications">
						<div className="notification-header"><strong>Notifications</strong><button type="button" onClick={() => setNotificationsOpen(false)}>×</button></div>
						<div className="notification-item"><span className="status-dot" /><div><strong>System operational</strong><small>All regions are healthy</small></div></div>
						<div className="notification-item"><span className="status-dot amber" /><div><strong>{liveIncidents[0]?.issue ?? "No recent incidents"}</strong><small>{liveIncidents[0]?.time ?? "No activity yet"}</small></div></div>
					</div>
				)}
		</div>
	);
}

interface IncidentRow {
	id: string;
	service: string;
	issue: string;
	status: string;
	time: string;
	tone: string;
	payload?: unknown;
}

interface HealingEventRow {
	incident_code: string;
	tool_name: string;
	service_name: string;
	error_type: string | null;
	status: string;
	latency_ms: number | null;
	created_at: string;
	raw_v2_payload?: unknown;
	applied_rule?: unknown;
	healed_v1_payload?: unknown;
}
