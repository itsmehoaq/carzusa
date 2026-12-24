const assert = require("node:assert/strict");
const { test } = require("node:test");
const embedFixer = require("../events/embedFixer");
const { mockDb } = require("./helpers/embedDb");

function setEnv(t, key, value) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function setup(t, result, content = "https://x.com/author/status/123") {
  setEnv(t, "DEV_MODE", "false");
  setEnv(t, "OWNER", "owner");
  const query = mockDb(t, { repost: result });
  const edit = t.mock.fn(async () => {});
  // Avoid waiting ten seconds for the translation tip's cleanup.
  t.mock.method(global, "setTimeout", () => 0);
  const message = {
    id: "message", content, guild: { id: "guild" }, channel: { id: "channel" },
    author: { id: "user", bot: false }, suppressEmbeds: t.mock.fn(async () => {}),
    reply: t.mock.fn(async () => ({ edit })),
  };
  const repostQueries = () => query.mock.calls.filter((call) => call.arguments[0].includes("twitter_reposts"));
  return { message, repostQueries };
}

function duplicate(overrides = {}) {
  return { rows: [{ id: "1", count: 3, is_first_post: false, first_user_id: "first",
    first_channel_id: "original-channel", first_message_id: "original-message", ...overrides }], error: null };
}

test("first post uses the atomic upsert and sends the fixed link", async (t) => {
  const { message, repostQueries } = setup(t, { rows: [{ count: 1, is_first_post: true }], error: null });
  await embedFixer.execute(message);
  const [sql, params] = repostQueries()[0].arguments;
  assert.match(sql, /ON CONFLICT \(guild_id, tweet_key\)/);
  assert.match(sql, /count = twitter_reposts.count \+ 1/);
  assert.deepEqual(params, ["guild", "author/status/123", "user", "channel", "message"]);
  assert.equal(repostQueries().length, 1);
  assert.match(message.reply.mock.calls[0].arguments[0].content, /^\[Tweet ▸ @author\]\(https:\/\/fixvx.com\/author\/status\/123\)/);
});

test("duplicate uses the returned count and original author and message", async (t) => {
  const { message, repostQueries } = setup(t, duplicate());
  await embedFixer.execute(message);
  assert.equal(repostQueries().length, 1);
  assert.equal(message.reply.mock.callCount(), 1);
  const reply = message.reply.mock.calls[0].arguments[0];
  const embed = reply.embeds[0].toJSON();
  assert.equal(embed.description, "Repost count: **3**");
  assert.equal(embed.fields[0].value, "<@first>");
  assert.match(embed.fields[1].value, /https:\/\/discord.com\/channels\/guild\/original-channel\/original-message/);
});

test("DB failure sends a fixed link instead of losing the reply", async (t) => {
  const { message } = setup(t, { rows: [], error: new Error("Query read timeout") });
  t.mock.method(console, "error", () => {});
  await embedFixer.execute(message);
  assert.match(message.reply.mock.calls[0].arguments[0].content, /fixvx.com/);
});

test("owner duplicate still increments once and sends a fixed link", async (t) => {
  const { message, repostQueries } = setup(t, duplicate());
  message.author.id = "owner";
  await embedFixer.execute(message);
  assert.equal(repostQueries().length, 1);
  assert.match(message.reply.mock.calls[0].arguments[0].content, /fixvx.com/);
});

test("duplicate without original message IDs omits the jump link", async (t) => {
  const { message } = setup(t, duplicate({ first_channel_id: null, first_message_id: null }));
  await embedFixer.execute(message);
  assert.equal(message.reply.mock.calls[0].arguments[0].embeds[0].toJSON().fields.length, 1);
});

test("media-specific and development links bypass repost tracking; translations survive", async (t) => {
  const { message, repostQueries } = setup(t, null, "https://x.com/author/status/123/photo/1");
  await embedFixer.execute(message);
  setEnv(t, "DEV_MODE", "true");
  message.content = "https://x.com/author/status/123/en";
  await embedFixer.execute(message);
  assert.equal(repostQueries().length, 0);
  assert.match(message.reply.mock.calls[1].arguments[0].content, /status\/123\/en/);
});

test("already-fixed hosts are rewritten to the configured service", async (t) => {
  const { message, repostQueries } = setup(t, { rows: [{ count: 1, is_first_post: true }], error: null },
    "https://fxtwitter.com/author/status/123?s=20");
  await embedFixer.execute(message);
  assert.deepEqual(repostQueries()[0].arguments[1].slice(0, 2), ["guild", "author/status/123"]);
  assert.match(message.reply.mock.calls[0].arguments[0].content, /\(https:\/\/fixvx.com\/author\/status\/123\)/);
});

test("spoilered links stay spoilered", async (t) => {
  const { message } = setup(t, { rows: [{ count: 1, is_first_post: true }], error: null },
    "||https://x.com/author/status/123||");
  await embedFixer.execute(message);
  assert.match(message.reply.mock.calls[0].arguments[0].content, /^\|\|\[Tweet ▸ @author\]\([^)]+\)\|\|/);
});

test("bot, DM, opted-out and unrelated messages do not query or reply", async (t) => {
  const { message, repostQueries } = setup(t, null);
  for (const override of [{ author: { bot: true } }, { guild: null },
    { content: "$https://x.com/author/status/123" }, { content: "<https://x.com/author/status/123>" },
    { content: "hello" }]) {
    await embedFixer.execute({ ...message, ...override });
  }
  assert.equal(repostQueries().length, 0);
  assert.equal(message.reply.mock.callCount(), 0);
});
