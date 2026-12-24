const assert = require("node:assert/strict");
const { test } = require("node:test");
const embedFixer = require("../utils/embedFixer");
const embedFixerEvent = require("../events/embedFixer");
const { mockDb } = require("./helpers/embedDb");

test("extractUrls respects $, angle brackets, spoilers and ordering", () => {
  const content =
    "a ||https://vm.tiktok.com/spoiled/|| b $https://vm.tiktok.com/skip/ " +
    "<https://vm.tiktok.com/angle/> https://vm.tiktok.com/plain/";
  assert.deepEqual(embedFixer.extractUrls(content), [
    { url: "https://vm.tiktok.com/spoiled/", spoilered: true },
    { url: "https://vm.tiktok.com/plain/", spoilered: false },
  ]);
});

test("removeQueryParams strips tracking while preserving required query params", () => {
  assert.equal(
    embedFixer.removeQueryParams("https://x.com/author/status/123?s=20&t=abc"),
    "https://x.com/author/status/123",
  );
  assert.equal(
    embedFixer.removeQueryParams("https://www.youtube.com/watch?v=abc123&t=10"),
    "https://www.youtube.com/watch?v=abc123",
  );
  assert.equal(
    embedFixer.removeQueryParams("https://www.rednote.com/explore/0123456789abcdef01234567?xsec_token=tok&foo=1"),
    "https://www.rednote.com/explore/0123456789abcdef01234567?xsec_token=tok",
  );
  assert.equal(
    embedFixer.removeQueryParams("https://www.hoyolab.com/article/123?foo=bar"),
    "https://www.hoyolab.com/article/123?foo=bar",
  );
});

test("hoyolabMobileToDesktopUrl converts fragment routes", () => {
  assert.equal(
    embedFixer.hoyolabMobileToDesktopUrl("https://m.hoyolab.com/#/article/123?lang=en"),
    "https://www.hoyolab.com/article/123?lang=en",
  );
  assert.equal(
    embedFixer.hoyolabMobileToDesktopUrl("https://www.hoyolab.com/article/123"),
    "https://www.hoyolab.com/article/123",
  );
});

test("fixUrl keeps Carzusa's fixvx default and supports per-server overrides", () => {
  for (const host of ["x.com", "twitter.com"]) {
    assert.equal(embedFixer.fixUrl(`https://${host}/author/status/123?s=20`).fixedUrl, "https://fixvx.com/author/status/123");
  }
  const fxEmbed = { fixMethodIds: { 1: 1 } };
  assert.equal(embedFixer.fixUrl("https://x.com/author/status/123", fxEmbed).fixedUrl, "https://fixupx.com/author/status/123");
  assert.equal(embedFixer.fixUrl("https://twitter.com/author/status/123", fxEmbed).fixedUrl, "https://fxtwitter.com/author/status/123");
  assert.equal(
    embedFixer.fixUrl("https://x.com/author/status/123", { translationLang: "en" }).fixedUrl,
    "https://fixvx.com/author/status/123/en",
  );
});

test("fixUrl covers the ported domains and methods", () => {
  assert.equal(
    embedFixer.fixUrl("https://www.pixiv.net/en/artworks/12345").fixedUrl,
    "https://phixiv.net/en/artworks/12345",
  );
  assert.equal(
    embedFixer.fixUrl("https://vm.tiktok.com/ZMabc/").fixedUrl,
    "https://tnktok.com/ZMabc/",
  );
  assert.equal(
    embedFixer.fixUrl("https://www.reddit.com/r/osu/comments/abc/title/").fixedUrl,
    "https://fxreddit.seria.moe/r/osu/comments/abc/title/",
  );
  assert.equal(
    embedFixer.fixUrl("https://www.instagram.com/p/abc/").fixedUrl,
    "https://oginstagram.com/p/abc/",
  );
  assert.equal(
    embedFixer.fixUrl("https://www.bsky.app/profile/user.bsky.social/post/abc").fixedUrl,
    "https://bskx.app/profile/user.bsky.social/post/abc",
  );
  assert.equal(
    embedFixer.fixUrl("https://www.deviantart.com/artist/art/piece-123").fixedUrl,
    "https://fixdeviantart.com/artist/art/piece-123",
  );
  assert.equal(
    embedFixer.fixUrl("https://www.threads.net/@user/post/abc", { fixMethodIds: { 14: 33 } }).fixedUrl,
    "https://fixembed.app/embed?url=https://threads.net/@user/post/abc",
  );
  assert.equal(
    embedFixer.fixUrl("https://b23.tv/abc", { fixMethodIds: { 12: 22 } }).fixedUrl,
    "https://vxb23.tv/abc",
  );
});

