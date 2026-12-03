CREATE TABLE IF NOT EXISTS mod_notes.counters (name text PRIMARY KEY, n bigint NOT NULL DEFAULT 0);
INSERT INTO mod_notes.counters(name) VALUES ('cron'), ('events') ON CONFLICT DO NOTHING;
