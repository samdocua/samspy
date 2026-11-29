// SamSpy — GET /api/storage -> { total, limit, fileLimit, buckets: [{bucket, files, bytes}] }
// Supabase Storage usage (all buckets) for the block in «Файлообмен». Free plan: 1 GB in all,
// 50 MB per file. Behind the password.
//
// Version history:
//   v0.1.0 (2026-11-30) — initial.

import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const LIMIT = 1024 ** 3; // Supabase Free: 1 GB of file storage
const FILE_LIMIT = 50 * 1024 ** 2; // Supabase Free: 50 MB per file

export async function GET() {
  try {
    const { data, error } = await createServiceClient().rpc('storage_usage');
    if (error) throw new Error(error.message);
    const buckets = ((data ?? []) as { bucket: string; files: number; bytes: number }[])
      .map((b) => ({ bucket: b.bucket, files: Number(b.files), bytes: Number(b.bytes) }))
      .sort((a, b) => b.bytes - a.bytes);
    const total = buckets.reduce((s, b) => s + b.bytes, 0);
    return NextResponse.json({ total, limit: LIMIT, fileLimit: FILE_LIMIT, buckets });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
