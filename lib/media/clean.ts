// SamSpy — «Файлообмен»: removes metadata from photos and videos in the browser (client only)
//
// Photos
//   JPEG — every APPn segment (EXIF with GPS / camera / dates, XMP, IPTC, Photoshop, MakerNotes)
//          and COM comments are cut out WITHOUT re-encoding. The ICC colour profile is kept:
//          without it iPhone photos (Display P3) look washed out, and it says nothing about the
//          device, place or time. A photo turned by the EXIF orientation flag is re-encoded
//          (q 0.95) upright instead — cutting the flag would leave it lying on its side.
//   PNG  — only image chunks stay (IHDR, PLTE, IDAT, IEND, transparency, colour, animation);
//          text chunks (tEXt / iTXt / zTXt — XMP, software), eXIf, tIME and the rest go.
//   other (HEIC, WebP, AVIF, GIF) — re-encoded to JPEG q 0.95 (a canvas has no metadata).
// Videos (MP4 / MOV / M4V) — rebuilt without re-encoding, image and sound untouched:
//   - user data and metadata boxes go: udta (©xyz location, ©mak / ©mod device, ©swr software,
//     names), meta (Apple keys: location, make, model, software, creation date), uuid (XMP),
//     free / skip / wide / pnot and any other top-level box except ftyp, moov, mdat;
//   - creation / modification times in mvhd, tkhd, mdhd are zeroed; handler names emptied;
//     the vendor code of sample entries ('appl' …) zeroed;
//   - tracks other than video and sound (timed metadata «mebx», timecode, …) are removed, and
//     their samples in mdat are overwritten with zeros, so no trace stays in the file;
//   - chunk offsets (stco / co64) are corrected for the new layout.
// Files get neutral names on upload (01.jpg, 02.mov …), the original name is not sent.
//
// Version history:
//   v0.1.0 (2026-11-29) — initial.

export type MediaKind = 'image' | 'video';

export interface CleanResult {
  blob: Blob;
  ext: 'jpg' | 'png' | 'mp4' | 'mov';
  type: string;
  kind: MediaKind;
}

const VIDEO_EXT = /\.(mp4|m4v|mov|qt)$/i;

export function mediaKind(file: File): MediaKind | null {
  if (file.type.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  if (file.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|avif|gif)$/i.test(file.name)) return 'image';
  return null;
}

export async function cleanMedia(file: File): Promise<CleanResult> {
  const kind = mediaKind(file);
  if (kind === 'video') return cleanVideo(file);
  if (kind === 'image') return cleanImage(file);
  throw new Error(`${file.name}: это не фото и не видео`);
}

// =============================================================================================
// images
// =============================================================================================

async function cleanImage(file: File): Promise<CleanResult> {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0xff && head[1] === 0xd8) {
    const src = new Uint8Array(await file.arrayBuffer());
    const o = jpegOrientation(src);
    if (o <= 1) {
      const out = stripJpeg(src);
      if (out) return { blob: out, ext: 'jpg', type: 'image/jpeg', kind: 'image' };
    }
    return reencode(file);
  }
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    const out = stripPng(new Uint8Array(await file.arrayBuffer()));
    if (out) return { blob: out, ext: 'png', type: 'image/png', kind: 'image' };
  }
  return reencode(file);
}

/** JPEG without APPn (except the ICC profile) and COM segments; null if the layout is odd. */
function stripJpeg(src: Uint8Array): Blob | null {
  const parts: Uint8Array[] = [src.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= src.length) {
    if (src[i] !== 0xff) return null;
    const marker = src[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xda) {
      parts.push(src.subarray(i));
      return new Blob(parts as BlobPart[], { type: 'image/jpeg' });
    }
    const len = (src[i + 2] << 8) | src[i + 3];
    const seg = src.subarray(i, i + 2 + len);
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const isIcc = marker === 0xe2 && ascii(src, i + 4, 11) === 'ICC_PROFILE';
    if ((!isApp || isIcc) && marker !== 0xfe) parts.push(seg);
    i += 2 + len;
  }
  return null;
}

