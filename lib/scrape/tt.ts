// SamSpy — ScrapeCreators client for TikTok, server only («Анализ» → TikTok)
//
// Same idea as lib/scrape/sc.ts (Instagram): each call 1 credit, retried up to 3 times, and the
// answers mapped to the loose post shape the analysis pipeline already reads (IgPost):
//   shortCode = the video id (aweme_id), url = tiktok.com/@user/video/<id> (…/photo/<id> for a
//   photo post), type Video | Sidecar (photo post = slides), views = play_count, likes =
//   digg_count, plus sharesCount / savesCount (share_count / collect_count), music = «трек —
//   автор» or «Оригинальный звук · @автор».
// Answers are read defensively (aweme_list / itemList, statistics / stats …): field names differ
// between TikTok's app and web shapes.
//
// Version history:
//   v0.1.0 (2026-12-04) — initial: profile, profile videos (paged), one video, comments, transcript.
//   v0.1.1 (2026-12-04) — feed asked with sort_by=latest: without it the API sometimes starts at an
//                         old page (Jan 2024) and the cursor jumps, so the collection stopped at 10
//                         posts. Profile: the answer must be the same account (uniqueId = handle) —
//                         otherwise asked again, up to 3 times (once it returned a different user).
//                         Comments and transcripts get a 30 s timeout per try (15 s timed out).
//   v0.1.2 (2026-12-04) — region=US on profile and feed. One handle can belong to different accounts
//                         in different TikTok regions (@infinite.quotes: «INFINITE QUOTES» 66k in the
//                         US, «Daily Zitate» 2 followers in Europe); without a region the API picks a
//                         random proxy, so the profile and the feed pages mixed the two accounts.
//                         Region is fixed to US for every call of one analysis.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { scGet, ScNotFound, type CallOpts, type IgComment, type IgPost, type IgProfile } from './sc';

const n = (v: any): number | null => {
  const x = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
};
const iso = (sec: any): string | undefined => {
  const t = n(sec);
  return t ? new Date((t > 1e12 ? t : t * 1000)).toISOString() : undefined;
};
const first = (o: any): string | undefined =>
  (Array.isArray(o?.url_list) ? o.url_list[0] : undefined) ?? (typeof o === 'string' ? o : undefined) ?? o?.url ?? undefined;

/** «tiktok.com/@name…», «@name», «name» → «name» (lower case), or '' when invalid. */
export function parseTikTok(input: string): string {
  const s = input.trim();
  const m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
  const raw = (m ? m[1] : s.replace(/^@/, '')).toLowerCase();
  return /^[a-z0-9._]{2,24}$/.test(raw) ? raw : '';
}

const SLOW: CallOpts = { timeoutMs: 30_000 };
/** one fixed region, so every call sees the same account behind a handle */
const REGION = 'US';

export async function ttProfile(handle: string, opts?: CallOpts): Promise<IgProfile> {
  const want = handle.toLowerCase();
  let body: any, u: any, username: string | undefined;
  for (let i = 0; i < 3; i++) {
    if (i > 0 && opts?.until && Date.now() + 8_000 > opts.until) break;
    body = await scGet<any>('/v1/tiktok/profile', { handle, region: REGION }, opts);
    u = body?.user ?? body?.userInfo?.user ?? body?.data?.user ?? body?.user_info;
    username = u?.uniqueId ?? u?.unique_id;
    if (username && String(username).toLowerCase() === want) break;
  }
  if (!username) throw new ScNotFound('Профиль TikTok не найден.');
  if (String(username).toLowerCase() !== want) {
    throw new Error(`TikTok вернул другой аккаунт (@${username} вместо @${handle}) — попробуйте позже.`);
  }
  const st = body?.stats ?? body?.userInfo?.stats ?? body?.data?.stats ?? u ?? {};
  return {
    username: String(username).toLowerCase(),
    fullName: u.nickname,
    biography: u.signature,
    externalUrl: u.bioLink?.link ?? u.bio_url ?? null,
    followersCount: n(st.followerCount ?? st.follower_count) ?? undefined,
    followsCount: n(st.followingCount ?? st.following_count) ?? undefined,
    postsCount: n(st.videoCount ?? st.aweme_count) ?? undefined,
    verified: !!(u.verified ?? u.is_verified),
    isPrivate: !!(u.privateAccount ?? u.secret),
    businessCategoryName: u.category ?? null,
    profilePicUrlHD: u.avatarLarger ?? first(u.avatar_larger) ?? u.avatarMedium,
    profilePicUrl: u.avatarMedium ?? first(u.avatar_medium) ?? u.avatarThumb,
  };
}

function musicOf(a: any): string | null {
  const m = a?.music;
  if (!m) return null;
  const title = m.title ?? m.musicName;
  const author = m.author ?? m.authorName ?? m.owner_handle;
  const original = m.original ?? m.is_original ?? /original sound|оригинальный звук|son original/i.test(title ?? '');
  if (original) return `Оригинальный звук${author ? ` · @${String(author).replace(/^@/, '')}` : ''}`;
  return title ? [title, author].filter(Boolean).join(' — ') : null;
}

