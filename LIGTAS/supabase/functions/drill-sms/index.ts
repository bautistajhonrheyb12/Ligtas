import { createClient } from 'npm:@supabase/supabase-js@2'
import { mockProvider } from '../send-sms/providers.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const authorization = request.headers.get('Authorization')
  if (!authorization) return json({ error: 'Authorization required' }, 401)
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !key) return json({ error: 'Drill backend unavailable' }, 503)
  const caller = createClient(url, key, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await caller.rpc('emergency_drill')
  if (error) return json({ error: 'Could not verify drill access' }, error.code === '42501' ? 403 : 503)
  if (!data?.enabled || !data.run) return json({ error: 'Active drill required' }, 409)

  // A fixed synthetic recipient and body are passed only to the in-memory
  // mock provider. No queue, recipient lookup, live provider or push call.
  const result = await mockProvider.send('DRILL', 'DRILL — simulated emergency update')
  return json({ simulated: true, outcome: result.outcome, reference: result.providerId })
})
