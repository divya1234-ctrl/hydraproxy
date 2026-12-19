import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./lib/supabase";

export type SupabaseStatus =
  | { connected: true; url: string; anonKey: string; client: SupabaseClient }
  | { connected: false; url: null; anonKey: null; client: null };

/**
 * Frontend-only Supabase configuration guard.
 *
 * Reuses the singleton client from `src/lib/supabase.ts` so auth state and
 * storage locks are shared across the entire application.
 */
export function getSupabaseStatus(): SupabaseStatus {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey || !supabase) {
    return { connected: false, url: null, anonKey: null, client: null };
  }

  return {
    connected: true,
    url,
    anonKey,
    client: supabase,
  };
}