/** One TikTok post (app «aweme» shape or web «itemStruct» shape) → the pipeline's post shape. */
export function fromAweme(a: any, handle?: string): IgPost | null {
  const id = a?.aweme_id ?? a?.id ?? a?.awemeId;
  if (!id) return null;
  const st = a.statistics ?? a.stats ?? {};
  const author = String(a.author?.unique_id ?? a.author?.uniqueId ?? handle ?? '').toLowerCase();
  const images: string[] = (a.image_post_info?.images ?? a.imagePost?.images ?? [])
    .map((im: any) => first(im.display_image ?? im.imageURL ?? im.owner_watermark_image))
    .filter(Boolean);
  const isPhoto = images.length > 0;
  const v = a.video ?? {};
  const cover = first(v.origin_cover) ?? first(v.cover) ?? v.originCover ?? v.cover ?? images[0];
  const durRaw = n(v.duration);
  return {
    type: isPhoto ? 'Sidecar' : 'Video',
    productType: isPhoto ? 'carousel_container' : 'clips',
    shortCode: String(id),
    url: `https://www.tiktok.com/@${author || handle}/${isPhoto ? 'photo' : 'video'}/${id}`,
    caption: a.desc ?? '',
    timestamp: iso(a.create_time ?? a.createTime),
    likesCount: n(st.digg_count ?? st.diggCount),
    commentsCount: n(st.comment_count ?? st.commentCount),
    videoPlayCount: n(st.play_count ?? st.playCount),
    videoDuration: durRaw == null ? null : durRaw > 1000 ? durRaw / 1000 : durRaw,
    sharesCount: n(st.share_count ?? st.shareCount),
    savesCount: n(st.collect_count ?? st.collectCount),
    displayUrl: cover,
    videoUrl: isPhoto ? undefined : (first(v.play_addr) ?? first(v.download_addr) ?? v.playAddr ?? v.downloadAddr),
    childPosts: isPhoto ? images.map((u) => ({ displayUrl: u, type: 'Image' })) : undefined,
    music: musicOf(a),
    isPinned: !!(a.is_top ?? a.isPinned ?? (a.label_top ? true : false)),
    ownerUsername: author || handle,
  };
}

export interface TtPage {
  items: IgPost[];
  next: string | null;
}

/** Newest first, ~30 a page (1 credit); pass `next` back for the following page. */
export async function ttPostsPage(handle: string, cursor?: string | null, opts?: CallOpts): Promise<TtPage> {
  const params: Record<string, string> = { handle, region: REGION, sort_by: 'latest' };
  if (cursor) params.max_cursor = cursor;
  const body = await scGet<any>('/v3/tiktok/profile/videos', params, opts);
  const raw: any[] = body?.aweme_list ?? body?.itemList ?? body?.items ?? body?.data?.aweme_list ?? [];
  const items = raw.map((a) => fromAweme(a, handle)).filter((x): x is IgPost => !!x);
  const more = body?.has_more ?? body?.hasMore;
  const mc = body?.max_cursor ?? body?.cursor;
  const next = more && mc != null && String(mc) !== String(cursor ?? '') ? String(mc) : null;
  return { items, next };
}

/** One post by link. */
export async function ttPost(url: string, opts?: CallOpts): Promise<IgPost> {
  const body = await scGet<any>('/v2/tiktok/video', { url }, opts);
  const a = body?.aweme_detail ?? body?.itemInfo?.itemStruct ?? body?.data ?? body;
  const p = fromAweme(a);
  if (!p) throw new ScNotFound('Видео TikTok не найдено.');
  return p;
}

export interface TtCommentsPage {
  items: IgComment[];
  next: string | null;
}

export async function ttCommentsPage(url: string, cursor?: string | null, opts?: CallOpts): Promise<TtCommentsPage> {
  const params: Record<string, string> = { url };
  if (cursor) params.cursor = cursor;
  const body = await scGet<any>('/v1/tiktok/video/comments', params, { ...SLOW, ...opts });
  const raw: any[] = body?.comments ?? body?.data?.comments ?? [];
  const items: IgComment[] = raw.map((c) => ({
    postUrl: url,
    text: c.text,
    ownerUsername: c.user?.unique_id ?? c.user?.uniqueId,
    likesCount: n(c.digg_count ?? c.diggCount),
    timestamp: iso(c.create_time ?? c.createTime),
  }));
  const more = body?.has_more ?? body?.hasMore;
  return { items, next: more && body?.cursor != null ? String(body.cursor) : null };
}

/** The spoken text of a video (TikTok's own subtitles), or null when it has none. */
export async function ttTranscript(url: string, opts?: CallOpts): Promise<string | null> {
  const body = await scGet<any>('/v1/tiktok/video/transcript', { url }, { ...SLOW, ...opts });
  const raw: string = body?.transcript ?? body?.data?.transcript ?? '';
  if (!raw) return null;
  // WEBVTT → plain text: drop the header, cue numbers and time lines
  const text = raw
    .split(/\r?\n/)
    .filter((l) => l && !/^WEBVTT/.test(l) && !/-->/.test(l) && !/^\d+$/.test(l.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
