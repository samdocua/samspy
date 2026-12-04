// SamSpy — Telegram bot for «Файлообмен» (server only)
//
// One bot (token in TELEGRAM_BOT_TOKEN). On each iPhone the bot gets «/start i0002»: that chat now
// receives what SamSpy sends to the label i0002 (table tg_chats). sendShare() sends a share of
// «С компа на iPhone»: photos as documents (files byte for byte — a photo sent as a photo is
// re-compressed by Telegram to ≤2560 px), videos as videos (untouched up to the bots' 50 MB), in the
// chosen order: each run of the same kind goes as albums of up to 10 (Telegram does not mix
// documents and videos in one album); then the cover as a document, then the caption as a <pre>
// block (one tap copies it), then the location (a famous place of the account's city), then the
// summary. The files were cleaned of metadata before upload.
// The last message sums the sending up with «🗑 Удалить всё»: it deletes every message of that
// sending from the chat (tg_sends keeps their ids; Telegram lets bots delete within 48 h).
// The webhook is checked with a secret derived from the token (no extra setting).
//
// Version history:
//   v0.1.0 (2026-12-02) — initial.
//   v0.2.0 (2026-12-02) — summary message with «🗑 Удалить всё» (callback del:<send id>).
//   v0.3.0 (2026-12-02) — photos and the cover go as documents, without Telegram's compression.
//   v0.4.0 (2026-12-03) — «Текст на видео» as its own message before the caption; both titled.
//   v0.4.1 (2026-12-03) — the title goes in its own small message: the text message holds only the
//                         text, so «Копировать» on it copies nothing extra.
//   v0.5.0 (2026-12-03) — the location for «Add location»: a famous place of the account's city
//                         (the sending's own if made for this account, else a random one).
//   v0.5.1 (2026-12-03) — order: files, cover, text on video, caption, location, summary.
//   v0.5.2 (2026-12-04) — location hint: type the name, pick the row with this address under it.

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { pickPlace, type PickedPlace } from '@/lib/locations';

const API = 'https://api.telegram.org';
const MAX_BYTES = 50 * 1024 * 1024;

export const tgToken = () => process.env.TELEGRAM_BOT_TOKEN || '';
export const tgEnabled = () => !!tgToken();
export const tgWebhookSecret = () => createHash('sha256').update(`samspy-tg:${tgToken()}`).digest('hex').slice(0, 48);

