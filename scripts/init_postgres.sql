-- Run only against the carzusa database, after creating carzusa_app as its owner.
\set ON_ERROR_STOP on
SELECT current_database() = 'carzusa' AS is_carzusa \gset
\if :is_carzusa
BEGIN;
CREATE TABLE IF NOT EXISTS twitter_reposts (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL,
  tweet_key TEXT NOT NULL,
  first_user_id VARCHAR(32) NOT NULL,
  first_channel_id VARCHAR(32),
  first_message_id VARCHAR(32),
  count INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_twitter_reposts_guild_tweet UNIQUE (guild_id, tweet_key)
);
CREATE TABLE IF NOT EXISTS embed_guild_settings (
  guild_id VARCHAR(32) PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS embed_user_settings (
  user_id VARCHAR(32) PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS embed_ignored_users (
  user_id VARCHAR(32) PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS embed_fixed_messages (
  message_id VARCHAR(32) PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL,
  channel_id VARCHAR(32) NOT NULL,
  author_id VARCHAR(32) NOT NULL,
  send_type VARCHAR(16) NOT NULL,
  fixes JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_embed_fixed_messages_created ON embed_fixed_messages (created_at);
ALTER TABLE embed_guild_settings OWNER TO carzusa_app;
ALTER TABLE embed_user_settings OWNER TO carzusa_app;
ALTER TABLE embed_ignored_users OWNER TO carzusa_app;
ALTER TABLE embed_fixed_messages OWNER TO carzusa_app;
ALTER TABLE twitter_reposts OWNER TO carzusa_app;
ALTER SEQUENCE twitter_reposts_id_seq OWNER TO carzusa_app;
CREATE INDEX IF NOT EXISTS idx_twitter_reposts_lookup ON twitter_reposts (guild_id, tweet_key);
COMMIT;
\else
\echo 'Refusing to initialize a database other than carzusa'
\quit 1
\endif