test("fixUrl honors skipMethodIds, default-disabled domains and exclusions", () => {
  assert.equal(
    embedFixer.fixUrl("https://www.instagram.com/stories/user/123/", { fixMethodIds: { 5: 8 } }),
    null,
  );
  assert.equal(
    embedFixer.fixUrl("https://www.facebook.com/marketplace/item/123"),
    null,
  );
  assert.equal(
    embedFixer.fixUrl("https://www.facebook.com/marketplace/item/123", { fixMethodIds: { 11: 16 } }).fixedUrl,
    "https://fxfb.seria.moe/marketplace/item/123",
  );
  assert.equal(embedFixer.fixUrl("https://youtu.be/abc"), null);
  assert.equal(
    embedFixer.fixUrl("https://youtu.be/abc?t=10", { enabledDomainIds: [19] }).fixedUrl,
    "https://koutu.be/abc",
  );
  assert.equal(
    embedFixer.fixUrl("https://vm.tiktok.com/ZMabc/", { excludedDomainIds: [3] }),
    null,
  );
});

test("fixMessageContent rewrites every eligible URL and keeps other text", () => {
  const content =
    "check https://vm.tiktok.com/ZMabc/ and https://youtu.be/abc " +
    "but not $https://vm.tiktok.com/skip/";
  const result = embedFixer.fixMessageContent(content, { enabledDomainIds: [19] });
  assert.equal(result.fixFound, true);
  assert.equal(result.fixes.length, 2);
  assert.equal(
    result.content,
    "check https://tnktok.com/ZMabc/ and https://koutu.be/abc " +
      "but not $https://vm.tiktok.com/skip/",
  );
  assert.equal(embedFixer.fixMessageContent("nothing here", {}).fixFound, false);
});

function setupMessage(t, content) {
  return {
    content,
    guild: { id: "guild" },
    channel: { id: "channel" },
    author: { bot: false, id: "user" },
    suppressEmbeds: t.mock.fn(async () => {}),
    reply: t.mock.fn(async () => ({})),
  };
}

test("embedFixer event replies with fixed content", async (t) => {
  mockDb(t);
  const message = setupMessage(t, "look https://vm.tiktok.com/ZMabc/");

  await embedFixerEvent.execute(message);

  assert.equal(message.suppressEmbeds.mock.callCount(), 1);
  assert.equal(message.reply.mock.callCount(), 1);
  const reply = message.reply.mock.calls[0].arguments[0];
  assert.equal(reply.content, "look https://tnktok.com/ZMabc/");
  assert.deepEqual(reply.allowedMentions, { parse: [], repliedUser: false });
  assert.equal(reply.components[0].toJSON().components[0].url, "https://vm.tiktok.com/ZMabc/");
});

test("Facebook is left to the native scraper only when cookies are configured", async (t) => {
  mockDb(t);
  const previous = process.env.FB_COOKIES;
  t.after(() => {
    if (previous === undefined) delete process.env.FB_COOKIES;
    else process.env.FB_COOKIES = previous;
  });
  const message = setupMessage(t, "https://www.facebook.com/reel/123456");

  process.env.FB_COOKIES = "c_user=1";
  await embedFixerEvent.execute(message);
  assert.equal(message.reply.mock.callCount(), 0);

  delete process.env.FB_COOKIES;
  await embedFixerEvent.execute(message);
  assert.equal(message.reply.mock.calls[0].arguments[0].content, "https://facebed.seria.moe/reel/123456");
});

test("embedFixer event ignores bots, DMs and unmatched messages", async (t) => {
  mockDb(t);
  const base = setupMessage(t, "https://vm.tiktok.com/ZMabc/");
  const overrides = [
    { author: { bot: true, id: "other-bot" } },
    { guild: null },
    { content: "hello" },
    { content: "$https://vm.tiktok.com/ZMabc/" },
  ];
  for (const override of overrides) {
    await embedFixerEvent.execute({ ...base, ...override });
  }
  assert.equal(base.reply.mock.callCount(), 0);
});

test("trailing punctuation is not part of a link", () => {
  assert.equal(
    embedFixer.fixMessageContent("[clip](https://vm.tiktok.com/ZMabc/). ok").content,
    "[clip](https://tnktok.com/ZMabc/). ok",
  );
});