export async function tg<T = unknown>(method: string, body?: Record<string, unknown> | FormData): Promise<T> {
  const token = tgToken();
  if (!token) throw new Error('Бот не настроен: нет TELEGRAM_BOT_TOKEN в Vercel.');
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: 'POST',
    headers: isForm ? undefined : { 'Content-Type': 'application/json' },
    body: isForm ? (body as FormData) : JSON.stringify(body ?? {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(240_000),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? `HTTP ${res.status}`}`);
  return j.result as T;
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Updates the webhook asks for; setup re-points the webhook when this list changes. */
export const TG_UPDATES = ['message', 'callback_query'];

export const cleanLabel = (s: string) => s.trim().replace(/^@/, '').slice(0, 40);

// --- the webhook: /start <label>, /list, /stop <label> ----------------------------------------

export async function handleUpdate(sb: SupabaseClient, update: any): Promise<void> {
  if (update?.callback_query) return handleCallback(sb, update.callback_query);
  const msg = update?.message;
  const chatId: number | undefined = msg?.chat?.id;
  const text: string = (msg?.text ?? '').trim();
  if (!chatId || !text) return;
  const who = msg.from?.username ? `@${msg.from.username}` : [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || null;
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = cleanLabel(rest.join(' '));
  const reply = (t: string) => tg('sendMessage', { chat_id: chatId, text: t, parse_mode: 'HTML' });
  const mine = async () => {
    const { data } = await sb.from('tg_chats').select('label').eq('chat_id', chatId).order('label');
    return (data ?? []).map((r: { label: string }) => r.label);
  };

  if (/^\/start(@\w+)?$/i.test(cmd) || /^\/add$/i.test(cmd)) {
    if (!arg) {
      const have = await mine();
      await reply(
        'Напиши <code>/start i0002</code> — где i0002 название аккаунта в SamSpy. Этот чат будет получать то, что отправлено на этот аккаунт.' +
          (have.length ? `\n\nСейчас этот чат: ${have.map((l) => `<b>${esc(l)}</b>`).join(', ')}` : '')
      );
      return;
    }
    if (!/^[\w.\-]{1,40}$/.test(arg)) {
      await reply('Название — латиница, цифры, точка, дефис, подчёркивание. Например <code>/start i0002</code>');
      return;
    }
    await sb.from('tg_chats').upsert({ label: arg, chat_id: chatId, tg_user: who, created_at: new Date().toISOString() });
    await reply(`✓ Этот чат теперь <b>${esc(arg)}</b>. Отправленное из SamSpy на ${esc(arg)} придёт сюда.`);
    return;
  }
  if (/^\/list$/i.test(cmd)) {
    const have = await mine();
    await reply(have.length ? `Этот чат: ${have.map((l) => `<b>${esc(l)}</b>`).join(', ')}` : 'Этот чат пока ни к чему не привязан. <code>/start i0002</code>');
    return;
  }
  if (/^\/stop$/i.test(cmd)) {
    const q = sb.from('tg_chats').delete().eq('chat_id', chatId);
    await (arg ? q.eq('label', arg) : q);
    await reply(arg ? `Отвязал <b>${esc(arg)}</b>.` : 'Отвязал все аккаунты от этого чата.');
    return;
  }
  await reply('Команды: <code>/start i0002</code> — привязать аккаунт, /list — что привязано, <code>/stop i0002</code> — отвязать.');
}

async function handleCallback(sb: SupabaseClient, cq: any): Promise<void> {
  const data: string = cq?.data ?? '';
  const chatId: number | undefined = cq?.message?.chat?.id;
  const answer = (text: string, alert = false) => tg('answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: alert });
  const m = data.match(/^del:([0-9a-f-]{36})$/);
  if (!m || !chatId) return void (await answer(''));
  const { data: send } = await sb
    .from('tg_sends')
    .select('id,chat_id,message_ids,deleted_at,created_at')
    .eq('id', m[1])
    .maybeSingle<{ id: string; chat_id: number; message_ids: number[]; deleted_at: string | null; created_at: string }>();
  if (!send || send.chat_id !== chatId) return void (await answer('Не нашёл эту отправку.'));
  if (send.deleted_at) return void (await answer('Уже удалено.'));
  const ids = [...send.message_ids, cq.message.message_id].map(Number);
  try {
    for (let i = 0; i < ids.length; i += 100) await tg('deleteMessages', { chat_id: chatId, message_ids: ids.slice(i, i + 100) });
  } catch (e) {
    const old = Date.now() - new Date(send.created_at).getTime() > 47 * 3600_000;
    await answer(
      old ? 'Прошло больше 48 часов — Telegram не даёт боту удалять такие сообщения. Удали вручную.' : `Не удалось удалить: ${(e as Error).message}`,
      true
    );
    return;
  }
  await sb.from('tg_sends').update({ deleted_at: new Date().toISOString() }).eq('id', send.id);
  await answer('Удалено');
}

// --- sending a share --------------------------------------------------------------------------

interface Part {
  url: string;
  name: string;
  kind: 'image' | 'video';
  type: string;
}

async function fetchPart(p: Part): Promise<Blob> {
  const res = await fetch(p.url, { cache: 'no-store', signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${p.name}: HTTP ${res.status}`);
  const blob = await res.blob();
  if (blob.size > MAX_BYTES) throw new Error(`${p.name}: ${Math.round(blob.size / 1048576)} МБ — боты Telegram принимают до 50 МБ`);
  return new Blob([await blob.arrayBuffer()], { type: p.type });
}

