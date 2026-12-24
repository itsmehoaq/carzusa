// Post metadata lookups ported from seriaati/embed-fixer (utils/fetch_info.py).
const axios = require("axios");
const { DomainId, twitterInfo } = require("../embedFixer");

const CACHE_TTL = 60_000;
const KEMONO_IMAGES = /\.(jpg|jpeg|jpe|png|webp)$/i;
// GIF thumbnails are static, so GIFs need the original file as well.
const KEMONO_ORIGINALS = /\.(mp4|webm|mov|gif)$/i;

const cache = new Map();

async function getJson(url, { headers, params } = {}) {
  const response = await fetcher.http.get(url, {
    headers,
    params,
    timeout: 8000,
    maxContentLength: 5 * 1024 * 1024,
    maxRedirects: 3,
    responseType: "json",
  });
  // Kemono labels its JSON as text/css.
  return typeof response.data === "string" ? JSON.parse(response.data) : response.data;
}

const link = (label, url) => `[${String(label).replace(/[[\]]/g, "")}](<${url}>)`;

function pixivHeaders() {
  const headers = { Referer: "https://www.pixiv.net/" };
  if (process.env.PIXIV_SESSION_ID) headers.Cookie = `PHPSESSID=${process.env.PIXIV_SESSION_ID}`;
  return headers;
}

async function twitter(url) {
  const ids = twitterInfo(url);
  if (!ids) return null;
  const data = await getJson(`https://api.fxtwitter.com/${ids.username}/status/${ids.tweetId}`);
  const tweet = data?.tweet;
  if (!tweet) return null;
  let media = (tweet.media?.all || []).filter((item) => ["photo", "video", "gif"].includes(item.type));
  const photo = new URL(url).pathname.match(/\/photo\/(\d+)\/?$/);
  if (photo && media[photo[1] - 1]) media = [media[photo[1] - 1]];
  const author = tweet.author || {};
  return {
    mediaUrls: media.map((item) => item.url),
    content: tweet.text || "",
    authorMd: author.screen_name ? link(`${author.name} (@${author.screen_name})`, author.url) : "",
  };
}

async function pixiv(url) {
  const id = url.match(/pixiv\.net(?:\/[^/]+)?\/artworks\/(\d+)/)?.[1];
  if (!id) return null;
  const headers = pixivHeaders();
  const base = `https://www.pixiv.net/ajax/illust/${id}`;
  const body = (await getJson(`${base}?lang=jp`, { headers }))?.body;
  if (!body) return null;
  const result = {
    mediaUrls: [],
    fallbacks: {},
    headers,
    content: String(body.description || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, ""),
    authorMd: link(body.userName, `https://www.pixiv.net/users/${body.userId}`),
    // Image lists cost extra requests, so they are fetched on demand.
    async load() {
      if (body.illustType === 2) {
        result.ugoira = (await getJson(`${base}/ugoira_meta`, { headers }))?.body || null;
        return;
      }
      const pages = (await getJson(`${base}/pages`, { headers }))?.body || [];
      result.mediaUrls = pages.map((page) => page.urls?.original).filter(Boolean);
      for (const page of pages) {
        if (page.urls?.original && page.urls.regular) result.fallbacks[page.urls.original] = page.urls.regular;
      }
    },
  };
  return result;
}

async function bluesky(url) {
  const post = (await getJson(`${url.replace("://bsky.app", "://bskx.app").replace(/\/+$/, "")}/json`, {
    headers: { "User-Agent": "Carzusa/2.0" },
  }))?.thread?.post;
  if (!post) return null;
  const mediaUrls = (post.embed?.images || []).map((image) => image.fullsize);
  if (post.embed?.cid) {
    mediaUrls.push(`https://bsky.social/xrpc/com.atproto.sync.getBlob?cid=${encodeURIComponent(post.embed.cid)}&did=${encodeURIComponent(post.author.did)}`);
  }
  if (post.embed?.external?.uri) mediaUrls.push(post.embed.external.uri);
  const { handle, displayName } = post.author;
  return {
    mediaUrls,
    content: post.record?.text || "",
    authorMd: link(`${displayName || handle} (@${handle})`, `https://bsky.app/profile/${handle}`),
  };
}

async function kemono(url) {
  const { pathname } = new URL(url);
  // Kemono answers 403 to scrapers that ask for JSON and tells them to send this instead.
  const data = await getJson(`https://kemono.cr/api/v1${pathname.replace(/\/+$/, "")}`, { headers: { Accept: "text/css" } });
  const post = data?.post;
  if (!post) return null;
  const paths = new Set([post.file, ...(post.attachments || [])].map((file) => file?.path).filter(Boolean));
  const mediaUrls = [];
  for (const file of paths) {
    if (KEMONO_IMAGES.test(file)) mediaUrls.push(`https://img.kemono.cr/thumbnail/data${file}`);
    else if (KEMONO_ORIGINALS.test(file)) mediaUrls.push(`https://kemono.cr/data${file}`);
  }
  return { mediaUrls, content: "", authorMd: "" };
}

async function instagram(url) {
  const data = await getJson("https://fxig.seria.moe/api/media", { params: { url: url.split("?")[0] } });
  if (!data?.media) return null;
  const { author } = data;
  return {
    mediaUrls: data.media.map((item) => item.url),
    content: String(data.caption || "").replace(/\r\n?/g, "\n"),
    authorMd: author?.username
      ? link(`${author.name || author.username} (@${author.username})`, `https://www.instagram.com/${author.username}/`)
      : "",
  };
}

const SOURCES = {
  [DomainId.TWITTER]: twitter,
  [DomainId.PIXIV]: pixiv,
  [DomainId.BLUESKY]: bluesky,
  [DomainId.KEMONO]: kemono,
  [DomainId.INSTAGRAM]: instagram,
};

/** Fetch post information, or null on any failure. Successes are reused briefly. */
async function post(domainId, url) {
  const source = SOURCES[domainId];
  if (!source) return null;
  const key = `${domainId}:${url}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  try {
    const value = await source(url);
    if (value) {
      cache.set(key, { value, expires: Date.now() + CACHE_TTL });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
    }
    return value;
  } catch (error) {
    console.warn(`[EmbedFixer] Could not fetch post info: ${error.message}`);
    return null;
  }
}

const fetcher = { http: axios, post, clearCache: () => cache.clear() };

module.exports = fetcher;
