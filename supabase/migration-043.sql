-- SamSpy — migration 043: «План» — accounts AI0103, AI0203, AI0301 and «Рекомендованная музыка» (2026-12-29)
alter table account_posts drop constraint if exists account_posts_account_check;
alter table account_posts add constraint account_posts_account_check
  check (account in ('ai0101', 'ai0102', 'ai0103', 'ai0201', 'ai0202', 'ai0203', 'ai0301'));
-- one or more recommended tracks («Artist — Title»), sent by the model with the post
alter table account_posts add column if not exists music text[] not null default '{}';
