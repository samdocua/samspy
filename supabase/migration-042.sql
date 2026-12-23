-- SamSpy — migration 042: «По конкурентам» — near-repeat texts (2026-12-23)
-- text_norm: the reel's own normalised text on screen. screen_norm becomes the key of its group of
-- variants: texts ≥ 80 % alike (letter trigrams) share the key of the earliest one (lib/track.ts).
-- The existing rows are regrouped once by a script (key, dup_of) after this migration.
alter table track_reels add column if not exists text_norm text;
update track_reels set text_norm = screen_norm where text_norm is null and screen_norm is not null;
