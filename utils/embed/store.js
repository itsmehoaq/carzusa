// Settings and fixed-message records for the embed fixer, kept in PostgreSQL.
// Reads fail open to defaults (which never delete anything); writes throw.
const db = require("../db");
const { DOMAINS } = require("../embedFixer");

const CACHE_TTL = 60_000;
const CACHE_LIMIT = 5000;
const FIXED_MESSAGE_RETENTION_DAYS = 90;
const FIX_MODES = ["delete_and_resend", "reply", "resend"];
const MAX_PROXY_TAGS = 25;
const MAX_SECONDS = 3600;

const GUILD_DEFAULTS = Object.freeze({
  lang: null,
  fix_methods: {},
  disabled_domains: [],
  enabled_domains: [],
  disable_fix_channels: [],
  enable_fix_channels: [],
  extract_media_channels: [],
  disable_extract_media_domains: [],
  disable_image_spoilers: [],
  show_post_content_channels: [],
  whitelist_role_ids: [],
  funnel_target_channel: null,
  disable_webhook_reply: false,
  disable_delete_reaction: false,
  delete_msg_emoji: "❌",
  bot_visibility: false,
  translate_target_lang: null,
  show_original_link_btn: true,
  // Upstream defaults to delete_and_resend; Carzusa keeps messages unless an admin opts in.
  fix_mode: "reply",
  remove_delete_reaction_after: null,
  remove_rotate_reaction_after: null,
  rotate_fix_reaction: false,
  disable_embed_suppression: false,
  hide_webhook_suffix: false,
});

const USER_DEFAULTS = Object.freeze({
  notify_on_react: false,
  lang: null,
  fix_mode: null,
  proxy_tags: [],
});

const isSnowflake = (value) => typeof value === "string" && /^\d{15,21}$/.test(value);
const isShortString = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;
const unique = (values) => [...new Set(values)];
const snowflakeList = (value) => unique((Array.isArray(value) ? value : []).map(String).filter(isSnowflake)).slice(0, 500);
const domainList = (value) => {
  const known = new Set(DOMAINS.map((domain) => domain.id));
  return unique((Array.isArray(value) ? value : []).map(Number).filter((id) => known.has(id)));
};
const seconds = (value) => (Number.isInteger(value) && value >= 1 && value <= MAX_SECONDS ? value : null);

const cleanFixMethods = (value) => {
  const result = {};
  for (const [domainId, methodId] of Object.entries(value || {})) {
    const domain = DOMAINS.find((item) => item.id === Number(domainId));
    if (domain?.fixMethods.some((method) => method.id === Number(methodId))) result[domain.id] = Number(methodId);
  }
  return result;
};

const GUILD_CLEANERS = {
  lang: (v) => (isShortString(v, 10) ? v : null),
  fix_methods: cleanFixMethods,
  disabled_domains: domainList,
  enabled_domains: domainList,
  disable_fix_channels: snowflakeList,
  enable_fix_channels: snowflakeList,
  extract_media_channels: snowflakeList,
  disable_extract_media_domains: domainList,
  disable_image_spoilers: snowflakeList,
  show_post_content_channels: snowflakeList,
  whitelist_role_ids: snowflakeList,
  funnel_target_channel: (v) => (isSnowflake(String(v)) ? String(v) : null),
  delete_msg_emoji: (v) => (isShortString(v, 100) ? v : "❌"),
  translate_target_lang: (v) => (typeof v === "string" && /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(v) ? v : null),
  fix_mode: (v) => (FIX_MODES.includes(v) ? v : "reply"),
  remove_delete_reaction_after: seconds,
  remove_rotate_reaction_after: seconds,
};

const USER_CLEANERS = {
  lang: GUILD_CLEANERS.lang,
  fix_mode: (v) => (FIX_MODES.includes(v) ? v : null),
  proxy_tags: (v) => (Array.isArray(v) ? v : [])
    .filter((tag) => tag && typeof tag.prefix === "string" && typeof tag.suffix === "string" && (tag.prefix || tag.suffix))
    .map((tag) => ({ prefix: tag.prefix.slice(0, 100), suffix: tag.suffix.slice(0, 100) }))
    .slice(0, MAX_PROXY_TAGS),
};

/** Keep known keys only, each with a valid value. */
function sanitize(raw, defaults, cleaners) {
  const result = structuredClone(defaults);
  for (const key of Object.keys(defaults)) {
    if (!raw || raw[key] === undefined) continue;
    if (cleaners[key]) result[key] = cleaners[key](raw[key]);
    else if (typeof raw[key] === "boolean") result[key] = raw[key];
  }
  return result;
}

const sanitizeGuild = (raw) => sanitize(raw, GUILD_DEFAULTS, GUILD_CLEANERS);
const sanitizeUser = (raw) => sanitize(raw, USER_DEFAULTS, USER_CLEANERS);

const cache = new Map();
function remember(key, value, ttl = CACHE_TTL) {
  cache.delete(key);
  cache.set(key, { value, expires: Date.now() + ttl });
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
}
function recall(key) {
  const entry = cache.get(key);
  if (entry && entry.expires > Date.now()) return entry;
  cache.delete(key);
  return null;
}

function logReadError(error) {
  if (db.isConfigured() && !error.skipped) console.error("[EmbedFixer] Database read failed:", error.message);
}

