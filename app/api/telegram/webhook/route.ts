// SamSpy — POST /api/telegram/webhook — updates from the Telegram bot (public; Telegram sends the
// secret from setWebhook in X-Telegram-Bot-Api-Secret-Token, anything else is refused).
//
// Version history:
//   v0.1.0 (2026-12-02) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { handleUpdate, tgEnabled, tgWebhookSecret } from '@/lib/telegram';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!tgEnabled() || req.headers.get('x-telegram-bot-api-secret-token') !== tgWebhookSecret()) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  try {
    await handleUpdate(createServiceClient(), await req.json());
  } catch (err) {
    console.error('telegram webhook', err);
  }
  return NextResponse.json({ ok: true }); // always 200: Telegram would resend the update otherwise
}
