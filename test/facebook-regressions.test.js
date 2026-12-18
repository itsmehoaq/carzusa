const { test } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const fb = require("../utils/facebook");
const FacebookCache = require("../utils/facebookCache");

const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";
const base = "https://www.facebook.com";
const image = "https://img.fbcdn.net/photo.jpg";
const video = "https://video.fbcdn.net/target.mp4";
const wrong = "https://video.fbcdn.net/other.mp4";
const block = parsed => ({ parsed, json: JSON.stringify(parsed) });
const script = obj => {
  const json = JSON.stringify(obj);
  return '<script type="application/json" data-content-len="' + json.length + '" data-sjs>' + json + "</script>";
};
const result = data => ({ result: { data } });
const feedback = (id, values) => ({
  comet_ufi_summary_and_actions_renderer: { feedback: { subscription_target_id: id, ...values } },
});
const delivery = (...urls) => ({
  videoDeliveryResponseFragment: {
    videoDeliveryResponseResult: {
      progressive_urls: urls.map(progressive_url => ({ progressive_url })),
    },
  },
});
const viewer = {
  feedback: { comment_rendering_instance: {}, video_view_count_renderer: {}, reaction_count: { count: 101741 },
    total_comment_count: 9629 },
};
const post = (id, text) => script(result({
  node_v2: { comet_sections: {
    content: { story: { post_id: id, actors: [{ name: "Page" }], message: { text } } },
    ...feedback(id, { reaction_count: { count: 7 } }),
  } },
}));
const redirect = location => ({ status: 302, headers: { location } });

// Exercise the real URL, dispatch, fallback and download code without network
// access or a dependency on a neighboring checkout of Facebed.
function setup(t, load, download = url => Buffer.from(url)) {
  const original = process.env.FB_COOKIES;
  process.env.FB_COOKIES = "fixture=one";
  fb.resetSession();
  t.after(() => {
    fb.resetSession();
    if (original === undefined) delete process.env.FB_COOKIES;
    else process.env.FB_COOKIES = original;
  });
  const pages = [];
  const media = [];
  t.mock.method(axios, "create", config => ({
    get: async url => {
      assert.equal(config.maxRedirects, 0);
      assert.equal(config.headers["User-Agent"], userAgent);
      assert.match(config.headers["sec-ch-ua"], /"Google Chrome";v="150"/);
      assert.match(config.headers["sec-ch-ua-full-version-list"], /"Chromium";v="150\.0\.0\.0"/);
      assert.equal(config.headers.Cookie, process.env.FB_COOKIES);
      pages.push(url);
      const response = await load(url, pages.length);
      return typeof response === "string" ? { status: 200, data: response } : response;
    },
  }));
  t.mock.method(axios, "get", async (url, options) => {
    assert.equal(options.headers.Cookie, undefined);
    assert.equal(options.headers["User-Agent"], userAgent);
    assert.equal(options.maxContentLength, 25 * 1024 * 1024);
    assert.throws(() => options.beforeRedirect(new URL("https://example.org/moved")), /destination/);
    media.push(url);
    const response = await download(url);
    return Buffer.isBuffer(response) ? { data: response } : response;
  });
  return { pages, media };
}

test("Discord link detection agrees with the rewritten Facebook route", () => {
  for (const [path, kind, expected] of [
    ["/page/photos/album/123/?set=a.42", "photo", "/photo.php?set=a.42&fbid=123"],
    ["/page/photos/album/123/?comment_id=88", "comment", "/photo.php?comment_id=88&fbid=123"],
    ["/reel/98/123/?foo=1", "reel", "/reel/123?foo=1"],
    ["/videos/123?comment_id=88", "comment", "/reel/123?comment_id=88"],
    ["/videos/title/123", "reel", "/reel/123"],
    ["/page/videos/title/123", "watch"],
    ["/watch/?ref=abc&v=123", "watch"],
    ["/page/posts/title/123", "post"],
    ["/story.php?id=5&story_fbid=pfbid99", "post"],
    ["/groups/news/?multi_permalinks=345&comment_id=77", "comment", "/groups/news/posts/345/?comment_id=77"],
    ["/groups/news/?multi_permalinks=345", "post", "/groups/news/posts/345/"],
    ["/photo.php?fbid=9&type=13", "photo"],
  ]) {
    const url = base + path;
    assert.equal(fb.extractFacebookUrl("post " + url), url);
    assert.deepEqual(fb.classifyFacebookUrl(url), { kind, url: base + (expected || path) });
  }
  for (const url of [base + "/watch/", base + "/reel/98/123/4", base + "/groups/name/",
    "https://www.facebook.com.example.com/reel/1", "||" + base + "/videos/123||"]) {
    assert.equal(fb.extractFacebookUrl(url), null);
  }
});

