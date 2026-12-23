import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import * as oidc from 'openid-client';
import { configured, local, runtime, sessionCookie } from '@/lib/data/runtime';

const opts = { httpOnly: true, secure: true, path: '/', sameSite: 'lax' as const };
const flow = '__Host-heartbeat-flow';
function failed() {
  return new Response(
    'Sign-in failed. Check your staff assignment, MFA and application configuration.',
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}
export async function GET(request: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (local || !configured() || !['login', 'callback'].includes(action)) return failed();
  try {
    const origin = new URL(process.env['APP_ORIGIN'] ?? '');
    const issuer = new URL(process.env['OIDC_ISSUER'] ?? '');
    if (origin.protocol !== 'https:' || issuer.protocol !== 'https:') return failed();
    const callback = new URL('/auth/callback', origin);
    const store = await cookies();
    const config = await oidc.discovery(
      issuer,
      process.env['OIDC_CLIENT_ID'] ?? '',
      process.env['OIDC_CLIENT_SECRET'] ?? '',
    );
    oidc.enableNonRepudiationChecks(config);
    if (action === 'login') {
      const state = oidc.randomState(),
        nonce = oidc.randomNonce(),
        verifier = oidc.randomPKCECodeVerifier();
      store.set(flow, JSON.stringify({ state, nonce, verifier }), { ...opts, maxAge: 600 });
      return NextResponse.redirect(
        oidc.buildAuthorizationUrl(config, {
          scope: 'openid',
          response_type: 'code',
          redirect_uri: callback.href,
          state,
          nonce,
          code_challenge_method: 'S256',
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        }),
      );
    }
    const pending = store.get(flow)?.value;
    if (!pending) return failed();
    store.set(flow, '', { ...opts, maxAge: 0 });
    const { state, nonce, verifier } = JSON.parse(pending) as Record<string, string>;
    if (!state || !nonce || !verifier) return failed();
    callback.search = new URL(request.url).search;
    const tokens = await oidc.authorizationCodeGrant(config, callback, {
      expectedState: state,
      expectedNonce: nonce,
      pkceCodeVerifier: verifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) return failed();
    const staff = JSON.parse(process.env['OIDC_STAFF'] ?? '') as Record<string, string>;
    const user = staff[claims.sub];
    if (!Object.hasOwn(staff, claims.sub) || typeof user !== 'string') return failed();
    const { sessions } = await runtime();
    if (!sessions) return failed();
    const token = await sessions.create(
      user,
      Array.isArray(claims.amr) && claims.amr.includes('mfa'),
    );
    store.set(sessionCookie, token, opts);
    return NextResponse.redirect(new URL('/', origin));
  } catch {
    return failed();
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  if (
    local ||
    (await params).action !== 'logout' ||
    !process.env['APP_ORIGIN'] ||
    request.headers.get('origin') !== new URL(process.env['APP_ORIGIN']).origin
  )
    return failed();
  const store = await cookies();
  const token = store.get(sessionCookie)?.value;
  if (token) await (await runtime()).sessions?.revoke(token);
  store.set(sessionCookie, '', { ...opts, maxAge: 0 });
  return NextResponse.redirect(new URL('/', process.env['APP_ORIGIN']), 303);
}
