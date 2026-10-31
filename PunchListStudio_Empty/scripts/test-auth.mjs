// quick sanity check that supabase auth actually works before anyone
// builds the login screen on top of it. run with: node scripts/test-auth.mjs
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first (backend/.env)');
  process.exit(1);
}

const supabase = createClient(url, key);
const testEmail = `test-${Date.now()}@example.com`;
const testPassword = 'TestPass123!';

console.log('signing up', testEmail, '...');
const { data: signupData, error: signupError } = await supabase.auth.admin.createUser({
  email: testEmail,
  password: testPassword,
  email_confirm: true,
  user_metadata: { name: 'Test Account' }
});
if (signupError) { console.error('signup failed:', signupError.message); process.exit(1); }
console.log('created user', signupData.user.id);

// profiles row should exist already from the trg_new_user trigger
const { data: profile, error: profileError } = await supabase
  .from('profiles')
  .select('*')
  .eq('id', signupData.user.id)
  .single();
if (profileError) { console.error('profile trigger did not fire:', profileError.message); process.exit(1); }
console.log('profile auto-created:', profile);

await supabase.auth.admin.deleteUser(signupData.user.id);
console.log('cleaned up, everything works');