test("single photo and type=3 album links pick currMedia over UI assets and retain parent counts", async t => {
  const html = [
    result({ currMedia: { id: "12", image: { uri: image } } }),
    { ...result({ message_preferred_body: { text: "Full caption" }, container_story: {},
      owner: { name: "Photographer" }, creation_story: { id: Buffer.from("S:_I32:45:45").toString("base64") } }),
      prefetch_uris_v2: [{ uri: "https://static.xx.fbcdn.net/rsrc.php/icon.webp" },
        { uri: "https://img.fbcdn.net/t39.30808-1/avatar.jpg" }] },
    feedback("987", { i18n_reaction_count: "901" }),
    feedback("45", { reaction_count: { count: 858 }, total_comment_count: 205, share_count: { count: 89 } }),
  ].map(script).join("");
  const { media } = setup(t, () => html);
  for (const suffix of ["", "&set=a.123&type=3"]) {
    const reply = await fb.scrapePost(base + "/photo.php?fbid=12" + suffix);
    assert.equal(reply.error, null);
    assert.equal(reply.authorName, "Photographer");
    assert.equal(reply.message, "Full caption");
    assert.deepEqual([reply.likes, reply.comments, reply.shares], ["858", "205", "89"]);
  }
  assert.deepEqual(media, [image, image]);
});

test("target photo prefetch wins over unrelated and ID-less media, including real profile photos", () => {
  const profile = "https://img.fbcdn.net/t39.30808-1/profile.jpg";
  const blocks = [
    block({ currMedia: { id: 2, image: { uri: image } } }),
    block({ currMedia: { image: { uri: image } } }),
    block({ currMedia: { id: "1" }, prefetch_uris_v2: [{ uri: profile }] }),
  ];
  assert.deepEqual(fb.parseSinglePhotoContent(blocks, "1").imageLinks, [profile]);
  assert.throws(() => fb.parseSinglePhotoContent([blocks[0]], "1"), /unavailable/);
  const prefetch = block({ prefetch_uris_v2: [
    { uri: profile }, { uri: "https://img.fbcdn.net/t39.1997-6/sticker.jpg" }, { uri: image },
  ] });
  assert.deepEqual(fb.parseSinglePhotoContent([prefetch]).imageLinks, [image]);
});

test("pfbid changes retain the permalink story and its numeric feedback", async t => {
  const unrelated = result({ node: { comet_sections: {
    content: { story: { post_id: "72", message: { text: "Feed post" } } },
    ...feedback("72", { i18n_reaction_count: "999" }),
  } } });
  const page = result({ node_v2: { comet_sections: {
    content: { story: { actors: [{ name: "VTV24" }], post_id: "123", wwwURL: base + "/page/posts/pfbidNew",
      message: { text: "Permalink" }, attachment: { media: { photo_image: { uri: image } } } } },
    decoy: feedback("887", { i18n_reaction_count: "111" }),
    ...feedback("123", { reaction_count: { count: 119529 }, share_count: 1737,
      comments_count_summary_renderer: { feedback: { comment_rendering_instance: { comments: { total_count: 7347 } } } } }),
  } } });
  const { media } = setup(t, () => script(unrelated) + script(page));
  const reply = await fb.scrapePost(base + "/page/posts/pfbidOld");
  assert.equal(reply.message, "Permalink");
  assert.equal(reply.authorName, "VTV24");
  assert.deepEqual([reply.likes, reply.comments, reply.shares], ["119.529", "7.347", "1.737"]);
  assert.deepEqual(media, [image]);
});

