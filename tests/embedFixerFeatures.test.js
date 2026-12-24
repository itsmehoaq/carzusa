const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const embedFixerEvent = require("../events/embedFixer");
const delivery = require("../utils/embed/delivery");
const pipeline = require("../utils/embed/pipeline");
const reactions = require("../utils/embed/reactions");
const store = require("../utils/embed/store");
const fetcher = require("../utils/embed/fetchInfo");
const downloader = require("../utils/embed/download");
const ui = require("../utils/embed/settingsUi");
const { LANGS } = require("../utils/embed/i18n");
const { exportSettings } = require("../commands/export");
const { parseSettings } = require("../commands/import");
const { DomainId } = require("../utils/embedFixer");
const { mockDb } = require("./helpers/embedDb");

const LINK = "https://vm.tiktok.com/ZMabc/";

function setupChannelMessage(t, { content = LINK, id = "message" } = {}) {
  const log = [];
  const me = { id: "bot", username: "Carzusa", displayAvatarURL: () => "https://example.com/bot.png" };
  const sent = (name) => ({ id: name, channelId: "channel", react: t.mock.fn(async () => ({})) });
  const webhook = {
    id: "webhook", token: "token", owner: { id: "bot" },
    send: t.mock.fn(async () => { log.push("send"); return sent("resent"); }),
  };
  const channel = {
    id: "channel",
    client: { user: me },
    permissionsFor: () => ({ has: () => true }),
    fetchWebhooks: async () => [webhook],
    send: t.mock.fn(async () => sent("sent")),
  };
  const message = {
    id, content, channel,
    client: { user: me },
    guild: { id: "guild", premiumTier: 0, members: { me } },
    author: { id: "user", bot: false, username: "someone", displayName: "Discord Fan", displayAvatarURL: () => "https://example.com/a.png" },
    attachments: new Map(),
    stickers: new Map(),
    delete: t.mock.fn(async () => { log.push("delete"); }),
    suppressEmbeds: t.mock.fn(async () => {}),
    reply: t.mock.fn(async () => sent("reply")),
  };
  return { message, webhook, log };
}

const resend = { fix_mode: "delete_and_resend" };

test("delete_and_resend sends through the webhook before deleting the original", async (t) => {
  mockDb(t, { guild: resend });
  const { message, webhook, log } = setupChannelMessage(t);
  await embedFixerEvent.execute(message);

  assert.deepEqual(log, ["send", "delete"]);
  assert.equal(message.reply.mock.callCount(), 0);
  const payload = webhook.send.mock.calls[0].arguments[0];
  assert.equal(payload.content, "https://tnktok.com/ZMabc/");
  assert.equal(payload.username, "Discorɗ Fan (Carzusa)");
  assert.deepEqual(payload.allowedMentions, { parse: [], repliedUser: false });
  const record = await store.getFixed("resent");
  assert.equal(record.authorId, "user");
  assert.equal(record.sendType, "webhook");
});

test("a failed webhook send never deletes the original", async (t) => {
  mockDb(t, { guild: resend });
  t.mock.method(console, "error", () => {});
  const { message, webhook } = setupChannelMessage(t);
  webhook.send.mock.mockImplementation(async () => { throw new Error("Unknown Webhook"); });
  await embedFixerEvent.execute(message);
  assert.equal(message.delete.mock.callCount(), 0);
});

test("messages that would lose content are replied to instead of replaced", async (t) => {
  mockDb(t, { guild: resend });
  const cases = [
    { stickers: new Map([["1", {}]]) },
    { poll: {} },
    { hasThread: true },
    { pinned: true },
    { attachments: new Map([["1", { size: 20 * 1024 * 1024 }]]) },
  ];
  for (const override of cases) {
    const { message } = setupChannelMessage(t);
    await embedFixerEvent.execute(Object.assign(message, override));
    assert.equal(message.delete.mock.callCount(), 0);
    assert.equal(message.reply.mock.callCount(), 1);
  }
});

test("a repost warning keeps the message it points at", async (t) => {
  const repost = { rows: [{ count: 2, is_first_post: false, first_user_id: "first" }], error: null };
  mockDb(t, { guild: resend, repost });
  const { message, webhook } = setupChannelMessage(t, { content: `https://x.com/a/status/1 ${LINK}` });
  await embedFixerEvent.execute(message);
  assert.equal(message.delete.mock.callCount(), 0);
  assert.equal(webhook.send.mock.callCount(), 0);
  assert.equal(message.reply.mock.callCount(), 2);
});

