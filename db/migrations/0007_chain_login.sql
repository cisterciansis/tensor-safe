-- Browser-secret commitment separates public chain evidence from session possession.
CREATE TABLE chain_login_challenges (
  nonce TEXT PRIMARY KEY NOT NULL,
  address TEXT NOT NULL,
  remark TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  expires INTEGER NOT NULL,
  claim TEXT
);
CREATE INDEX chain_login_expiry ON chain_login_challenges(expires);
