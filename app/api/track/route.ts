// SamSpy — /api/track: «По конкурентам» — groups of tracked Instagram accounts
//
//   GET  ?group=<id>  -> { groups: [{ id, name, … , accounts: n }], group?, accounts?, reels? }
//                        reels of the group's window, newest first, with text on screen and ratio
//   POST { action: 'add_group', name }                         -> { group }
//        { action: 'add_accounts', group_id, accounts: [..] }  -> { added, skipped }  (usernames / links)
//        { action: 'remove_account', id }                      -> { ok }
//        { action: 'run_now', group_id }                       -> { ok }  every account due now
//        { action: 'set', group_id, min_ratio? }               -> { ok }
//
// Version history:
//   v0.1.0 (2026-12-23) — initial.
//   v0.1.1 (2026-12-23) — reels carry screen_ru (Russian translation).
//   v0.1.2 (2026-12-23) — reels carry shares / saves / reposts (Apify, lib/trackMeta.ts).

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';
import { normUsername } from '@/lib/track';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const sb = createServiceClient();
  const id = new URL(req.url).searchParams.get('group');
  const { data: groups } = await sb.from('track_groups').select('id,name,window_days,interval_hours,min_ratio,doc_id,created_at').order('created_at');
  const { data: counts } = await sb.from('track_accounts').select('group_id');
  const n: Record<string, number> = {};
  for (const c of counts ?? []) n[c.group_id] = (n[c.group_id] ?? 0) + 1;
  const out: Record<string, unknown> = { groups: (groups ?? []).map((g) => ({ ...g, accounts: n[g.id] ?? 0 })) };
  const g = (groups ?? []).find((x) => x.id === id) ?? (groups ?? [])[0];
  if (g) {
    const since = new Date(Date.now() - g.window_days * 86_400_000).toISOString();
    const [{ data: accounts }, { data: reels }] = await Promise.all([
      sb.from('track_accounts').select('id,username,status,error,reels,median_views,next_run_at,last_run_at,locked_until').eq('group_id', g.id).order('username'),
      sb
        .from('track_reels')
        .select('id,username,shortcode,url,posted_at,views,likes,comments,display_url,screen_text,screen_norm,screen_ru,screen_wanted,screen_error,dup_of,ratio,doc_written_at,shares,saves,reposts')
        .eq('group_id', g.id)
        .gte('posted_at', since)
        .order('posted_at', { ascending: false })
        .limit(2000),
    ]);
    Object.assign(out, { group: g, accounts: accounts ?? [], reels: reels ?? [] });
  }
  return NextResponse.json(out);
}

export async function POST(req: Request) {
  const sb = createServiceClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b: any = await req.json().catch(() => ({}));
  try {
    switch (b?.action) {
      case 'add_group': {
        const name = String(b.name ?? '').trim().slice(0, 60);
        if (!name) throw new Error('нужно название');
        const { data, error } = await sb.from('track_groups').insert({ name }).select('*').single();
        if (error) throw new Error(error.message.includes('duplicate') ? 'такая папка уже есть' : error.message);
        return NextResponse.json({ group: data });
      }
      case 'add_accounts': {
        const raw: string[] = Array.isArray(b.accounts) ? b.accounts : String(b.accounts ?? '').split(/[\s,]+/);
        const names = Array.from(new Set(raw.map((r) => normUsername(String(r))).filter((x): x is string => !!x)));
        if (!names.length) throw new Error('не нашёл ни одного аккаунта');
        const { data, error } = await sb
          .from('track_accounts')
          .upsert(names.map((username) => ({ group_id: b.group_id, username })), { onConflict: 'group_id,username', ignoreDuplicates: true })
          .select('id');
        if (error) throw new Error(error.message);
        return NextResponse.json({ added: data?.length ?? 0, skipped: names.length - (data?.length ?? 0) });
      }
      case 'remove_account': {
        await sb.from('track_accounts').delete().eq('id', b.id);
        return NextResponse.json({ ok: true });
      }
      case 'run_now': {
        await sb.from('track_accounts').update({ next_run_at: new Date().toISOString() }).eq('group_id', b.group_id);
        return NextResponse.json({ ok: true });
      }
      case 'set': {
        const r = Number(b.min_ratio);
        if (!(r >= 1 && r <= 100)) throw new Error('порог — от 1 до 100');
        await sb.from('track_groups').update({ min_ratio: r }).eq('id', b.group_id);
        return NextResponse.json({ ok: true });
      }
      default:
        throw new Error('action: add_group | add_accounts | remove_account | run_now | set');
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
