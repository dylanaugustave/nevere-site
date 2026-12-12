CREATE TABLE IF NOT EXISTS contact_submissions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  message TEXT NOT NULL,
  beat TEXT,
  client_key TEXT NOT NULL,
  notification_status TEXT NOT NULL CHECK (notification_status IN ('disabled', 'pending', 'accepted', 'failed'))
) STRICT;

CREATE INDEX IF NOT EXISTS contact_created ON contact_submissions (created_at);
CREATE INDEX IF NOT EXISTS contact_client_created ON contact_submissions (client_key, created_at);
CREATE INDEX IF NOT EXISTS contact_email_created ON contact_submissions (email, created_at);

CREATE TABLE IF NOT EXISTS download_events (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  beat TEXT NOT NULL,
  client_key TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS download_created ON download_events (created_at);
CREATE INDEX IF NOT EXISTS download_client_created ON download_events (client_key, created_at);
