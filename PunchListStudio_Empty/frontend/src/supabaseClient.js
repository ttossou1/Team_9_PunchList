// just the auth client - all actual data access goes through the Express
// backend (backend/src/server.js), this is ONLY for signUp/signIn/signOut
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL || 'https://example.supabase.co';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '';

// heads up if the env file didn't load, otherwise you get a silent
// "failed to fetch" with zero explanation (learned that one the hard way)
if (url === 'https://example.supabase.co') {
  console.warn('VITE_SUPABASE_URL not set - check frontend/.env.local');
}

export const supabase = createClient(url, key);