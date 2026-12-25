// SamSpy — «Совет по сценам»: Gemini and Claude check a recreated reel scene by scene (server only)
//
//   startScene()     the original clip (3–4 s) → breakdown + key frames, remembered until «forget»
//   checkScene()     stage 'frame': the start frame; stage 'video': the video made from it
//                    → accepted / what to fix. Gemini checks first; Claude is asked only after its yes.
//   sceneStatus()    where the scene is + its last checks (for a caller whose request timed out)
//   forgetScene() / forgetProject()   delete rows and files
//   uploadLink()     a signed link to PUT a local file to
//
// The models themselves remember nothing: every check gets the breakdown, the original's frames, the
// accepted start frame, up to 2 accepted frames of other scenes of the project and earlier remarks.
// Limits: COUNCIL_MAX_ATTEMPTS (default 5) per stage, COUNCIL_SCENE_LIMIT_USD (default 1) per scene;
// past them the check is refused until the user allows it (`force`).
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CouncilError, cropBoxes, loadMedia, normImage, prepClip, type Box } from './media';
import { FINAL_MODEL, FRAME_MODEL, VIDEO_MODEL, askClaude, askGemini, type Part } from './models';
import { BREAKDOWN_SYSTEM, DETECT_SYSTEM, reviewSystem, toVerdict, type Issue, type Verdict } from './verdict';

export { CouncilError } from './media';

const BUCKET = 'council';
const MAX_ATTEMPTS = Number(process.env.COUNCIL_MAX_ATTEMPTS) || 5;
const LIMIT_USD = Number(process.env.COUNCIL_SCENE_LIMIT_USD) || 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Stage = 'frame' | 'video';
interface SceneRow {
  id: string;
  created_at: string;
  project: string | null;
  title: string | null;
  stage: 'frame' | 'video' | 'done';
  differences: string | null;
  breakdown: Record<string, unknown>;
  duration: number | null;
  ref_frames: number;
  frame_path: string | null;
  video_path: string | null;
  spent_usd: number;
}
interface CheckRow {
  id: string;
  created_at: string;
  stage: Stage;
  status: 'running' | 'done' | 'error';
  accepted: boolean | null;
  result: { verdicts: Verdict[] } | null;
  error: string | null;
  cost_usd: number;
}

const fail = (what: string, e: { message: string } | null) => {
  if (e) throw new CouncilError(`${what}: ${e.message}`, 500);
};
const round = (n: number) => Math.round(n * 1e4) / 1e4;
const clean = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

async function put(sb: SupabaseClient, path: string, bytes: Buffer, type: string) {
  const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: true });
  fail('хранилище', error);
}
async function get(sb: SupabaseClient, path: string): Promise<Buffer> {
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error || !data) throw new CouncilError(`хранилище: нет файла ${path}`, 500);
  return Buffer.from(await data.arrayBuffer());
}
async function scene(sb: SupabaseClient, id: string): Promise<SceneRow> {
  if (!UUID.test(id)) throw new CouncilError('scene_id: неверный');
  const { data, error } = await sb.from('council_scenes').select('*').eq('id', id).maybeSingle<SceneRow>();
  fail('база', error);
  if (!data) throw new CouncilError('такой сцены нет (или её уже забыли)', 404);
  return data;
}

// ---------------------------------------------------------------------------------------------

export async function startScene(
  sb: SupabaseClient,
  input: { source: string; start?: number; end?: number; project?: unknown; title?: unknown; differences?: unknown }
) {
  const clip = await prepClip(await loadMedia(input.source), { start: input.start, end: input.end, frames: 4 });
  let cost = 0;
  const breakdown = await askGemini<Record<string, unknown>>(VIDEO_MODEL, BREAKDOWN_SYSTEM, [{ text: 'The scene:' }, { mp4: clip.mp4 }], (c) => (cost += c));
  const id = randomUUID();
  await put(sb, `${id}/ref.mp4`, clip.mp4, 'video/mp4');
  await Promise.all(clip.frames.map((f, i) => put(sb, `${id}/ref_${i}.jpg`, f.jpg, 'image/jpeg')));
  const { error } = await sb.from('council_scenes').insert({
    id,
    project: clean(input.project, 80),
    title: clean(input.title, 120),
    differences: clean(input.differences, 2000),
    breakdown,
    duration: clip.duration,
    ref_frames: clip.frames.length,
    spent_usd: cost,
  });
  if (error) {
    await removeFiles(sb, id);
    fail('база', error);
  }
  return {
    scene_id: id,
    duration: round(clip.duration),
    breakdown,
    spent_usd: round(cost),
    next: 'Generate the start frame from this breakdown, then call council_check with stage "frame".',
  };
}

