-- Existing cookies are classical and must pass the same live check as new ones.
ALTER TABLE sessions ADD COLUMN credential text NOT NULL DEFAULT 'classical';
ALTER TABLE sessions ADD COLUMN authority text NOT NULL DEFAULT 'classical';
