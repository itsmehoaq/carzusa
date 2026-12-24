// In-memory stand-in for the embed fixer's database queries.
const db = require("../../utils/db");
const store = require("../../utils/embed/store");

function mockDb(t, { guild = {}, user = {}, ignored = false, repost = null } = {}) {
  store.clearCache();
  t.after(() => store.clearCache());
  return t.mock.method(db, "query", async (sql) => {
    if (sql.includes("twitter_reposts")) return repost || { rows: [], error: null };
    let rows = [];
    if (sql.includes("SELECT data FROM embed_guild_settings")) rows = [{ data: guild }];
    else if (sql.includes("SELECT data FROM embed_user_settings")) rows = [{ data: user }];
    else if (sql.includes("SELECT 1 FROM embed_ignored_users") && ignored) rows = [{}];
    return { rows, rowCount: rows.length, error: null };
  });
}

module.exports = { mockDb };