test("engagement counts expand thousands, preserve small counts and avoid unrelated feedback", () => {
  const renderer = feedback("42", {
    reaction_count: { count: 999999 }, i18n_share_count: "1,9K", total_comment_count: 1250000,
  });
  assert.deepEqual(fb.getInteractionCounts(renderer, "42"), { likes: "999.999", comments: "1.25M", shares: "1.900" });
  assert.deepEqual(fb.getInteractionCounts(renderer, "43"), { likes: null, comments: null, shares: null });
});

test("Reel uses the matching attachment and actor across separate script blocks", async t => {
  const attachment = { media: { id: 12, owner: { id: "99" }, ...delivery(video) } };
  const html = [
    { creation_story: { id: "65", ...delivery(wrong), owner: { name: "Other" } } },
    result({ video: { creation_story: { attachments: [attachment] } } }),
    result({ video: { id: "12" }, feedback: { total_comment_count: 263, share_count_reduced: "1.9K" },
      fb_reel_react_button: { story: { feedback: { unified_reactors: { count: 20096 } } } } }),
    result({ actors: [{ id: "98", name: "Decoy" }], attachments: [attachment], message: { text: "Wrong" } }),
    result({ actors: [{ id: "99", name: "Crunchyroll" }], attachments: [{ media: { id: "12" } }],
      message: { text: "New season" }, creation_time: 1789588801 }),
  ].map(script).join("");
  const { pages, media } = setup(t, () => html);
  const reply = await fb.scrapePost(base + "/reel/11/12");
  assert.equal(reply.error, null);
  assert.equal(reply.authorName, "Crunchyroll");
  assert.equal(reply.message, "New season");
  assert.equal(reply.postDate, 1789588801);
  assert.deepEqual([reply.likes, reply.comments, reply.shares], ["20.096", "263", "1.900"]);
  assert.deepEqual(pages, [base + "/reel/12"]);
  assert.deepEqual(media, [video]);
});

test("a Reel never borrows a caption, owner or playback URL from nested recommendations", () => {
  const recommendation = { id: "23", message: { text: "Wrong" }, owner: { name: "Other" }, ...delivery(wrong) };
  const target = { id: "12", recommendation, short_form_video_context: { video_owner: { name: "Right" } } };
  const parsed = fb.parseReelContent([block({ creation_story: { ...target, ...delivery(video) } })], "12");
  assert.equal(parsed.authorName, "Right");
  assert.equal(parsed.text, "");
  assert.deepEqual(parsed.videoCandidates, [video]);
  assert.throws(() => fb.parseReelContent([block({ creation_story: target })], "12"), /unavailable/);
});

test("Reel prefers its own owner context and accepts a separately linked caption", () => {
  const story = {
    id: "12", ...delivery(video),
    related: { short_form_video_context: { video_owner: { name: "Wrong" } } },
    short_form_video_context: { nested: { video_owner: { name: "Right" } } },
  };
  const reel = fb.parseReelContent([
    block({ creation_story: story }), block({ video_id: "9", message: { text: "Wrong" } }),
    block({ videoId: 12, message_preferred_body: { text: "Requested" } }),
  ], "12");
  assert.equal(reel.authorName, "Right");
  assert.equal(reel.text, "Requested");
});

test("conflicting captions on detached Reel media cannot supply a made-up match", () => {
  const media = { id: "12", owner: { id: "5" }, ...delivery(video) };
  const context = text => block({
    actors: [{ id: "5", name: "Uploader" }], message: { text }, attachments: [{ media: { id: "12" } }],
  });
  assert.throws(() => fb.parseReelContent([
    block({ creation_story: { attachments: [{ media }] } }), context("First"), context("Second"),
  ], "12"), /not present/);
});

