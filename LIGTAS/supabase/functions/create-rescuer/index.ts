// Creates a rescuer account on behalf of a signed-in admin.
// Runs server-side because creating users needs the service role key,
// which must never be shipped to the browser.
import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}


// Pass the session accepted by Auth and PostgREST to the service-only
// finalization RPC so it can check that the session is still active.
function verifiedSessionId(authorization: string) {
  try {
    const payload = authorization.replace(/^Bearer\s+/i, '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { session_id: sessionId } = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')))
    return typeof sessionId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId) ? sessionId : null
  } catch {
    return null
  }
}

// The project's API keys. The new keys (sb_publishable_…, sb_secret_…) come first;
// the legacy JWT-based keys are only a fallback until they are turned off.
function apiKey(newKeysName: string, legacyName: string) {
  try {
    const keys = JSON.parse(Deno.env.get(newKeysName) ?? '{}')
    const value = keys.default ?? Object.values(keys)[0]
    if (typeof value === 'string' && value) return value
  } catch {
    // Not set or not JSON: use the legacy key.
  }
  return Deno.env.get(legacyName)
}

// The same password rules as the app (src/lib/ui.jsx), checked again here
// because the form's own check can be skipped.
function passwordProblem(password: string) {
  if (password.length < 8) return 'Password must be at least 8 characters.'
  if (password.length > 72) return 'Password must be 72 characters or fewer.'
  if (!/[A-Z]/.test(password)) return 'Password needs an uppercase letter.'
  if (!/[a-z]/.test(password)) return 'Password needs a lowercase letter.'
  if (!/\d/.test(password)) return 'Password needs a number.'
  if (!/[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/.test(password)) return 'Password needs a symbol, like ! @ # $ ?'
  return ''
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)

  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = apiKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')
  const serviceKey = apiKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anonKey || !serviceKey) return json({ error: 'Server is not configured.' }, 500)

  const authorization = req.headers.get('Authorization') ?? ''
  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
  })
  const { data: { user }, error: userError } = await caller.auth.getUser()
  if (userError || !user) return json({ error: 'Sign in as an admin to create accounts.' }, 401)
  const { data: role, error: roleError } = await caller.rpc('current_user_role')
  if (roleError) return json({ error: 'Could not verify administrator access.' }, 503)
  if (role === 'admin-unverified') return json({ error: 'Confirm your sign-in with your authenticator app first.' }, 403)
  const sessionId = verifiedSessionId(authorization)
  if (role !== 'admin' || !sessionId) return json({ error: 'Only admins can create rescuer accounts.' }, 403)

  let payload: { email?: unknown; password?: unknown; displayName?: unknown } | null
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'Invalid request body.' }, 400)
  }

  const email = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : ''
  const password = typeof payload?.password === 'string' ? payload.password : ''
  const displayName = typeof payload?.displayName === 'string' ? payload.displayName.trim() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email address.' }, 400)
  const problem = passwordProblem(password)
  if (problem) return json({ error: problem }, 400)
  if (displayName.length < 2 || displayName.length > 80) return json({ error: 'Enter a team or rescuer name (2–80 characters).' }, 400)

  const admin = createClient(url, serviceKey)
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  })
  if (createError || !created.user) return json({ error: createError?.message ?? 'Could not create the account.' }, 400)

  const { error: profileError } = await admin.rpc('finish_rescuer_creation', {
    new_user: created.user.id,
    rescuer_name: displayName,
    actor: user.id,
    actor_session: sessionId,
  })

  if (profileError) {
    // A network error can occur after the transaction committed. Confirm the
    // account is still an ordinary citizen before attempting cleanup.
    const { data: profile, error: checkError } = await admin.from('profiles').select('role').eq('id', created.user.id).maybeSingle()
    if (profile?.role === 'rescuer') return json({ id: created.user.id, email, displayName })
    if (!checkError && profile?.role === 'citizen') {
      const { error: cleanupError } = await admin.auth.admin.deleteUser(created.user.id)
      if (cleanupError) console.error('Could not remove incomplete rescuer account', created.user.id)
    } else {
      console.error('Could not confirm rescuer account provisioning', created.user.id)
    }
    return json({ error: 'Could not enable the rescuer account.' }, 500)
  }

  return json({ id: created.user.id, email, displayName })
})