/** EXIF orientation (1 … 8), 1 when absent. */
function jpegOrientation(src: Uint8Array): number {
  let i = 2;
  while (i + 4 <= src.length && src[i] === 0xff) {
    const marker = src[i + 1];
    if (marker === 0xda) break;
    const len = (src[i + 2] << 8) | src[i + 3];
    if (marker === 0xe1 && ascii(src, i + 4, 4) === 'Exif') {
      const t = i + 10; // TIFF header
      const le = src[t] === 0x49;
      const dv = new DataView(src.buffer, src.byteOffset);
      const u16 = (p: number) => dv.getUint16(p, le);
      const u32 = (p: number) => dv.getUint32(p, le);
      try {
        const ifd = t + u32(t + 4);
        const n = u16(ifd);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (u16(e) === 0x0112) return u16(e + 8);
        }
      } catch {
        return 1;
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'iCCP', 'sRGB', 'gAMA', 'cHRM', 'sBIT', 'acTL', 'fcTL', 'fdAT']);

function stripPng(src: Uint8Array): Blob | null {
  const parts: Uint8Array[] = [src.subarray(0, 8)];
  const dv = new DataView(src.buffer, src.byteOffset);
  let i = 8;
  while (i + 12 <= src.length) {
    const len = dv.getUint32(i);
    const type = ascii(src, i + 4, 4);
    const end = i + 12 + len;
    if (end > src.length) return null;
    if (PNG_KEEP.has(type)) parts.push(src.subarray(i, end));
    i = end;
    if (type === 'IEND') return new Blob(parts as BlobPart[], { type: 'image/png' });
  }
  return null;
}

/** Decodes (upright by EXIF) and saves a fresh JPEG — a canvas carries no metadata. */
async function reencode(file: File): Promise<CleanResult> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name}: браузер не открывает этот формат — сохрани фото как JPEG или PNG`);
  }
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff'; // transparent parts of WebP / GIF → white, JPEG has no alpha
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error(`${file.name}: не удалось сохранить JPEG`))), 'image/jpeg', 0.95)
  );
  // Safari adds a small EXIF block to canvas JPEGs — cut everything, the canvas is sRGB anyway
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    const m = bytes[i + 1];
    if (m === 0xda) {
      parts.push(bytes.subarray(i));
      break;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (!(m >= 0xe0 && m <= 0xef) && m !== 0xfe) parts.push(bytes.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return { blob: new Blob(parts as BlobPart[], { type: 'image/jpeg' }), ext: 'jpg', type: 'image/jpeg', kind: 'image' };
}

function ascii(b: Uint8Array, at: number, n: number) {
  let s = '';
  for (let k = 0; k < n && at + k < b.length; k++) s += String.fromCharCode(b[at + k]);
  return s;
}

// =============================================================================================
// videos (ISO BMFF: MP4 / MOV)
// =============================================================================================

interface TopBox {
  type: string;
  start: number;
  size: number;
}

async function topBoxes(file: File): Promise<TopBox[]> {
  const out: TopBox[] = [];
  let pos = 0;
  while (pos + 8 <= file.size) {
    const h = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
    let size = h.getUint32(0);
    const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    if (size === 1) size = Number(h.getBigUint64(8));
    else if (size === 0) size = file.size - pos;
    if (size < 8 || pos + size > file.size) throw new Error('файл видео повреждён или недокачан');
    out.push({ type, start: pos, size });
    pos += size;
  }
  return out;
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
const DROP_IN_MOOV = new Set(['udta', 'meta', 'uuid', 'free', 'skip', 'wide', 'tref', 'load', 'imap']);

interface Child {
  type: string;
  start: number; // absolute in the buffer
  size: number;
  hdr: number;
}

function children(dv: DataView, start: number, end: number): Child[] {
  const out: Child[] = [];
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p);
    let hdr = 8;
    const type = String.fromCharCode(dv.getUint8(p + 4), dv.getUint8(p + 5), dv.getUint8(p + 6), dv.getUint8(p + 7));
    if (size === 1) {
      size = Number(dv.getBigUint64(p + 8));
      hdr = 16;
    } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    out.push({ type, start: p, size, hdr });
    p += size;
  }
  return out;
}

const find = (dv: DataView, box: Child, type: string) =>
  children(dv, box.start + box.hdr, box.start + box.size).find((c) => c.type === type);

/** handler type of a trak (mdia/hdlr): 'vide', 'soun', 'meta', 'tmcd' … */
function handlerOf(dv: DataView, trak: Child): string {
  const mdia = find(dv, trak, 'mdia');
  const hdlr = mdia && find(dv, mdia, 'hdlr');
  if (!hdlr) return '';
  const p = hdlr.start + hdlr.hdr + 8;
  return String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
}

/** Byte ranges (absolute file offsets) of every sample of a trak. */
function sampleRanges(dv: DataView, trak: Child): [number, number][] {
  const mdia = find(dv, trak, 'mdia');
  const minf = mdia && find(dv, mdia, 'minf');
  const stbl = minf && find(dv, minf, 'stbl');
  if (!stbl) return [];
  const stco = find(dv, stbl, 'stco') ?? find(dv, stbl, 'co64');
  const stsc = find(dv, stbl, 'stsc');
  const stsz = find(dv, stbl, 'stsz');
  if (!stco || !stsc || !stsz) return [];
  const co64 = stco.type === 'co64';
  const cp = stco.start + stco.hdr + 4;
  const nChunks = dv.getUint32(cp);
  const offs: number[] = [];
  for (let k = 0; k < nChunks; k++) offs.push(co64 ? Number(dv.getBigUint64(cp + 4 + k * 8)) : dv.getUint32(cp + 4 + k * 4));
  const sp = stsc.start + stsc.hdr + 4;
  const nS = dv.getUint32(sp);
  const runs: { first: number; per: number }[] = [];
  for (let k = 0; k < nS; k++) runs.push({ first: dv.getUint32(sp + 4 + k * 12), per: dv.getUint32(sp + 8 + k * 12) });
  const zp = stsz.start + stsz.hdr + 4;
  const fixed = dv.getUint32(zp);
  const count = dv.getUint32(zp + 4);
  const sizeOf = (i: number) => (fixed ? fixed : i < count ? dv.getUint32(zp + 8 + i * 4) : 0);
  const out: [number, number][] = [];
  let s = 0;
  for (let c = 0; c < nChunks; c++) {
    let per = 0;
    for (const r of runs) if (r.first <= c + 1) per = r.per;
    let len = 0;
    for (let k = 0; k < per; k++) len += sizeOf(s++);
    if (len > 0) out.push([offs[c], offs[c] + len]);
  }
  return out;
}

interface OffsetTable {
  at: number; // position of the entry count in the new moov bytes
  count: number;
  is64: boolean;
}

/** New moov bytes without metadata; chunk-offset tables are recorded for patching. */
function rebuildMoov(moov: Uint8Array, dropped: [number, number][]): { bytes: Uint8Array; tables: OffsetTable[] } {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const tables: OffsetTable[] = [];
  const chunks: Uint8Array[] = [];
  let len = 0;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    len += b.length;
  };

  const zeroTimes = (b: Child) => {
    const copy = moov.slice(b.start, b.start + b.size);
    const v = copy[b.hdr];
    copy.fill(0, b.hdr + 4, b.hdr + 4 + (v === 1 ? 16 : 8));
    push(copy);
  };

  const walk = (box: Child) => {
    if (CONTAINERS.has(box.type)) {
      const headerAt = len;
      const head = new Uint8Array(8);
      head.set(moov.subarray(box.start + 4, box.start + 8), 4);
      push(head);
      for (const c of children(dv, box.start + box.hdr, box.start + box.size)) {
        if (DROP_IN_MOOV.has(c.type)) continue;
        if (c.type === 'trak') {
          const h = handlerOf(dv, c);
          if (h !== 'vide' && h !== 'soun') {
            dropped.push(...sampleRanges(dv, c));
            continue;
          }
        }
        walk(c);
      }
      new DataView(head.buffer).setUint32(0, len - headerAt);
      return;
    }
    if (box.type === 'mvhd' || box.type === 'tkhd' || box.type === 'mdhd') return zeroTimes(box);
    if (box.type === 'hdlr') {
      // the handler name may carry anything (app, editor) — keep the fields, empty name
      const head = box.hdr + 24;
      if (box.size > head) {
        const copy = new Uint8Array(head + 1);
        copy.set(moov.subarray(box.start, box.start + head));
        new DataView(copy.buffer).setUint32(0, copy.length);
        return push(copy);
      }
    }
    if (box.type === 'stsd') {
      // vendor code of every sample entry ('appl' on iPhone, 'FFMP' …) → zeros
      const copy = moov.slice(box.start, box.start + box.size);
      const cdv = new DataView(copy.buffer);
      let p = box.hdr + 8;
      for (let k = 0, n = cdv.getUint32(box.hdr + 4); k < n && p + 24 <= copy.length; k++) {
        const sz = cdv.getUint32(p);
        if (sz < 24) break;
        copy.fill(0, p + 20, p + 24);
        p += sz;
      }
      return push(copy);
    }
    if (box.type === 'stco' || box.type === 'co64') {
      tables.push({ at: len + box.hdr + 4, count: dv.getUint32(box.start + box.hdr + 4), is64: box.type === 'co64' });
    }
    push(moov.slice(box.start, box.start + box.size));
  };

  const root = children(dv, 0, moov.length)[0];
  walk(root);
  const bytes = new Uint8Array(len);
  let p = 0;
  for (const c of chunks) {
    bytes.set(c, p);
    p += c.length;
  }
  return { bytes, tables };
}

async function cleanVideo(file: File): Promise<CleanResult> {
  const boxes = await topBoxes(file);
  if (boxes.some((b) => b.type === 'moof')) throw new Error(`${file.name}: фрагментированное видео не поддерживается — пересохрани его`);
  const moovBox = boxes.find((b) => b.type === 'moov');
  const ftyp = boxes.find((b) => b.type === 'ftyp');
  if (!moovBox) throw new Error(`${file.name}: не похоже на MP4 / MOV`);
  const isMov = ftyp ? (await file.slice(ftyp.start + 8, ftyp.start + 12).text()) === 'qt  ' : /\.(mov|qt)$/i.test(file.name);

  const moov = new Uint8Array(await file.slice(moovBox.start, moovBox.start + moovBox.size).arrayBuffer());
  if (moov.length >= 16 && new DataView(moov.buffer).getUint32(0) === 1) throw new Error(`${file.name}: слишком большой заголовок видео`);
  const dropped: [number, number][] = [];
  const { bytes, tables } = rebuildMoov(moov, dropped);

  // new layout: ftyp, moov, mdat… in the original order
  const kept = boxes.filter((b) => b.type === 'ftyp' || b.type === 'moov' || b.type === 'mdat');
  const shift = new Map<TopBox, number>();
  let pos = 0;
  for (const b of kept) {
    shift.set(b, pos - b.start);
    pos += b.type === 'moov' ? bytes.length : b.size;
  }
  const mdats = kept.filter((b) => b.type === 'mdat');
  const dvn = new DataView(bytes.buffer);
  for (const t of tables) {
    for (let k = 0; k < t.count; k++) {
      const at = t.at + 4 + k * (t.is64 ? 8 : 4);
      const v = t.is64 ? Number(dvn.getBigUint64(at)) : dvn.getUint32(at);
      const m = mdats.find((b) => v >= b.start && v < b.start + b.size);
      if (!m) continue;
      const nv = v + (shift.get(m) ?? 0);
      if (t.is64) dvn.setBigUint64(at, BigInt(nv));
      else dvn.setUint32(at, nv);
    }
  }

  const parts: BlobPart[] = [];
  const zeros = dropped.sort((a, b) => a[0] - b[0]);
  for (const b of kept) {
    if (b.type === 'moov') {
      parts.push(bytes as BlobPart);
      continue;
    }
    let p = b.start;
    const end = b.start + b.size;
    if (b.type === 'mdat') {
      for (const [z0, z1] of zeros) {
        const a = Math.max(z0, p), e = Math.min(z1, end);
        if (e <= a) continue;
        if (a > p) parts.push(file.slice(p, a));
        parts.push(new Uint8Array(e - a));
        p = e;
      }
    }
    if (end > p) parts.push(file.slice(p, end));
  }
  const type = isMov ? 'video/quicktime' : 'video/mp4';
  return { blob: new Blob(parts, { type }), ext: isMov ? 'mov' : 'mp4', type, kind: 'video' };
}