test("Watch ignores both next-video references and recommendations nested inside the right item", async t => {
  const decoy = { id: "999", next_video: { id: "12" }, ...viewer, owner: { name: "Wrong" },
    creation_time: 1600000000, ...delivery(wrong) };
  const html = [result(decoy), result({ id: "12", recommended: decoy, ...viewer, owner: { owner_as_page: { name: "VTV24" } } }),
    result({ video: { story: { attachments: [{ media: { id: "12", ...delivery(video) } }] } } }),
    result({ attachments: [{ media: { id: "12", creation_story: {
      comet_sections: { metadata: [{ story: { creation_time: 1790340004 } }] },
    } } }] }),
  ].map(script).join("");
  const { media } = setup(t, () => html);
  const reply = await fb.scrapePost(base + "/page/videos/slug/12");
  assert.equal(reply.authorName, "VTV24");
  assert.equal(reply.postDate, 1790340004);
  assert.deepEqual([reply.likes, reply.comments], ["101.741", "9.629"]);
  assert.deepEqual(media, [video]);
});

test("Watch accepts older pages with split, ID-less video and timestamp attachments", () => {
  const blocks = [
    result({ video: { story: { attachments: [{ media: delivery(video) }] } } }),
    result({ attachments: [{ media: { creation_story: { creation_time: 1790340004 } } }] }),
    result({ ...viewer, owner: { name: "VTV24" } }),
  ].map(block);
  const parsed = fb.parseWatchContent(blocks, "12");
  assert.deepEqual(parsed.videoCandidates, [video]);
  assert.equal(parsed.postDate, 1790340004);
});

test("Stories match the requested account and exact media segment across all edges", async t => {
  const edge = (id, uri) => ({ node: {
    story_card_info: { permalink_info: { uri: base + "/stories/12/" + id + "/" } },
    attachments: [{ media: { image: { uri } } }],
  } });
  const html = script({ buckets: [
    { owner: { id: "19" }, unified_stories_with_notes: { edges: [edge("22", wrong)] } },
    { owner: { id: "12", name: "Right" }, unified_stories_with_notes: { edges: [edge("222", wrong), edge("22", image)] } },
  ] });
  const { media } = setup(t, () => html);
  assert.equal((await fb.scrapePost(base + "/stories/12/22")).authorName, "Right");
  assert.match((await fb.scrapePost(base + "/stories/12/99")).error, /expired/);
  assert.deepEqual(media, [image]);
});

test("share redirects, direct requests and mobile tracking variants share one fetch and download", async t => {
  const html = script({ currMedia: { id: "12", image: { uri: image } } });
  const { pages, media } = setup(t, url => url.includes("/share/") ? redirect("/photo.php?fbid=12") : html);
  const urls = [base + "/share/p/link/", base + "/share/p/link/?mibextid=abc",
    "https://m.facebook.com/photo.php?fbid=12&fs=1", base + "/photo.php?fbid=12"];
  const replies = await Promise.all(urls.map(fb.scrapePost));
  for (const reply of replies) assert.equal(reply.error, null);
  await fb.scrapePost(urls[0]);
  assert.deepEqual(pages, [urls[0], urls[3]]);
  assert.deepEqual(media, [image]);
  process.env.FB_COOKIES = "fixture=two";
  assert.equal((await fb.scrapePost(urls[3])).error, null);
  assert.equal(media.length, 2);
});

test("a shared Reel follows the redirect destination even when share_url points back to the short link", async t => {
  const share = base + "/share/r/1H9ce8hBJd/";
  const id = "1108868057933157";
  const reel = base + "/reel/" + id + "/";
  const { pages, media } = setup(t, url => url === share
    ? redirect(reel + "?rdid=tracking&share_url=" + encodeURIComponent(share))
    : script({ creation_story: { id, owner: { name: "Creator" }, ...delivery(video) } }));

  const reply = await fb.scrapePost(share);
  assert.equal(reply.error, null);
  assert.equal(reply.postInfo.url, reel);
  assert.equal(reply.isReel, true);
  assert.deepEqual(reply.files.map(file => file.extension), ["mp4"]);
  await fb.scrapePost(reel);
  assert.deepEqual(pages, [share, reel]);
  assert.deepEqual(media, [video]);
});

