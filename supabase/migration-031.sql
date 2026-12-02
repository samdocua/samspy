-- SamSpy — migration 031: a random famous place for the post location (2026-12-03)
-- slide_shares.location: {account, name, address} picked from the account's city list
-- (lib/locations.ts: i0001 New York, i0002 Washington) when the sending is made for an account;
-- the phone page shows it with copy buttons, the Telegram bot sends it.
alter table slide_shares add column if not exists location jsonb;
