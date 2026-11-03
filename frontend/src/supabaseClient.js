import {createClient} from '@supabase/supabase-js';
const url=import.meta.env.VITE_SUPABASE_URL||'https://example.supabase.co';
const key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||'missing-config';
export const supabase=createClient(url,key);