export async function sendShare(
  sb: SupabaseClient,
  label: string,
  share: { items: Part[]; cover: Part | null; caption: string | null; overlay?: string | null; location?: PickedPlace | null; title: string | null }
): Promise<{ messages: number }> {
  const { data: chat } = await sb.from('tg_chats').select('chat_id').eq('label', label).maybeSingle<{ chat_id: number }>();
  if (!chat) throw new Error(`${label} не привязан: на айфоне напиши боту /start ${label}`);
  const chatId = chat.chat_id;
  let messages = 0;
  const ids: number[] = [];
  const keep = (r: unknown) => {
    const list = Array.isArray(r) ? r : [r];
    for (const x of list) if (x && typeof (x as { message_id?: number }).message_id === 'number') ids.push((x as { message_id: number }).message_id);
  };

  // runs of the same kind in the chosen order, each sent as albums of up to 10
  const runs: Part[][] = [];
  for (const p of share.items) {
    const last = runs[runs.length - 1];
    if (last && last[0].kind === p.kind) last.push(p);
    else runs.push([p]);
  }
  for (const run of runs) {
    for (let i = 0; i < run.length; i += 10) {
      const group = run.slice(i, i + 10);
      const video = group[0].kind === 'video';
      const form = new FormData();
      form.append('chat_id', String(chatId));
      if (group.length === 1) {
        const p = group[0];
        form.append(video ? 'video' : 'document', await fetchPart(p), p.name);
        if (video) form.append('supports_streaming', 'true');
        else form.append('disable_content_type_detection', 'true');
        keep(await tg(video ? 'sendVideo' : 'sendDocument', form));
      } else {
        const media = [];
        for (let k = 0; k < group.length; k++) {
          form.append(`f${k}`, await fetchPart(group[k]), group[k].name);
          media.push(video ? { type: 'video', media: `attach://f${k}`, supports_streaming: true } : { type: 'document', media: `attach://f${k}` });
        }
        form.append('media', JSON.stringify(media));
        keep(await tg('sendMediaGroup', form));
      }
      messages++;
    }
  }

  if (share.cover) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', await fetchPart(share.cover), `cover.${share.cover.name.split('.').pop() ?? 'jpg'}`);
    form.append('caption', 'Обложка');
    keep(await tg('sendDocument', form));
    messages++;
  }

  const place = share.location?.account === label ? share.location : pickPlace(label);
  if (share.overlay?.trim()) {
    keep(await tg('sendMessage', { chat_id: chatId, text: '⬇️ <b>Текст на видео / фото</b>', parse_mode: 'HTML' }));
    keep(await tg('sendMessage', { chat_id: chatId, text: `<pre>${esc(share.overlay.trim())}</pre>`, parse_mode: 'HTML' }));
    messages++;
  }
  if (share.caption?.trim()) {
    keep(await tg('sendMessage', { chat_id: chatId, text: '⬇️ <b>Подпись к посту</b>', parse_mode: 'HTML' }));
    keep(await tg('sendMessage', { chat_id: chatId, text: `<pre>${esc(share.caption.trim())}</pre>`, parse_mode: 'HTML' }));
    messages++;
  }

  if (place) {
    keep(await tg('sendMessage', { chat_id: chatId, text: `📍 <b>Локация</b> — ${esc(place.city)}. Вставь название в поиск «Add location» и выбери строку, где под ним этот адрес:`, parse_mode: 'HTML' }));
    keep(await tg('sendMessage', { chat_id: chatId, text: `<pre>${esc(place.name)}</pre>`, parse_mode: 'HTML' }));
    keep(await tg('sendMessage', { chat_id: chatId, text: `<pre>${esc(place.address)}</pre>`, parse_mode: 'HTML' }));
    messages++;
  }
  // the summary with «🗑 Удалить всё»
  const photos = share.items.filter((p) => p.kind === 'image').length;
  const videos = share.items.length - photos;
  const what = [photos ? `${photos} фото` : '', videos ? `${videos} видео` : '', share.cover ? 'обложка' : '', share.overlay?.trim() ? 'текст на видео' : '', share.caption?.trim() ? 'подпись' : '', place ? `локация (${place.name})` : '']
    .filter(Boolean)
    .join(', ');
  const { data: send } = await sb
    .from('tg_sends')
    .insert({ chat_id: chatId, label, message_ids: ids })
    .select('id')
    .single<{ id: string }>();
  if (send) {
    await tg('sendMessage', {
      chat_id: chatId,
      text: `Отправлено${share.title ? ` «${esc(share.title)}»` : ''}: ${what}.\nПосле публикации — удали всё одной кнопкой.`,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: '🗑 Удалить всё', callback_data: `del:${send.id}` }]] },
    });
  }
  return { messages };
}