test("messages from this bot's webhook are never processed again", async (t) => {
  mockDb(t, { guild: { ...resend, bot_visibility: true, hide_webhook_suffix: true } });
  const { message, webhook } = setupChannelMessage(t);
  await embedFixerEvent.execute(message);
  const echo = { ...message, webhookId: "webhook", author: { id: "webhook", bot: true, username: "Discord Fan" } };
  assert.equal(pipeline.isOwnMessage(echo), true);
  await embedFixerEvent.execute(echo);
  assert.equal(webhook.send.mock.callCount(), 1);
});

test("server rules decide who gets fixed", async (t) => {
  const roles = (...ids) => ({ roles: { cache: new Set(ids) } });
  const cases = [
    [{ ignored: true }, {}, false],
    [{ guild: { disable_fix_channels: ["111111111111111111"] } }, { channel: { id: "111111111111111111" } }, false],
    [{ guild: { enable_fix_channels: ["111111111111111111"] } }, {}, false],
    [{ guild: { whitelist_role_ids: ["222222222222222222"] } }, { member: roles() }, false],
    [{ guild: { whitelist_role_ids: ["222222222222222222"] } }, { member: roles("222222222222222222") }, true],
    [{ user: { proxy_tags: [{ prefix: "a:", suffix: "" }] } }, { content: `a: ${LINK}` }, false],
    [{}, { author: { id: "other", bot: true } }, false],
    [{ guild: { bot_visibility: true } }, { author: { id: "other", bot: true } }, true],
  ];
  for (const [state, override, allowed] of cases) {
    await t.test(JSON.stringify([state, override.author || override.content || ""]), async (t) => {
      mockDb(t, state);
      const { message } = setupChannelMessage(t);
      assert.equal(Boolean(await pipeline.gate({ ...message, ...override })), allowed);
    });
  }
});

test("sensitive links are fixed in any channel without a lookup", async (t) => {
  mockDb(t);
  const lookup = t.mock.method(fetcher, "post", async () => null);
  const { items } = await pipeline.findFixes(
    "https://x.com/a/status/1 https://www.pixiv.net/artworks/2 https://kemono.cr/fanbox/user/3/post/4",
    { settings: null, channelId: "c", filesizeLimit: 1024, isNsfw: false },
  );
  assert.equal(items.length, 3);
  assert.equal(lookup.mock.callCount(), 0);
});

test("media extraction channels upload files and drop the link", async (t) => {
  mockDb(t);
  t.mock.method(fetcher, "post", async () => ({ mediaUrls: ["https://pbs.twimg.com/a.jpg"], content: "hi 🎉", authorMd: "" }));
  t.mock.method(downloader, "downloadMedia", async (urls) =>
    urls.map((url) => ({ url, file: { buffer: Buffer.from("x"), name: "a_1.jpg" } })));
  const settings = store.sanitizeGuild({ extract_media_channels: ["333333333333333333"] });
  const { items } = await pipeline.findFixes("look https://x.com/a/status/1", {
    settings, channelId: "333333333333333333", isNsfw: true, filesizeLimit: 1024,
  });
  const composed = delivery.compose({
    content: "look https://x.com/a/status/1", items, settings, channelId: "333333333333333333", mode: "reply",
  });
  const [payload] = delivery.payloads(composed, 1024);
  assert.equal(payload.content, "look");
  assert.equal(payload.files[0].name, "SPOILER_a_1.jpg");
});

test("long text and many files are split to fit Discord's limits", () => {
  const chunks = delivery.splitText(`${"a".repeat(1500)}\n${"b".repeat(4100)}`);
  assert.ok(chunks.every((chunk) => chunk.length <= 2000));
  assert.equal(chunks.join("").replace(/\n/g, "").length, 5600);
  const files = Array.from({ length: 23 }, () => ({ buffer: Buffer.alloc(1) }));
  assert.deepEqual(delivery.batchFiles(files, 100).map((batch) => batch.length), [10, 10, 3]);
});

function reactionSetup(t, record, content) {
  const message = {
    id: record.messageId, content, partial: false,
    channel: { send: t.mock.fn(async () => {}) },
    delete: t.mock.fn(async () => {}),
    edit: t.mock.fn(async () => {}),
  };
  const reaction = (name) => ({
    message, emoji: { id: null, name, toString: () => name },
    client: { user: { id: "bot" }, users: { fetch: async () => ({ send: t.mock.fn(async () => {}) }) } },
    users: { remove: t.mock.fn(async () => {}) },
  });
  return { message, reaction };
}

