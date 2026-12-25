// SamSpy — auth middleware
//
// Gates the whole app behind the shared password. Runs on every request
// except static assets. Unauthenticated page requests are redirected to
// /login; unauthenticated API requests get 401.
//
// Exceptions (always allowed):
//   /login           — the login page
//   /api/auth/*      — login/logout endpoints
//   /api/cron/*      — cron / background worker, each checks its own secret, no cookie
//   /s/*, /api/s/*   — slides sent «На телефон»: the unguessable token in the link is the key
//   /i/*, /api/i/*   — «С iPhone на комп» phone page: the token from the QR is the key
//   /api/telegram/webhook — the bot's updates, checked by Telegram's secret header
//   /api/mcp/<token> — «Совет по сценам» for ChatGPT: the token in the address is the key
//   /api/persona/check, /api/advisor, /api/posts(/…) — also with «Authorization: Bearer <SAMSPY_API_TOKEN>» (no cookie), so Claude
//                    from another chat can run persona checks; no other path accepts the token
//
// Version history:
//   v0.1.0 (2026-11-17) — cookie check + redirect/401.
//   v0.1.1 (2026-11-23) — /api/cron/step (background worker) noted.
//   v0.2.0 (2026-11-26) — /s/<token> phone page of shared slides is public.
//   v0.3.0 (2026-11-29) — /i/<token> phone page «С iPhone на комп» is public.
//   v0.4.0 (2026-12-02) — /api/telegram/webhook is public (own secret).
//   v0.5.0 (2026-12-14) — Bearer SAMSPY_API_TOKEN for /api/persona/check only.
//   v0.6.0 (2026-12-16) — …and for /api/advisor («совет моделей»).
//   v0.7.0 (2026-12-17) — …and for /api/posts and /api/posts/:id («План»).
//   v0.8.0 (2026-12-23) — …and for /api/video/analyze («Разбор видео»).
//   v0.9.0 (2026-12-25) — …and for /api/council; /api/mcp/<token> is public (own token).

import { NextResponse, type NextRequest } from 'next/server';
import { AUTH_COOKIE, expectedAuthToken, safeEqual } from '@/lib/auth';

// paths that also accept «Authorization: Bearer <SAMSPY_API_TOKEN>»
const TOKEN_PATHS = ['/api/persona/check', '/api/advisor', '/api/posts', '/api/video/analyze', '/api/council'];

const PUBLIC_PATHS = ['/login', '/api/auth', '/api/cron', '/s', '/api/s', '/i', '/api/i', '/api/telegram/webhook', '/api/mcp'];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Allow public paths through.
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }

  const apiToken = process.env.SAMSPY_API_TOKEN;
  const bearer = req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (apiToken && bearer && TOKEN_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/')) && safeEqual(bearer, apiToken)) {
    return NextResponse.next();
  }

  const cookie = req.cookies.get(AUTH_COOKIE)?.value;
  let ok = false;
  if (cookie) {
    try {
      ok = safeEqual(cookie, await expectedAuthToken());
    } catch {
      ok = false;
    }
  }

  if (ok) return NextResponse.next();

  // API: respond 401 instead of redirecting.
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  // Pages: redirect to login.
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  return NextResponse.redirect(url);
}

// Run on everything except Next internals and static files.
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
