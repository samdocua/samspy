// SamSpy — Supabase clients
//
// Version history:
//   v0.1.0 (2026-11-17) — Browser (anon) + server (service-role) clients.
//   v0.1.1 (2026-12-31) — the server client never uses the Next.js Data Cache (fetch cache:
//                         'no-store'): pages such as /s/<token> showed old data after a PATCH.
//
// The service-role client bypasses Row Level Security and must NEVER be
// imported into client components. It's only used in API routes / cron.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Browser/anon client. Safe to use in client components for reads.
 * (We keep tables without RLS; writes always go through server routes.)
 */
export function createBrowserClient(): SupabaseClient {
  if (!url || !anonKey) {
    throw new Error('Supabase URL / anon key not set in environment.');
  }
  return createClient(url, anonKey);
}

/**
 * Server-only client with the service-role key. Full access, no RLS.
 * Use only inside API routes, server components, and cron handlers.
 */
export function createServiceClient(): SupabaseClient {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Supabase URL / service-role key not set in environment.');
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Next.js caches fetch() results of server components (Data Cache) — the database must always
    // be read live, otherwise the phone page /s/<token> keeps an old caption after PATCH.
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  });
}
