CREATE SCHEMA IF NOT EXISTS mod_notes;
CREATE TABLE IF NOT EXISTS mod_notes.notes (
  id bigserial PRIMARY KEY,
  text text NOT NULL,
  author text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