async function detect(images: Buffer[], spend: (c: number) => void, max: number) {
  const parts: Part[] = images.flatMap((jpg, i) => [{ text: `Image ${i + 1}:` }, { jpg }]);
  try {
    const r = await askGemini<{ boxes?: Box[] }>(FRAME_MODEL, DETECT_SYSTEM, parts, spend);
    return await cropBoxes(images, Array.isArray(r.boxes) ? r.boxes : [], max);
  } catch {
    return []; // the check still works on the whole pictures
  }
}

export async function checkScene(sb: SupabaseClient, id: string, input: { stage: Stage; source: string; force?: boolean }) {
  const s = await scene(sb, id);
  const { stage } = input;
  if (stage === 'video' && !s.frame_path) throw new CouncilError('сначала совет должен принять стартовый кадр (stage "frame")', 409);
  const { data: rows, error } = await sb.from('council_checks').select('*').eq('scene_id', id).eq('stage', stage).order('created_at').returns<CheckRow[]>();
  fail('база', error);
  const all = rows ?? [];
  if (all.some((c) => c.status === 'running' && Date.now() - Date.parse(c.created_at) < 5 * 60_000)) {
    throw new CouncilError('эта сцена уже проверяется — возьми результат через council_status', 409);
  }
  const before = all.filter((c) => c.status === 'done');
  if (!input.force) {
    if (before.length >= MAX_ATTEMPTS) throw new CouncilError(`уже ${before.length} попыток на этот этап. Покажи пользователю последний вариант и замечания; продолжать только с его разрешения (force: true).`, 409);
    if (Number(s.spent_usd) >= LIMIT_USD) throw new CouncilError(`на сцену потрачено $${round(Number(s.spent_usd))} — лимит $${LIMIT_USD}. Продолжать только с разрешения пользователя (force: true).`, 409);
  }

  const started = Date.now();
  let cost = 0;
  const spend = (c: number) => void (cost += c);
  const ins = await sb.from('council_checks').insert({ scene_id: id, stage }).select('id').single<{ id: string }>();
  fail('база', ins.error);
  const checkId = ins.data!.id;

  try {
    const bytes = await loadMedia(input.source);
    const clip = stage === 'video' ? await prepClip(bytes, { frames: 8 }) : null;
    const fresh = clip ? clip.frames.map((f) => f.jpg) : [await normImage(bytes)];

    const refCount = stage === 'frame' ? 1 : s.ref_frames;
    const [refFrames, refClip, approved, others] = await Promise.all([
      Promise.all(Array.from({ length: refCount }, (_, i) => get(sb, `${id}/ref_${i}.jpg`))),
      stage === 'video' ? get(sb, `${id}/ref.mp4`) : null,
      stage === 'video' ? get(sb, s.frame_path!) : null,
      otherFrames(sb, s),
    ]);
    const crops = await detect(clip ? fresh.filter((_, i) => i % 2 === 0) : fresh, spend, 6);

    const remarks = before.slice(-3).flatMap((c) => (c.result?.verdicts ?? []).flatMap((v) => v.issues.map((i) => `- ${i.where}: ${i.what} → ${i.fix}`)));
    const facts = [
      `BREAKDOWN OF THE ORIGINAL SCENE:\n${JSON.stringify(s.breakdown)}`,
      `INTENDED DIFFERENCES:\n${s.differences || 'not given — other faces, clothes and a similar place are fine'}`,
      `EARLIER REMARKS:\n${remarks.length ? [...new Set(remarks)].join('\n') : 'none'}`,
    ].join('\n\n');

    const shared: Part[] = [
      ...others.flatMap((jpg, i): Part[] => [{ text: `ACCEPTED frame of another scene of this reel (${i + 1}), only for continuity:` }, { jpg }]),
      ...(approved ? ([{ text: 'ACCEPTED start frame of this scene:' }, { jpg: approved }] as Part[]) : []),
    ];
    const enlarged = crops.flatMap((c): Part[] => [{ text: `Enlarged piece: ${c.label}` }, { jpg: c.jpg }]);
    const stills: Part[] = [
      { text: facts },
      ...refFrames.flatMap((jpg, i): Part[] => [{ text: stage === 'frame' ? 'ORIGINAL first frame:' : `ORIGINAL frame ${i + 1} of ${refFrames.length}, in order:` }, { jpg }]),
      ...shared,
      ...fresh.flatMap((jpg, i): Part[] => [{ text: clip ? `NEW video, frame at ${clip.frames[i].t} s:` : 'NEW start frame:' }, { jpg }]),
      ...enlarged,
    ];
    const forGemini: Part[] =
      clip && refClip
        ? [{ text: facts }, { text: 'ORIGINAL scene:' }, { mp4: refClip }, ...shared, { text: 'NEW video:' }, { mp4: clip.mp4 }, ...enlarged]
        : stills;

    const system = reviewSystem(stage);
    const verdicts: Verdict[] = [];
    const add = (model: string, raw: unknown) => {
      const v = toVerdict(model, raw);
      if (!v) throw new CouncilError(`${model}: неполный ответ, повтори проверку`, 502);
      verdicts.push(v);
      return v.passed;
    };
    const gemini = stage === 'video' ? VIDEO_MODEL : FRAME_MODEL;
    let accepted = add(gemini, await askGemini(gemini, system, forGemini, spend));
    if (accepted) accepted = add(FINAL_MODEL, await askClaude(FINAL_MODEL, system, stills, spend));

    if (accepted) {
      const path = clip ? `${id}/video.mp4` : `${id}/frame.jpg`;
      await put(sb, path, clip ? clip.mp4 : fresh[0], clip ? 'video/mp4' : 'image/jpeg');
      // a new accepted start frame makes the video made from the old one outdated
      const up = await sb.from('council_scenes').update(clip ? { video_path: path, stage: 'done' } : { frame_path: path, video_path: null, stage: 'video' }).eq('id', id);
      fail('база', up.error);
    }
    const done = await sb.from('council_checks').update({ status: 'done', accepted, result: { verdicts }, cost_usd: cost, ms: Date.now() - started }).eq('id', checkId);
    fail('база', done.error);
    await sb.rpc('council_spend', { p_scene: id, p_usd: cost });
    return report(stage, accepted, verdicts, before.length + 1, Number(s.spent_usd) + cost);
  } catch (e) {
    await sb.from('council_checks').update({ status: 'error', error: (e as Error).message.slice(0, 300), cost_usd: cost, ms: Date.now() - started }).eq('id', checkId);
    if (cost) await sb.rpc('council_spend', { p_scene: id, p_usd: cost });
    throw e;
  }
}

