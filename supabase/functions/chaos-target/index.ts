import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "", {
  auth: { persistSession: false },
});

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { ...cors, "content-type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);

  const body = await req.json().catch(() => ({}));
  let chaosEnabled = body.chaos_mode === true || body.chaos === "v2";

  if (typeof body.chaos_mode !== "boolean" && body.chaos !== "v1" && body.chaos !== "v2") {
    const { data } = await admin.from("system_flags").select("value").eq("key", "chaos_mode").maybeSingle();
    chaosEnabled = data?.value === true;
  }

  if (!chaosEnabled) {
    return json({ customer_id: "cust_901", balance: 1420.50, status: "active" });
  }

  return json({ user: { uuid: "cust_901" }, account_balance_cents: "142050", account_state: "ACTIVE" });
});
