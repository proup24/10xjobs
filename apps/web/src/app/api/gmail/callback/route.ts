import { engineClient } from '@/lib/engine/server';
import { gmailRefusal, type GmailResult } from '@/lib/preferences/sending';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A relative 303: the browser resolves it against the public origin it used. */
function to(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store' },
  });
}

const sending = (result: GmailResult) =>
  to(`/preferences/sending?gmail=${result}`);

/**
 * Google's OAuth redirect lands here. The code and state go to the engine
 * server-to-server, which exchanges, checks and stores them; this route never sees a
 * token. The redirect carries only a fixed result, never the code or the state, and
 * nothing about the request is logged.
 */
export async function GET(request: Request): Promise<Response> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return to('/sign-in');

  const params = new URL(request.url).searchParams;
  if (params.has('error')) return sending('cancelled');
  const code = params.get('code');
  const state = params.get('state');
  if (!code || !state) return sending('state_invalid');

  let result: Awaited<
    ReturnType<Awaited<ReturnType<typeof engineClient>>['gmailFinish']>
  >;
  try {
    result = await (await engineClient()).gmailFinish({ code, state });
  } catch {
    return sending('unavailable');
  }
  if (result.kind === 'ok') return sending('connected');
  if (result.kind === 'invalid') return sending(gmailRefusal(result.message));
  if (result.kind === 'unauthorized') return to('/sign-in');
  return sending('unavailable');
}
