// SamSpy — «Персонаж»: the 11 angles of an AI character card (shared: browser + server)
//
// File names like «01_profile_left.jpg», «glasses_04_threequarter_right.png» or
// «AI0202/no_glasses/10_low_angle_chin.jpg» give the frame id (the two digits before «_») and the
// expected angle (table below, from the «Insta Hooks» persona card, section 3). Directions are
// relative to the IMAGE, not to the person. Frame 03 (front) is the master reference of its variant;
// «front_<variant>.jpg» without a number counts as 03 too.
// Variant: «no_glasses» / «noglasses» / «без очков» → no_glasses; «glasses» / «очки» → glasses;
// otherwise no_glasses.
//
// Version history:
//   v0.1.0 (2026-12-14) — initial.

export const PERSONA_ANGLES: Record<string, { file: string; expected: string }> = {
  '01': { file: '01_profile_left', expected: 'strict side profile (~90°), nose pointing to the LEFT edge of the image' },
  '02': { file: '02_threequarter_left', expected: 'three-quarter view (~45°), nose pointing to the RIGHT edge of the image, both eyes visible' },
  '03': { file: '03_front', expected: 'front view, facing the camera (master reference)' },
  '04': { file: '04_threequarter_right', expected: 'three-quarter view (~45°), nose pointing to the LEFT edge of the image, both eyes visible' },
  '05': { file: '05_profile_right', expected: 'strict side profile (~90°), nose pointing to the RIGHT edge of the image' },
  '06': { file: '06_look_up', expected: 'facing the camera with chin raised, looking up; no extra head turn' },
  '07': { file: '07_look_down', expected: 'head tilted down, eyes looking into the camera (selfie from above)' },
  '08': { file: '08_closeup_front', expected: 'tight close-up of the face only, from top of the head to the chin, no shoulders' },
  '09': { file: '09_slight_turn_smile', expected: 'head turned ~20°, soft visible closed-lip smile' },
  '10': {
    file: '10_low_angle_chin',
    expected: 'extreme low angle from chest level: underside of the chin, jaw and neck clearly visible; eyes looking past the camera',
  },
  '11': { file: '11_low_angle_chin_eyes_to_camera', expected: 'same extreme low angle as 10, but eyes looking straight into the lens' },
};

export const REFERENCE_ID = '03';

export function variantOf(name: string): string {
  const n = name.toLowerCase();
  if (/no[_\s-]?glasses|без[_\s-]?очк/.test(n)) return 'no_glasses';
  if (/glasses|очк/.test(n)) return 'glasses';
  return 'no_glasses';
}

/** id + expected angle + variant from a file name (or path); id '' when it has no «NN_». */
export function parseFrameName(name: string): { id: string; expected: string; variant: string } {
  const base = name.split('/').pop() ?? name;
  const m = base.match(/(?:^|[^\d])(\d{2})_/);
  // «front_glasses.jpg» / «front_no_glasses.png» (no number) is the reference of its variant
  const id = m && PERSONA_ANGLES[m[1]] ? m[1] : /(^|[^a-z])front([^a-z]|$)/i.test(base) ? REFERENCE_ID : '';
  return { id, expected: id ? PERSONA_ANGLES[id].expected : '', variant: variantOf(name) };
}
