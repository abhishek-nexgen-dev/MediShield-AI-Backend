import { createClient } from '@supabase/supabase-js';
import DOTENV from '../constant/dotenv.constant.mjs';

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  },
};

/**
 * Server-side Supabase Admin client (uses `SUPABASE_SERVICE_ROLE_KEY`).
 * Never expose this client or its key to browsers or mobile apps.
 */
export const supabaseAdmin =
  DOTENV.SUPABASE_URL && DOTENV.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(DOTENV.SUPABASE_URL, DOTENV.SUPABASE_SERVICE_ROLE_KEY, clientOptions)
    : null;

/**
 * Public/Anon Supabase client for user-scoped auth flows (e.g. `signInWithPassword`).
 */
export const supabasePublic =
  DOTENV.SUPABASE_URL && DOTENV.SUPABASE_ANON_KEY
    ? createClient(DOTENV.SUPABASE_URL, DOTENV.SUPABASE_ANON_KEY, clientOptions)
    : null;

/**
 * Return the configured Supabase Admin client or throw a clear configuration error.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
export function getSupabaseAdmin() {
  if (!supabaseAdmin) {
    throw new Error(
      'Supabase Admin client is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.'
    );
  }
  return supabaseAdmin;
}

/**
 * Return the configured Supabase Public client or throw a clear configuration error.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
export function getSupabasePublic() {
  if (!supabasePublic) {
    throw new Error(
      'Supabase Public client is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in .env.'
    );
  }
  return supabasePublic;
}
