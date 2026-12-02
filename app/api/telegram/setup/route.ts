// SamSpy — Telegram bot state for «Файлообмен» (behind the password)
//   GET  /api/telegram/setup -> { enabled, bot, webhook_ok, labels: [{label, tg_user}] }
//   POST /api/telegram/setup -> the same, after pointing the bot's webhook at this site
//
// Version history:
//   v0.1.0 (2026-12-02) — initial.
//   v0.2.0 (2026-12-02) — webhook also takes button presses (callback_query); an old webhook
//                         without them counts as not set, so «Подключить бота» shows again.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { TG_UPDATES, tg, tgEnabled, tgWebhookSecret } from '@/lib/telegram';

export const dynamic = 'force-dynamic';

async function state(origin: string) {
  const sb = createServiceClient();
  const { data } = await sb.from('tg_chats').select('label,tg_user').order('label');
  if (!tgEnabled()) return { enabled: false, bot: null, webhook_ok: false, labels: data ?? [] };
  const [me, hook] = await Promise.all([
    tg<{ username: string }>('getMe'),
    tg<{ url: string; last_error_message?: string; allowed_updates?: string[] }>('getWebhookInfo'),
  ]);
  return {
    enabled: true,
    bot: me.username,
    webhook_ok: hook.url === `${origin}/api/telegram/webhook` && TG_UPDATES.every((u) => (hook.allowed_updates ?? ['message']).includes(u)),
    webhook_error: hook.last_error_message ?? null,
    labels: data ?? [],
  };
}

export async function GET(req: Request) {
  try {
    return NextResponse.json(await state(new URL(req.url).origin));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const origin = new URL(req.url).origin;
    await tg('setWebhook', {
      url: `${origin}/api/telegram/webhook`,
      secret_token: tgWebhookSecret(),
      allowed_updates: TG_UPDATES,
    });
    await tg('setMyCommands', {
      commands: [
        { command: 'start', description: 'привязать аккаунт: /start i0002' },
        { command: 'list', description: 'какие аккаунты привязаны к этому чату' },
        { command: 'stop', description: 'отвязать: /stop i0002' },
      ],
    });
    return NextResponse.json(await state(origin));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