function report(stage: Stage, accepted: boolean, verdicts: Verdict[], attempt: number, spent: number) {
  const issues: (Issue & { by: string })[] = verdicts.flatMap((v) => v.issues.map((i) => ({ ...i, by: v.model })));
  return {
    accepted,
    stage,
    attempt,
    attempts_left: Math.max(0, MAX_ATTEMPTS - attempt),
    similarity: verdicts.map((v) => ({ by: v.model, value: v.similarity, note: v.similarity_note })),
    must_fix: issues.filter((i) => i.severity === 'gross'),
    minor: issues.filter((i) => i.severity === 'minor'),
    spent_usd: round(spent),
    next: accepted
      ? stage === 'frame'
        ? 'The start frame is accepted. Generate the video from this exact frame, then call council_check with stage "video".'
        : 'The scene is done. Go on to the next scene; call council_forget when the whole reel is finished.'
      : 'Fix everything in must_fix, regenerate and call council_check with the same stage again.',
  };
}

async function otherFrames(sb: SupabaseClient, s: SceneRow): Promise<Buffer[]> {
  if (!s.project) return [];
  const { data } = await sb.from('council_scenes').select('frame_path').eq('project', s.project).neq('id', s.id).not('frame_path', 'is', null).order('created_at', { ascending: false }).limit(2);
  return (await Promise.all((data ?? []).map((r) => get(sb, r.frame_path as string).catch(() => null)))).filter((b): b is Buffer => !!b);
}