test("shared videos can redirect through story.php before reaching the Reel", async t => {
  const share = base + "/share/v/item/";
  const story = base + "/story.php?id=7&story_fbid=88";
  const reel = base + "/reel/88/";
  const { pages, media } = setup(t, url => {
    if (url === share) return redirect(story + "&share_url=" + encodeURIComponent(share));
    if (url === story) return redirect(reel);
    return script({ creation_story: { id: "88", owner: { name: "Creator" }, ...delivery(video) } });
  });
  const reply = await fb.scrapePost(share);
  assert.equal(reply.error, null);
  assert.deepEqual(pages, [share, story, reel]);
  assert.deepEqual(media, [video]);
});

test("a Watch redirect that loses the requested ID stops before loading feed recommendations", async t => {
  const watch = base + "/watch/?v=123";
  const { pages, media } = setup(t, () => redirect("/watch/?ref=feed"));
  const reply = await fb.scrapePost(watch);
  assert.match(reply.error, /generic watch feed/);
  assert.deepEqual(pages, [watch]);
  assert.deepEqual(media, []);
});

test("share body canonical links are resolved relative to Facebook without following the share_url backlink", async t => {
  const share = base + "/share/p/item";
  const { pages } = setup(t, url => url.includes("/share/")
    ? "<link href='/story.php?story_fbid=88&amp;id=9&amp;share_url=" + encodeURIComponent(share) + "' rel='canonical'>"
    : post("88", "Resolved"));
  const reply = await fb.scrapePost(share);
  assert.equal(reply.message, "Resolved");
  assert.deepEqual(pages, [share, base + "/story.php?id=9&story_fbid=88"]);
});

test("a share_url wrapper on the original mobile link still resolves to the post", async t => {
  const target = base + "/page/posts/88";
  const { pages } = setup(t, () => post("88", "Mobile post"));
  const link = "https://m.facebook.com/share/p/item?share_url=" + encodeURIComponent(target);
  const reply = await fb.scrapePost(link);
  assert.equal(reply.message, "Mobile post");
  assert.deepEqual(pages, [target]);
});

test("share redirects never send cookies to other hosts or loop indefinitely", async t => {
  const { pages } = setup(t, url => {
    if (url.includes("loop")) return redirect(url);
    if (url.includes("login")) return redirect("/login/?next=" + encodeURIComponent(base + "/page/posts/1"));
    return redirect("//example.org/page/posts/1");
  });
  for (const path of ["/share/p/external", "/share/p/loop", "/share/p/login"]) {
    assert.ok((await fb.scrapePost(base + path)).error);
  }
  assert.ok((await fb.scrapePost("https://example.org/reel/12")).error);
  assert.equal(pages.length, 3);
  assert.ok(pages.every(url => url.startsWith(base + "/share/p/")));
});

test("login, missing posts, unrelated content and empty shells never trigger a fallback download", async t => {
  const responses = [
    '<link rel="canonical" href="https://www.facebook.com/login/">' + post("1", "Other"),
    '<meta http-equiv="refresh" content="0; URL=/login">' + post("1", "Other"),
    script({ login_data: {}, attachment: { media: { photo_image: { uri: image } } } }),
    script({ require: [], message: { text: "Generic hydration shell" } }),
    post("2", "Unrelated story"),
    { status: 403, data: post("1", "Restricted") },
    script({ video: { id: "2", ...delivery(wrong) } }),
    script(result({ id: "2", ...viewer, ...delivery(wrong) })),
  ];
  const { pages, media } = setup(t, (_, i) => responses[i - 1] || post("1", "Recovered"));
  const url = base + "/page/posts/1";
  for (const request of [...Array(6).fill(url), base + "/reel/1", base + "/watch/?v=1"]) {
    const reply = await fb.scrapePost(request);
    assert.ok(reply.error);
    assert.equal(reply.message, "");
  }
  assert.equal((await fb.scrapePost(url)).message, "Recovered");
  assert.equal(pages.length, 9);
  assert.deepEqual(media, []);
});

test("a legacy HTML photo still goes through the fallback with the supplied user agent", async t => {
  const { media } = setup(t, () => '{"photo_image":{"uri":"' + image + '"}}');
  const reply = await fb.scrapePost(base + "/page/posts/1");
  assert.equal(reply.error, null);
  assert.deepEqual(media, [image]);
});