const record = (messageId) => ({
  messageId, guildId: "guild", channelId: "channel", authorId: "author", sendType: "reply",
  fixes: [{
    originalUrl: LINK, cleanUrl: LINK, fixedUrl: "https://tnktok.com/ZMabc/",
    domainId: DomainId.TIKTOK, methodId: 4,
  }],
});

test("only the original author can delete a fixed message by reacting", async (t) => {
  mockDb(t);
  await store.saveFixed(record("delete-me"));
  const { message, reaction } = reactionSetup(t, record("delete-me"), "x");
  await reactions.handleReaction(reaction("❌"), { id: "stranger" });
  assert.equal(message.delete.mock.callCount(), 0);
  await reactions.handleReaction(reaction("❌"), { id: "author" });
  assert.equal(message.delete.mock.callCount(), 1);
});

test("the rotate reaction moves to the next service and remembers it", async (t) => {
  mockDb(t, { guild: { rotate_fix_reaction: true } });
  await store.saveFixed(record("rotate-me"));
  const { message, reaction } = reactionSetup(t, record("rotate-me"), "https://tnktok.com/ZMabc/");
  await reactions.handleReaction(reaction("🔄"), { id: "author" });
  assert.equal(message.edit.mock.calls[0].arguments[0].content, "https://tiktokez.com/ZMabc/");
  assert.equal((await store.getFixed("rotate-me")).fixes[0].methodId, 27);
});

test("every settings panel and modal builds within Discord's limits", () => {
  const settings = store.sanitizeGuild({
    funnel_target_channel: "444444444444444444",
    disable_fix_channels: Array.from({ length: 200 }, (_, i) => String(500000000000000000n + BigInt(i))),
  });
  for (const lang of Object.keys(LANGS)) {
    for (const setting of ui.GUILD_SETTINGS) {
      const panel = ui.guildPanel(setting, { ...settings, lang });
      assert.ok(panel.content.length <= 2000, `${lang} ${setting}`);
      assert.ok(panel.components.length <= 5);
      panel.components.forEach((component) => component.toJSON());
    }
    ui.emojiModal({ ...settings, lang }).toJSON();
    ui.reactionsModal({ ...settings, lang }).toJSON();
    const panel = ui.userPanel({ ...store.sanitizeUser({}), lang });
    assert.ok(panel.content.length <= 2000);
    panel.components.forEach((component) => component.toJSON());
  }
  assert.ok(ui.GUILD_SETTINGS.length <= 25);
});

test("proxy tags need a placeholder with a prefix or suffix", () => {
  assert.deepEqual(ui.parseProxyTag("[text]"), { prefix: "[", suffix: "]" });
  assert.deepEqual(ui.parseProxyTag(":cgg text"), { prefix: ":cgg", suffix: "" });
  assert.equal(ui.parseProxyTag("text"), null);
  assert.equal(ui.parseProxyTag("nothing"), null);
});

test("exported settings import again, including upstream's numeric IDs", () => {
  const settings = store.sanitizeGuild({
    fix_mode: "resend", fix_methods: { 3: 27 }, disable_fix_channels: ["1234567890123456789"],
  });
  assert.deepEqual(parseSettings(JSON.stringify(exportSettings(settings))), settings);

  const upstream = parseSettings('{"guild_settings":{"funnel_target_channel":1234567890123456789,' +
    '"whitelist_role_ids":[1234567890123456787],"fix_mode":"nonsense","unknown":1},"fix_methods":[{"domain_id":1,"fix_id":999}]}');
  assert.equal(upstream.funnel_target_channel, "1234567890123456789");
  assert.deepEqual(upstream.whitelist_role_ids, ["1234567890123456787"]);
  assert.equal(upstream.fix_mode, "reply");
  assert.deepEqual(upstream.fix_methods, {});
  assert.equal("unknown" in upstream, false);
  assert.throws(() => parseSettings("{}"));
});