export async function sceneStatus(sb: SupabaseClient, id: string) {
  const s = await scene(sb, id);
  const { data, error } = await sb.from('council_checks').select('*').eq('scene_id', id).order('created_at', { ascending: false }).limit(5).returns<CheckRow[]>();
  fail('база', error);
  return {
    scene_id: s.id,
    project: s.project,
    title: s.title,
    stage: s.stage,
    differences: s.differences,
    breakdown: s.breakdown,
    spent_usd: round(Number(s.spent_usd)),
    checks: (data ?? []).map((c) => ({ stage: c.stage, status: c.status, accepted: c.accepted, error: c.error, verdicts: c.result?.verdicts ?? [], at: c.created_at })),
  };
}

export async function listScenes(sb: SupabaseClient, project?: string | null) {
  let q = sb.from('council_scenes').select('id, project, title, stage, spent_usd, created_at').order('created_at').limit(200);
  if (project) q = q.eq('project', project);
  const { data, error } = await q;
  fail('база', error);
  return data ?? [];
}

async function removeFiles(sb: SupabaseClient, id: string) {
  const { data } = await sb.storage.from(BUCKET).list(id, { limit: 100 });
  if (data?.length) await sb.storage.from(BUCKET).remove(data.map((f) => `${id}/${f.name}`));
}
export async function forgetScene(sb: SupabaseClient, id: string) {
  const s = await scene(sb, id);
  await removeFiles(sb, s.id);
  const { error } = await sb.from('council_scenes').delete().eq('id', s.id);
  fail('база', error);
  return { forgotten: 1 };
}
export async function forgetProject(sb: SupabaseClient, project: string) {
  const list = await listScenes(sb, project);
  for (const s of list) await forgetScene(sb, s.id);
  return { forgotten: list.length };
}

export async function uploadLink(sb: SupabaseClient, ext: string) {
  if (!['jpg', 'png', 'webp', 'mp4', 'mov', 'webm'].includes(ext)) throw new CouncilError('ext: jpg | png | webp | mp4 | mov | webm');
  // yesterday's uploads are not needed any more: a check copies what it keeps
  const { data: old } = await sb.storage.from(BUCKET).list('uploads', { limit: 100, sortBy: { column: 'created_at', order: 'asc' } });
  const stale = (old ?? []).filter((f) => f.created_at && Date.now() - Date.parse(f.created_at) > 24 * 3600_000).map((f) => `uploads/${f.name}`);
  if (stale.length) await sb.storage.from(BUCKET).remove(stale);
  const path = `uploads/${randomUUID()}.${ext}`;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new CouncilError(`хранилище: ${error?.message ?? 'нет ссылки'}`, 500);
  return { upload_url: data.signedUrl, method: 'PUT', source: `upload:${path}`, note: 'PUT the file bytes to upload_url, then pass `source` to council_start / council_check.' };
}

/** `upload:…` from uploadLink() → a short-lived link of our own storage. */
export async function resolveSource(sb: SupabaseClient, src: unknown): Promise<string> {
  if (typeof src !== 'string' || !src.trim()) throw new CouncilError('нужен source: ссылка https, upload:… или data URL');
  const m = /^upload:(uploads\/[0-9a-f-]{36}\.[a-z0-9]{3,4})$/.exec(src.trim());
  if (!m) return src.trim();
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(m[1], 600);
  if (error || !data) throw new CouncilError('загруженный файл не найден — загрузи его ещё раз', 404);
  return data.signedUrl;
}
