-- 1.3.0: notes about a line (tab "Notes" in the line's edit window, button on the Lines list)
CREATE TABLE IF NOT EXISTS mod_notes.line_notes (
  id bigserial PRIMARY KEY,
  line_id bigint NOT NULL,
  text text NOT NULL,
  author text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS line_notes_line_idx ON mod_notes.line_notes(line_id);