test("media downloads stay on the platform's HTTPS hosts", async (t) => {
  assert.equal(downloader.isAllowedMediaUrl("https://pbs.twimg.com/media/a.jpg", DomainId.TWITTER), true);
  for (const url of ["http://pbs.twimg.com/a.jpg", "https://twimg.com.evil.example/a.jpg",
    "https://127.0.0.1/a.jpg", "https://pbs.twimg.com:8443/a.jpg", "https://user@pbs.twimg.com/a.jpg"]) {
    assert.equal(downloader.isAllowedMediaUrl(url, DomainId.TWITTER), false, url);
  }
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.equal(downloader.isPrivateAddress(address), true, address);
  }
  assert.equal(downloader.isPrivateAddress("8.8.8.8"), false);

  // A redirect cannot reach an IP address, and cookies do not follow it to another host.
  const request = t.mock.method(downloader, "request", async (url) => (url.hostname === "i.pximg.net"
    ? { status: 302, headers: { location: "https://cdn.example/a.jpg" } }
    : { status: 302, headers: { location: "https://169.254.169.254/" } }));
  await assert.rejects(downloader.fetchBuffer("https://i.pximg.net/a.jpg", { headers: { Cookie: "secret" }, limit: 10 }), /Unsafe/);
  assert.equal(request.mock.calls[0].arguments[1].Cookie, "secret");
  assert.equal(request.mock.calls[1].arguments[1].Cookie, undefined);
});

test("ugoira ZIP entries with paths or other file types are ignored", () => {
  const zip = (names) => {
    const locals = [];
    const entries = [];
    let offset = 0;
    for (const name of names) {
      const data = zlib.deflateRawSync(Buffer.from(name));
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(8, 10);
      entry.writeUInt32LE(data.length, 20);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(offset, 42);
      locals.push(local, Buffer.from(name), data);
      entries.push(entry, Buffer.from(name));
      offset += 30 + name.length + data.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(names.length, 10);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...entries, end]);
  };
  const files = downloader.unzipFrames(zip(["000000.jpg", "../escape.jpg", "evil.exe"]));
  assert.deepEqual([...files.keys()], ["000000.jpg"]);
  assert.equal(files.get("000000.jpg").toString(), "000000.jpg");
});

test("command names are unique and within Discord's limits", () => {
  const commands = fs.readdirSync(path.join(__dirname, "../commands"))
    .filter((file) => file.endsWith(".js"))
    .map((file) => require(`../commands/${file}`).data)
    .filter(Boolean)
    .map((data) => data.toJSON());
  assert.equal(new Set(commands.map((command) => command.name)).size, commands.length);
  assert.ok(commands.filter((command) => command.type === 3).length <= 5);
});

test("an unreachable database is not asked again for every link", async (t) => {
  store.clearCache();
  t.after(() => store.clearCache());
  const db = require("../utils/db");
  t.mock.method(db, "isConfigured", () => true);
  t.mock.method(console, "error", () => {});
  const query = t.mock.method(db, "query", async () => ({ rows: [], error: new Error("connection timeout") }));
  assert.equal((await store.getGuildSettings("guild")).fix_mode, "reply");
  await store.getUserSettings("user");
  assert.equal(await store.isIgnored("user"), false);
  assert.equal(query.mock.callCount(), 1);
});

test("a SQL error such as a missing table does not pause other queries", async (t) => {
  store.clearCache();
  t.after(() => store.clearCache());
  const db = require("../utils/db");
  t.mock.method(db, "isConfigured", () => true);
  t.mock.method(console, "error", () => {});
  const error = Object.assign(new Error("relation does not exist"), { code: "42P01" });
  const query = t.mock.method(db, "query", async () => ({ rows: [], error }));
  await store.getGuildSettings("guild");
  await store.getUserSettings("user");
  assert.equal(query.mock.callCount(), 2);
});

test("commands acknowledge Discord before waiting on the database", async (t) => {
  const interaction = (log) => ({
    guildId: "guild", channelId: "channel", user: { id: "user" }, targetMessage: { content: "hi", author: { id: "user" } },
    options: { getString: () => "lang" },
    deferReply: async () => log.push("defer"),
    editReply: async () => log.push("answer"),
    deleteReply: async () => {},
    followUp: async () => log.push("answer"),
  });
  for (const name of ["settings", "reset", "export", "translang", "user-settings", "fix-embed"]) {
    store.clearCache();
    const log = [];
    const db = require("../utils/db");
    const query = t.mock.method(db, "query", async () => { log.push("query"); return { rows: [], rowCount: 0, error: null }; });
    const command = require(`../commands/${name}`);
    const target = interaction(log);
    if (name === "settings") {
      // The read starts first here, but the acknowledgement must not wait for it.
      query.mock.mockImplementation(() => new Promise((resolve) => setImmediate(() => {
        log.push("query");
        resolve({ rows: [], rowCount: 0, error: null });
      })));
    }
    await command.execute(target);
    assert.equal(log[0], "defer", name);
    query.mock.restore();
  }
  store.clearCache();
});
