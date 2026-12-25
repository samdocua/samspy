// SamSpy — /api/mcp/<COUNCIL_MCP_TOKEN>: «Совет по сценам» as an MCP server for ChatGPT / Codex
//
// Streamable HTTP without sessions: every POST is one JSON-RPC message, answered with JSON.
// The long random token in the address is the key (ChatGPT's connector form has no field for one);
// it opens only these tools. No COUNCIL_MCP_TOKEN set → the server is off.
//
// Version history:
//   v0.1.0 (2026-12-25) — initial.

import { NextResponse } from 'next/server';
import { safeEqual } from '@/lib/auth';
import { createServiceClient } from '@/lib/supabase';
import { checkScene, forgetProject, forgetScene, resolveSource, sceneStatus, startScene, uploadLink } from '@/lib/council';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const INSTRUCTIONS = `Council of models that checks a reel recreated scene by scene.
For each scene (3–4 s): 1) council_start with the original clip — the council makes the storyboard, generate from it; 2) generate the start frame, council_check stage "frame", fix must_fix and repeat until accepted; 3) only then generate the video from that frame, council_check stage "video", repeat until accepted; 4) next scene, same project name. When the whole reel is finished, council_forget.
Never skip a rejected check. If a call times out, do not repeat it: read the result with council_status. Use force only when the user allowed it.`;

const file = {
  type: 'object',
  description: 'A file attached in the chat (ChatGPT fills it in)',
  properties: { download_url: { type: 'string' }, file_id: { type: 'string' } },
};
const source = { type: 'string', description: 'https link to the file, or the `source` value from council_upload' };
const fileMeta = { 'openai/fileParams': ['file'] };

const TOOLS = [
  {
    name: 'council_start',
    description: 'Start a scene: give the ORIGINAL clip (up to 15 s, or a part of a longer video with start/end). Returns scene_id and a breakdown to generate from.',
    inputSchema: {
      type: 'object',
      properties: {
        source,
        file,
        start: { type: 'number', description: 'seconds' },
        end: { type: 'number', description: 'seconds' },
        project: { type: 'string', description: 'one name for all scenes of the reel' },
        title: { type: 'string' },
        differences: { type: 'string', description: 'what is changed on purpose (characters, clothes, place)' },
      },
    },
    _meta: fileMeta,
  },
  {
    name: 'council_check',
    description: 'Check the start frame (stage "frame") or the finished video (stage "video") of a scene: similarity to the original and generation defects. Takes up to a few minutes.',
    inputSchema: {
      type: 'object',
      properties: {
        scene_id: { type: 'string' },
        stage: { type: 'string', enum: ['frame', 'video'] },
        source,
        file,
        force: { type: 'boolean', description: 'go past the attempt / cost limit — only with the user’s permission' },
      },
      required: ['scene_id', 'stage'],
    },
    _meta: fileMeta,
  },
  { name: 'council_status', description: 'The scene, its stage and its last checks.', inputSchema: { type: 'object', properties: { scene_id: { type: 'string' } }, required: ['scene_id'] }, annotations: { readOnlyHint: true } },
  { name: 'council_forget', description: 'Delete a scene (scene_id) or all scenes of a reel (project) with their files.', inputSchema: { type: 'object', properties: { scene_id: { type: 'string' }, project: { type: 'string' } } }, annotations: { destructiveHint: true } },
  { name: 'council_upload', description: 'A link to upload a local file to with HTTP PUT, when there is no https link to it.', inputSchema: { type: 'object', properties: { ext: { type: 'string', enum: ['jpg', 'png', 'webp', 'mp4', 'mov', 'webm'] } }, required: ['ext'] } },
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function callTool(name: string, a: any): Promise<unknown> {
  const sb = createServiceClient();
  const src = () => resolveSource(sb, a.source || a.file?.download_url);
  switch (name) {
    case 'council_start':
      return startScene(sb, { ...a, source: await src() });
    case 'council_check':
      if (a.stage !== 'frame' && a.stage !== 'video') throw new Error('stage: frame | video');
      return checkScene(sb, String(a.scene_id ?? ''), { stage: a.stage, source: await src(), force: a.force === true });
    case 'council_status':
      return sceneStatus(sb, String(a.scene_id ?? ''));
    case 'council_forget':
      if (a.scene_id) return forgetScene(sb, String(a.scene_id));
      if (a.project) return forgetProject(sb, String(a.project));
      throw new Error('нужен scene_id или project');
    case 'council_upload':
      return uploadLink(sb, String(a.ext ?? ''));
    default:
      throw new Error(`нет инструмента ${name}`);
  }
}

const allowed = (token: string) => {
  const want = process.env.COUNCIL_MCP_TOKEN;
  return !!want && want.length >= 24 && safeEqual(token, want);
};

export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}

export async function POST(req: Request, { params }: { params: { token: string } }) {
  if (!allowed(params.token)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
  const m = await req.json().catch(() => null);
  if (!m || Array.isArray(m) || typeof m.method !== 'string') {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, { status: 400 });
  }
  if (m.id === undefined) return new NextResponse(null, { status: 202 }); // a notification
  const ok = (result: unknown) => NextResponse.json({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return ok({
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'samspy-council', version: '0.1.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS });
    case 'tools/call':
      try {
        const out = await callTool(String(m.params?.name ?? ''), m.params?.arguments ?? {});
        return ok({ content: [{ type: 'text', text: JSON.stringify(out) }] });
      } catch (e) {
        return ok({ isError: true, content: [{ type: 'text', text: (e as Error).message }] });
      }
    default:
      return NextResponse.json({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
}