// An unreachable database costs a full timeout per query, so stop asking for a while.
const RETRY_AFTER = 30_000;
let unreachableUntil = 0;
async function tryQuery(sql, params) {
  if (Date.now() < unreachableUntil) {
    return { rows: [], rowCount: 0, error: Object.assign(new Error("Database unreachable"), { skipped: true }) };
  }
  const result = await db.query(sql, params);
  // PostgreSQL errors carry a five-character SQLSTATE; anything else never got an answer.
  if (result.error && db.isConfigured() && !/^[0-9A-Z]{5}$/.test(result.error.code || "")) {
    unreachableUntil = Date.now() + RETRY_AFTER;
  }
  return result;
}

async function write(sql, params) {
  const result = await db.query(sql, params);
  if (result.error) throw result.error;
  return result;
}

async function readSettings(kind, table, idColumn, id, clean) {
  const key = `${kind}:${id}`;
  const hit = recall(key);
  if (hit) return structuredClone(hit.value);
  const { rows, error } = await tryQuery(`SELECT data FROM ${table} WHERE ${idColumn} = $1`, [id]);
  if (error) {
    logReadError(error);
    return clean(null);
  }
  const settings = clean(rows[0]?.data);
  remember(key, settings);
  return structuredClone(settings);
}

/** Merge a patch into the stored JSON in one statement, so separate settings don't clobber each other. */
async function patchSettings(kind, table, idColumn, id, patch) {
  await write(
    `INSERT INTO ${table} (${idColumn}, data) VALUES ($1, $2::jsonb)
     ON CONFLICT (${idColumn}) DO UPDATE SET data = ${table}.data || EXCLUDED.data, updated_at = NOW()`,
    [id, JSON.stringify(patch)],
  );
  cache.delete(`${kind}:${id}`);
}

const fixedMemory = new Map();
function rememberFixed(record) {
  fixedMemory.set(record.messageId, record);
  if (fixedMemory.size > CACHE_LIMIT) fixedMemory.delete(fixedMemory.keys().next().value);
}

const store = {
  getGuildSettings: (guildId) =>
    readSettings("guild", "embed_guild_settings", "guild_id", guildId, sanitizeGuild),
  updateGuildSettings: (guildId, patch) =>
    patchSettings("guild", "embed_guild_settings", "guild_id", guildId, patch),
  async resetGuildSettings(guildId) {
    await write("DELETE FROM embed_guild_settings WHERE guild_id = $1", [guildId]);
    cache.delete(`guild:${guildId}`);
  },
  getUserSettings: (userId) =>
    readSettings("user", "embed_user_settings", "user_id", userId, sanitizeUser),
  updateUserSettings: (userId, patch) =>
    patchSettings("user", "embed_user_settings", "user_id", userId, patch),

  async isIgnored(userId) {
    const hit = recall(`ignore:${userId}`);
    if (hit) return hit.value;
    const { rows, error } = await tryQuery("SELECT 1 FROM embed_ignored_users WHERE user_id = $1", [userId]);
    if (error) {
      logReadError(error);
      return false;
    }
    remember(`ignore:${userId}`, rows.length > 0);
    return rows.length > 0;
  },
  async toggleIgnore(userId) {
    const removed = await write("DELETE FROM embed_ignored_users WHERE user_id = $1", [userId]);
    const ignored = !removed.rowCount;
    if (ignored) {
      await write("INSERT INTO embed_ignored_users (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    }
    cache.delete(`ignore:${userId}`);
    return ignored;
  },

  async saveFixed(record) {
    rememberFixed(record);
    const { error } = await tryQuery(
      `INSERT INTO embed_fixed_messages (message_id, guild_id, channel_id, author_id, send_type, fixes)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (message_id) DO UPDATE SET fixes = EXCLUDED.fixes`,
      [record.messageId, record.guildId, record.channelId, record.authorId, record.sendType,
        JSON.stringify(record.fixes || [])],
    );
    if (error) logReadError(error);
  },
  async getFixed(messageId) {
    if (fixedMemory.has(messageId)) return fixedMemory.get(messageId);
    const { rows, error } = await tryQuery(
      `SELECT message_id, guild_id, channel_id, author_id, send_type, fixes
       FROM embed_fixed_messages WHERE message_id = $1`,
      [messageId],
    );
    if (error) logReadError(error);
    const row = rows[0];
    if (!row) return null;
    const record = {
      messageId: row.message_id, guildId: row.guild_id, channelId: row.channel_id,
      authorId: row.author_id, sendType: row.send_type, fixes: row.fixes || [],
    };
    rememberFixed(record);
    return record;
  },
  async deleteFixed(messageIds) {
    for (const id of messageIds) fixedMemory.delete(id);
    if (!db.isConfigured()) return;
    const { error } = await tryQuery("DELETE FROM embed_fixed_messages WHERE message_id = ANY($1)", [messageIds]);
    if (error) logReadError(error);
  },
  async purgeFixed() {
    if (!db.isConfigured()) return;
    const { error } = await db.query(
      "DELETE FROM embed_fixed_messages WHERE created_at < NOW() - make_interval(days => $1)",
      [FIXED_MESSAGE_RETENTION_DAYS],
    );
    if (error) logReadError(error);
  },

  clearCache() {
    cache.clear();
    fixedMemory.clear();
    unreachableUntil = 0;
  },
};

module.exports = {
  ...store,
  GUILD_DEFAULTS,
  USER_DEFAULTS,
  FIX_MODES,
  MAX_PROXY_TAGS,
  MAX_SECONDS,
  sanitizeGuild,
  sanitizeUser,
};