test("Facebook can serve a JPEG from a PNG URL or an extensionless MP4", async t => {
  const photo = script({ currMedia: { id: "12", image: { uri: "https://img.fbcdn.net/v/photo.png" } } });
  const reel = script({ creation_story: { id: "34", owner: { name: "Creator" },
    ...delivery("https://video.fbcdn.net/stream") } });
  setup(t, url => url.includes("/photo.php") ? photo : reel, url => ({
    data: Buffer.from("media"),
    headers: { "content-type": url.endsWith(".png") ? "image/jpeg" : "video/mp4; codecs=avc1" },
  }));
  const imageReply = await fb.scrapePost(base + "/photo.php?fbid=12");
  const videoReply = await fb.scrapePost(base + "/reel/34");
  assert.equal(imageReply.files[0].extension, "jpg");
  assert.equal(videoReply.files[0].extension, "mp4");
});

test("unavailable shells with only generic preview metadata do not create a reply", async t => {
  const { media } = setup(t, () => '<meta property="og:description" content="Log into Facebook">' +
    '<meta property="og:image" content="' + image + '">' + script({ require: [] }));
  const reply = await fb.scrapePost(base + "/page/posts/1");
  assert.match(reply.error, /unavailable/);
  assert.deepEqual(media, []);
});

test("a failed media download is retried without caching the incomplete reply", async t => {
  const html = script({ currMedia: { id: "12", image: { uri: image } } });
  let attempts = 0;
  const { pages } = setup(t, () => html, () => {
    if (!attempts++) throw new Error("temporary failure");
    return Buffer.from("ok");
  });
  t.mock.method(console, "error", () => {});
  const url = base + "/photo.php?fbid=12";
  assert.ok((await fb.scrapePost(url)).error);
  assert.equal((await fb.scrapePost(url)).files[0].buffer.toString(), "ok");
  assert.equal(pages.length, 2);
});

test("a missing comment on a Reel uses the parent video instead of the post parser", async t => {
  const { pages, media } = setup(t, () => script({
    creation_story: { id: "12", owner: { name: "Creator" }, ...delivery(video) },
  }));
  const reply = await fb.scrapePost(base + "/videos/12?comment_id=99");
  assert.equal(reply.authorName, "Creator");
  assert.equal(reply.isReel, true);
  assert.equal(pages.length, 1);
  assert.deepEqual(media, [video]);
});

test("oversized HD falls back to SD with one page read and the 25 MiB limit", async t => {
  const sd = "https://video.fbcdn.net/sd.mp4";
  const html = script({ creation_story: { id: "12", owner: { name: "Creator" }, ...delivery(video, sd) } });
  const { pages, media } = setup(t, () => html, url =>
    url === video ? Buffer.alloc(25 * 1024 * 1024 + 1) : Buffer.from("sd"));
  const reply = await fb.scrapePost(base + "/reel/12");
  assert.equal(reply.error, null);
  assert.equal(reply.skippedLargeFiles, 0);
  assert.equal(reply.files[0].buffer.toString(), "sd");
  assert.deepEqual(media, [video, sd]);
  assert.equal(pages.length, 1);
});

test("the 90-second Facebook cache evicts expired and oversized results and retries failures", async t => {
  const cache = new FacebookCache();
  let now = 0;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const load = async () => ({ message: String(++calls) });
  assert.equal((await cache.getOrLoad("a", load)).message, "1");
  now = 89_999;
  assert.equal((await cache.getOrLoad("a", load)).message, "1");
  now++;
  assert.equal((await cache.getOrLoad("a", load)).message, "2");
  await assert.rejects(cache.getOrLoad("b", async () => { throw new Error("unavailable"); }));
  assert.equal((await cache.getOrLoad("b", load)).message, "3");
  const large = async () => ({ files: [{ buffer: { length: 51 * 1024 * 1024 } }] });
  await cache.getOrLoad("c", large);
  assert.equal((await cache.getOrLoad("c", load)).message, "4");
  await cache.getOrLoad("d", async () => ({ cacheable: false }));
  assert.equal((await cache.getOrLoad("d", load)).message, "5");
});
