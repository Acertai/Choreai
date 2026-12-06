import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';

function projectKey(names: string, legacyName: string) {
  const keys = JSON.parse(Deno.env.get(names) ?? '{}') as Record<string, string>;
  const key = keys.default ?? Deno.env.get(legacyName);
  if (!key) throw new Error(`Missing ${names} configuration`);
  return key;
}

const projectUrl = Deno.env.get('SUPABASE_URL')!;
const authOptions = { autoRefreshToken: false, persistSession: false };

export function adminClient() {
  return createClient(projectUrl, projectKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: authOptions });
}

export async function signedInUser(request: Request) {
  const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return null;
  const authClient = createClient(projectUrl, projectKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'), { auth: authOptions });
  const { data, error } = await authClient.auth.getUser(token);
  return error ? null : data.user;
}
