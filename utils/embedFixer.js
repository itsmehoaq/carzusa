// Domain and fix-method metadata adapted from https://github.com/seriaati/embed-fixer
// (fixes.py, utils/misc.py and cogs/fixer.py), translated to JS for Carzusa.

const DomainId = Object.freeze({
  TWITTER: 1,
  PIXIV: 2,
  TIKTOK: 3,
  REDDIT: 4,
  INSTAGRAM: 5,
  FURAFFINITY: 6,
  TWITCH_CLIPS: 7,
  IWARA: 8,
  BLUESKY: 9,
  KEMONO: 10,
  FACEBOOK: 11,
  BILIBILI: 12,
  TUMBLR: 13,
  THREADS: 14,
  PTT: 15,
  DEVIANTART: 16,
  BILIBILI_OPUS: 17,
  PINTEREST: 18,
  YOUTUBE: 19,
  HOYOLAB: 20,
  REDNOTE: 21,
});

const EXTRACTABLE_DOMAIN_IDS = Object.freeze([
  DomainId.TWITTER,
  DomainId.PIXIV,
  DomainId.INSTAGRAM,
  DomainId.BLUESKY,
  DomainId.KEMONO,
]);

const EMBEDEZ_NAME = "EmbedEZ";
const EMBEDEZ_REPO_URL = "https://embedez.com";

const replace = (oldDomain, newDomain) => ({ type: "replace", oldDomain, newDomain });
const append = (domain) => ({ type: "append", domain });

const method = (id, name, fixes, extra = {}) => ({
  id,
  name,
  fixes,
  repoUrl: null,
  isDefault: false,
  hasAds: false,
  ...extra,
});

const website = (pattern, skipMethodIds) => ({
  pattern,
  skipMethodIds: skipMethodIds ? new Set(skipMethodIds) : null,
});

const DOMAINS = Object.freeze([
  {
    id: DomainId.TWITTER,
    name: "Twitter/X",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?twitter\.com\/[a-zA-Z0-9_]+\/status\/\d+(?:\/photo|\/video\/\d+)?\/?/),
      website(/^https?:\/\/(?:www\.)?x\.com\/[a-zA-Z0-9_]+\/status\/\d+(?:\/photo|\/video\/\d+)?\/?/),
    ],
    fixMethods: [
      method(1, "FxEmbed", [replace("twitter.com", "fxtwitter.com"), replace("x.com", "fixupx.com")], {
        repoUrl: "https://github.com/FxEmbed/FxEmbed",
      }),
      // Carzusa's default: both old and new domains go to fixvx.
      method(2, "BetterTwitFix", [replace("twitter.com", "fixvx.com"), replace("x.com", "fixvx.com")], {
        repoUrl: "https://github.com/dylanpdx/BetterTwitFix",
        isDefault: true,
      }),
      method(29, EMBEDEZ_NAME, [replace("twitter.com", "xeezz.com"), replace("x.com", "xeezz.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
    ],
  },
  {
    id: DomainId.PIXIV,
    name: "Pixiv",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?pixiv\.net(?:\/[a-zA-Z]+)?\/artworks\/\d+\/?/)],
    fixMethods: [
      method(3, "Phixiv", [replace("pixiv.net", "phixiv.net")], {
        repoUrl: "https://github.com/thelaao/phixiv",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.TIKTOK,
    name: "TikTok",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?tiktok\.com\/(?:t\/\w+|@[\w.]+\/(?:video|photo)\/\d+)\/?/),
      website(/^https?:\/\/vm\.tiktok\.com\/\w+\/?/),
      website(/^https?:\/\/vt\.tiktok\.com\/\w+\/?/),
    ],
    fixMethods: [
      method(4, "fxTikTok", [replace("tiktok.com", "tnktok.com")], {
        repoUrl: "https://github.com/okdargy/fxTikTok",
        isDefault: true,
      }),
      method(27, EMBEDEZ_NAME, [replace("tiktok.com", "tiktokez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
      method(31, "KKTikTok", [replace("tiktok.com", "kktiktok.com")], {
        repoUrl: "https://kkscript.com/",
        hasAds: true,
      }),
    ],
  },
  {
    id: DomainId.REDDIT,
    name: "Reddit",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\/\w+\/comments\/\w+\/\w+\/?/),
      website(/^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\/\w+\/s\/\w+\/?/),
      website(/^https?:\/\/(?:www\.|old\.)?reddit\.com\/user\/\w+\/comments\/\w+\/\w+\/?/),
    ],
    fixMethods: [
      method(6, "FixReddit", [replace("reddit.com", "fxreddit.seria.moe")], {
        repoUrl: "https://github.com/MinnDevelopment/fxreddit",
        isDefault: true,
      }),
      method(7, "vxReddit", [replace("reddit.com", "vxreddit.com")], {
        repoUrl: "https://github.com/dylanpdx/vxReddit",
      }),
      method(26, EMBEDEZ_NAME, [replace("reddit.com", "redditez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
    ],
  },
  {
    id: DomainId.INSTAGRAM,
    name: "Instagram",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?instagram\.com\/share\/[\w]+\/?/, [8]),
      website(/^https?:\/\/(?:www\.)?instagram\.com\/(?:p|reels?)\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.)?instagram\.com\/share\/(?:p|reels?)\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.)?instagram\.com\/stories\/[\w.]+\/\d+\/?/, [8, 9, 23, 34, 35]),
    ],
    fixMethods: [
      method(8, "InstaFix", [replace("instagram.com", "eeinstagram.com")], {
        repoUrl: "https://github.com/Wikidepia/InstaFix",
      }),
      method(9, EMBEDEZ_NAME, [replace("instagram.com", "g.embedez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
      method(23, "KKInstagram", [replace("instagram.com", "kkinstagram.com")], {
        repoUrl: "https://kkscript.com/",
        hasAds: true,
      }),
      method(34, "vxinstagram", [replace("instagram.com", "fxig.seria.moe")], {
        repoUrl: "https://github.com/Lainmode/InstagramEmbed-vxinstagram",
      }),
      method(35, "InstaEmbedRouter", [replace("instagram.com", "zzinstagram.com")], {
        repoUrl: "https://github.com/Knoppiix/InstaEmbedRouter",
      }),
      method(37, "OGInstagram", [replace("instagram.com", "oginstagram.com")], {
        repoUrl: "https://github.com/LilasKR/OGInstagram",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.FURAFFINITY,
    name: "FurAffinity",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?furaffinity\.net\/view\/\d+\/?/)],
    fixMethods: [
      method(10, "xfuraffinity", [replace("furaffinity.net", "xfuraffinity.net")], {
        repoUrl: "https://github.com/FirraWoof/xfuraffinity",
        isDefault: true,
      }),
      method(28, "fxraffinity", [replace("furaffinity.net", "fxraffinity.net")], {
        repoUrl: "https://fxraffinity.net/",
      }),
    ],
  },
  {
    id: DomainId.TWITCH_CLIPS,
    name: "Twitch Clips",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/m\.twitch\.tv\/clip\/[\w]+\/?/),
      website(/^https?:\/\/clips\.twitch\.tv\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.)?twitch\.tv\/[\w]+\/clip\/[\w]+\/?/),
    ],
    fixMethods: [
      method(11, "fxtwitch", [
        replace("clips.twitch.tv", "fxtwitch.seria.moe/clip"),
        replace("m.twitch.tv", "fxtwitch.seria.moe"),
        replace("twitch.tv", "fxtwitch.seria.moe"),
      ], {
        repoUrl: "https://github.com/seriaati/fxtwitch",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.IWARA,
    name: "Iwara",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?iwara\.tv\/video\/[\w]+\/[\w]+\/?/)],
    fixMethods: [
      method(12, "fxiwara", [replace("iwara.tv", "fxiwara.seria.moe")], {
        repoUrl: "https://github.com/seriaati/fxiwara",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.BLUESKY,
    name: "Bluesky",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?bsky\.app\/profile\/[\w.-]+\/post\/[\w]+\/?/)],
    fixMethods: [
      method(13, "VixBluesky", [replace("bsky.app", "bskx.app")], {
        repoUrl: "https://github.com/Lexedia/VixBluesky",
        isDefault: true,
      }),
      method(14, "FxEmbed", [replace("bsky.app", "fxbsky.app")], {
        repoUrl: "https://github.com/FxEmbed/FxEmbed",
      }),
    ],
  },
  {
    id: DomainId.KEMONO,
    name: "Kemono",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?kemono\.cr\/[a-zA-Z0-9_]+\/user\/[\w.-]+\/post\/[\w-]+\/?/)],
    fixMethods: [
      method(43, "fxkemono", [replace("kemono.cr", "fxkemono.seria.moe")], {
        repoUrl: "https://github.com/seriaati/fxkemono",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.FACEBOOK,
    name: "Facebook",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.|web\.)?facebook\.com\/share\/r\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.|web\.)?facebook\.com\/reel\/\d+\/?/),
      website(/^https?:\/\/(?:www\.|web\.)?facebook\.com\/share\/v\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.|web\.)?facebook\.com\/marketplace\//, [15, 25]),
      website(/^https?:\/\/(?:www\.|web\.)?facebook\.com\/(.*)/, [15]),
    ],
    fixMethods: [
      method(15, EMBEDEZ_NAME, [replace("facebook.com", "facebookez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
      method(16, "fxfacebook", [replace("facebook.com", "fxfb.seria.moe")], {
        repoUrl: "https://github.com/seriaati/fxfacebook",
      }),
      method(25, "facebed", [replace("facebook.com", "facebed.seria.moe")], {
        repoUrl: "https://github.com/4pii4/facebed",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.BILIBILI,
    name: "Bilibili",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.)?b23\.tv\/[\w]+\/?/),
    ],
    fixMethods: [
      method(17, "fxbilibili", [
        replace("m.bilibili.com", "fxbilibili.seria.moe"),
        replace("bilibili.com", "fxbilibili.seria.moe"),
        replace("b23.tv", "fxbilibili.seria.moe/b23"),
      ], {
        repoUrl: "https://github.com/seriaati/fxbilibili",
        isDefault: true,
      }),
      method(18, EMBEDEZ_NAME, [replace("bilibili.com", "bilibiliez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
      method(22, "BiliFix", [
        replace("m.bilibili.com", "vxbilibili.com"),
        replace("bilibili.com", "vxbilibili.com"),
        replace("b23.tv", "vxb23.tv"),
      ], {
        repoUrl: "https://vxbilibili.com",
      }),
    ],
  },
  {
    id: DomainId.BILIBILI_OPUS,
    name: "Bilibili Opus",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/opus\/\d+\/?/),
      website(/^https?:\/\/t\.bilibili\.com\/\d+\/?/),
    ],
    fixMethods: [
      method(36, "BiliFix", [replace("bilibili.com", "vxbilibili.com")], {
        repoUrl: "https://vxbilibili.com",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.TUMBLR,
    name: "Tumblr",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?tumblr\.com\/[a-zA-Z0-9_-]+\/[0-9]+\/?(?:[a-zA-Z0-9_-]+\/?)?/)],
    fixMethods: [
      method(19, "fxtumblr", [replace("tumblr.com", "tpmblr.com")], {
        repoUrl: "https://github.com/knuxify/fxtumblr",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.THREADS,
    name: "Threads",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?threads\.(?:net|com)\/@[\w.]+\/?/),
      website(/^https?:\/\/(?:www\.)?threads\.(?:net|com)\/@[\w.]+\/post\/[\w]+\/?/),
      website(/^https?:\/\/(?:www\.)?threads\.(?:net|com)\/share\/[\w]+\/?/),
    ],
    fixMethods: [
      method(20, "FixThreads", [
        replace("threads.net", "fixthreads.seria.moe"),
        replace("threads.com", "fixthreads.seria.moe"),
      ], {
        repoUrl: "https://github.com/milanmdev/fixthreads",
        isDefault: true,
      }),
      method(21, "vxThreads", [
        replace("threads.net", "vxthreads.net"),
        replace("threads.com", "vxthreads.net"),
      ], {
        repoUrl: "https://github.com/everettsouthwick/vxThreads",
      }),
      method(33, "FixEmbed", [append("fixembed.app/embed")], {
        repoUrl: "https://fixembed.app",
      }),
      method(42, "fzthreads", [
        replace("threads.net", "fzthreads.com"),
        replace("threads.com", "fzthreads.com"),
      ], {
        repoUrl: "https://github.com/AvianJay/fzthreads",
      }),
    ],
  },
  {
    id: DomainId.PTT,
    name: "PTT",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?ptt\.cc\/bbs\/[A-Za-z0-9_]+\/M\.\d+\.A\.[A-Z0-9]+\.html\/?/)],
    fixMethods: [
      method(24, "fxptt", [replace("ptt.cc", "fxptt.seria.moe")], {
        repoUrl: "https://github.com/seriaati/fxptt",
      }),
    ],
  },
  {
    id: DomainId.DEVIANTART,
    name: "DeviantArt",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?deviantart\.com\/[\w.-]+\/art\/[\w.-]+-\d+\/?/)],
    fixMethods: [
      method(32, "fxdeviantart", [replace("deviantart.com", "fixdeviantart.com")], {
        repoUrl: "https://github.com/Tschrock/fixdeviantart",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.PINTEREST,
    name: "Pinterest",
    enabledByDefault: true,
    websites: [website(/^https?:\/\/(?:www\.)?pinterest\.com\/pin\/\d+\/?/)],
    fixMethods: [
      method(38, EMBEDEZ_NAME, [replace("pinterest.com", "pinterestez.com")], {
        repoUrl: EMBEDEZ_REPO_URL,
        hasAds: true,
      }),
    ],
  },
  {
    id: DomainId.YOUTUBE,
    name: "YouTube",
    enabledByDefault: false,
    websites: [
      website(/^https?:\/\/(?:www\.)?youtube\.com\/watch\?v=[\w-]+\/?/),
      website(/^https?:\/\/(?:www\.)?youtu\.be\/[\w-]+\/?/),
    ],
    fixMethods: [
      method(39, "Koutube", [replace("youtube.com", "koutube.com"), replace("youtu.be", "koutu.be")], {
        repoUrl: "https://github.com/iGerman00/koutube",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.HOYOLAB,
    name: "HoYoLAB",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?hoyolab\.com\/article\/\d+\/?/),
      website(/^https?:\/\/(?:www\.)?hoyolab\.com\/article_pre\/[\w-]+\/?/),
      website(/^https?:\/\/(?:[a-zA-Z0-9-]+\.)?hoyo\.link\/[\w-]+\/?/),
    ],
    fixMethods: [
      method(40, "fxhoyo", [
        replace("hoyolab.com", "hoyo.studiobutter.io.vn"),
        replace("hoyo.link", "hoyo.studiobutter.io.vn"),
      ], {
        repoUrl: "https://github.com/studiobutter/fxhoyo",
        isDefault: true,
      }),
    ],
  },
  {
    id: DomainId.REDNOTE,
    name: "rednote",
    enabledByDefault: true,
    websites: [
      website(/^https?:\/\/(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/[0-9a-f]{24}\/?/),
      website(/^https?:\/\/(?:www\.)?rednote\.com\/(?:explore|discovery\/item)\/[0-9a-f]{24}\/?/),
      website(/^https?:\/\/xhslink\.com\/[a-z]\/\w+\/?/),
    ],
    fixMethods: [
      method(41, "fxrednote", [
        replace("xiaohongshu.com", "fxrednote.seria.moe"),
        replace("xhslink.com", "fxrednote.seria.moe"),
        replace("rednote.com", "fxrednote.seria.moe"),
      ], {
        repoUrl: "https://github.com/seriaati/fxrednote",
        isDefault: true,
      }),
    ],
  },
]);

const DOMAINS_BY_ID = new Map(DOMAINS.map((domain) => [domain.id, domain]));
const TRANSLATABLE_FIX_METHOD_IDS = new Set([1, 2]);
const KEEP_QUERY_PARAMS = new Map([
  ["youtube.com", new Set(["v"])],
  ["xiaohongshu.com", new Set(["xsec_token"])],
  ["rednote.com", new Set(["xsec_token"])],
]);
const KEEP_ALL_QUERY_PARAMS_DOMAINS = ["hoyolab.com", "hoyo.link"];

function domainInUrl(rawUrl, domain) {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    const target = domain.toLowerCase();
    return hostname === target || hostname.endsWith(`.${target}`);
  } catch {
    return false;
  }
}

function removeQueryParams(rawUrl) {
  if (KEEP_ALL_QUERY_PARAMS_DOMAINS.some((domain) => domainInUrl(rawUrl, domain))) {
    return rawUrl;
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  for (const [domain, keep] of KEEP_QUERY_PARAMS) {
    if (!domainInUrl(rawUrl, domain)) continue;
    const filtered = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      if (keep.has(key)) filtered.append(key, value);
    }
    const query = filtered.toString();
    url.search = query ? `?${query}` : "";
    return url.toString();
  }

  url.search = "";
  return url.toString();
}

function hoyolabMobileToDesktopUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (url.hostname.toLowerCase() !== "m.hoyolab.com" || !url.hash.startsWith("#/")) {
    return rawUrl;
  }

  const fragment = url.hash.slice(1);
  return `https://www.hoyolab.com${fragment}`;
}

function replaceDomain(rawUrl, oldDomain, newDomain) {
  if (!domainInUrl(rawUrl, oldDomain)) return rawUrl;

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const [host, ...pathParts] = newDomain.split("/");
  const prefix = pathParts.length ? `/${pathParts.join("/")}` : "";
  url.hostname = host;
  url.port = "";
  if (prefix) url.pathname = `${prefix}${url.pathname}`;
  return url.toString();
}

function appendPathToUrl(rawUrl, path) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  return url.toString();
}

/**
 * Extract URLs from message content using the override rules from embed-fixer:
 * - `$https://...` and `<https://...>` are skipped.
 * - `||https://...||` is returned as spoilered (and is still fixed).
 * Entries carry their position so each occurrence can be rewritten on its own.
 */
function locateUrls(text) {
  if (!text) return [];
  const found = [];
  const spoilerPattern = /\|\|(https?:\/\/[^\s|]+)\|\|/g;
  for (const match of text.matchAll(spoilerPattern)) {
    found.push({ url: match[1], spoilered: true, start: match.index + 2 });
  }
  // Blank out spoilers without moving anything else.
  const rest = text.replace(spoilerPattern, (whole) => " ".repeat(whole.length));
  for (const match of rest.matchAll(/(?<!\$)(?<!<)(https?:\/\/[^\s>]+)(?!>)/g)) {
    // Sentence punctuation and markdown brackets after a link are not part of it.
    const url = match[1].replace(/[.,!?;:'")\]]+$/, "");
    found.push({ url, spoilered: false, start: match.index });
  }
  return found;
}

function extractUrls(text) {
  return locateUrls(text).map(({ url, spoilered }) => ({ url, spoilered }));
}

/** Rewrite located URLs. Items without a string `replacement` are left alone. */
function replaceLocated(text, items) {
  let result = "";
  let cursor = 0;
  for (const item of [...items].sort((a, b) => a.start - b.start)) {
    if (typeof item.replacement !== "string") continue;
    const end = item.start + item.url.length;
    let from = item.start;
    let to = end;
    // Removing a spoilered link removes its bars too.
    if (!item.replacement && item.spoilered) {
      from -= 2;
      to += 2;
    }
    result += text.slice(cursor, from) + item.replacement;
    cursor = to;
  }
  return result + text.slice(cursor);
}

// Links that are already fixed are treated as X links, so they get the server's chosen service.
const TWITTER_ALIASES = new Set(["fixupx.com", "cunnyx.com", "vxtwitter.com", "fxtwitter.com", "fixvx.com"]);
const TWITTER_STATUS = /^\/([a-zA-Z0-9_]+)\/status\/(\d+)/;

function twitterInfo(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!["twitter.com", "x.com"].includes(host) && !TWITTER_ALIASES.has(host)) return null;
  const match = url.pathname.match(TWITTER_STATUS);
  if (!match) return null;
  const tail = (url.pathname.slice(match[0].length) + url.search).replace(/[.,!?;:)]$/, "");
  return {
    username: match[1],
    tweetId: match[2],
    isMediaSpecific: /^\/(photo|video)\/\d+/.test(tail),
    isEn: /^\/en(?:$|[/?#])/.test(tail) || /^\?[^#]*\/en(?:$|[/?#])/.test(tail),
  };
}

function normalizeUrlForMatch(rawUrl) {
  const clean = removeQueryParams(hoyolabMobileToDesktopUrl(rawUrl)).replace("www.", "");
  try {
    const url = new URL(clean);
    if (TWITTER_ALIASES.has(url.hostname) && TWITTER_STATUS.test(url.pathname)) {
      url.hostname = "x.com";
      return url.toString();
    }
  } catch {}
  return clean;
}

function findDomainForUrl(cleanUrl, options = {}) {
  const excluded = new Set(options.excludedDomainIds || []);
  const disabled = new Set(options.disabledDomainIds || []);
  const enabled = new Set(options.enabledDomainIds || []);

  for (const domain of DOMAINS) {
    if (excluded.has(domain.id) || disabled.has(domain.id)) continue;
    if (!domain.enabledByDefault && !enabled.has(domain.id)) continue;

    for (const site of domain.websites) {
      if (site.pattern.test(cleanUrl)) {
        return { domain, website: site };
      }
    }
  }
  return null;
}

function getFixMethod(domain, options = {}) {
  const overrides = options.fixMethodIds || {};
  const overrideId = overrides[domain.id] ?? overrides[String(domain.id)];
  if (overrideId != null) {
    const requested = domain.fixMethods.find((item) => item.id === Number(overrideId));
    if (requested) return requested;
  }
  return domain.fixMethods.find((item) => item.isDefault) || domain.fixMethods[0] || null;
}

function applyFixMethod(rawUrl, fixMethod, domain, options = {}) {
  let translationLang = options.translationLang;
  if (domain.id === DomainId.TWITTER) {
    const info = twitterInfo(options.originalUrl || rawUrl);
    if (info) {
      const host = new URL(rawUrl).hostname;
      rawUrl = `https://${host}/${info.username}/status/${info.tweetId}`;
      if (info.isEn) translationLang = "en";
    }
  }

  for (const fix of fixMethod.fixes) {
    if (fix.type === "append") {
      let fixed = `https://${fix.domain}?url=${rawUrl}`;
      if (domain.id === DomainId.FACEBOOK) fixed = fixed.replace("/v/", "/r/");
      return fixed;
    }

    if (!domainInUrl(rawUrl, fix.oldDomain)) continue;
    let fixed = replaceDomain(rawUrl, fix.oldDomain, fix.newDomain);
    if (TRANSLATABLE_FIX_METHOD_IDS.has(fixMethod.id) && translationLang) {
      fixed = appendPathToUrl(fixed, `/${translationLang}`);
    }
    return fixed;
  }
  return null;
}

/**
 * Fix a single URL. Returns null when it is not a supported/fixable URL.
 *
 * Options:
 * - `disabledDomainIds`: DomainId[]
 * - `enabledDomainIds`: DomainId[] (for default-disabled domains like YouTube)
 * - `excludedDomainIds`: DomainId[] (never touch these)
 * - `fixMethodIds`: { [domainId]: fixMethodId } per-domain service override
 * - `translationLang`: appended to FxEmbed/BetterTwitFix URLs (e.g. "en")
 */
function fixUrl(rawUrl, options = {}) {
  let cleanUrl;
  try {
    cleanUrl = normalizeUrlForMatch(rawUrl);
  } catch {
    return null;
  }

  const match = findDomainForUrl(cleanUrl, options);
  if (!match) return null;

  const { domain, website: site } = match;
  const fixMethod = getFixMethod(domain, options);
  if (!fixMethod || !fixMethod.fixes.length) return null;
  if (site.skipMethodIds?.has(fixMethod.id)) return null;

  const fixedUrl = applyFixMethod(cleanUrl, fixMethod, domain, { ...options, originalUrl: rawUrl });
  if (!fixedUrl) return null;

  return {
    originalUrl: rawUrl,
    cleanUrl,
    fixedUrl,
    domainId: domain.id,
    domainName: domain.name,
    fixMethodId: fixMethod.id,
    fixMethodName: fixMethod.name,
    hasAds: fixMethod.hasAds,
    website: site,
  };
}

/**
 * Fix every eligible URL in a message's content.
 * Returns the rewritten content plus metadata for each fixed URL.
 */
function fixMessageContent(content, options = {}) {
  const items = [];
  const fixes = [];
  for (const located of locateUrls(content)) {
    const result = fixUrl(located.url, options);
    if (!result || result.fixedUrl === located.url) continue;
    items.push({ ...located, replacement: result.fixedUrl });
    fixes.push({ ...result, spoilered: located.spoilered });
  }

  return {
    content: replaceLocated(content || "", items),
    fixes,
    fixFound: fixes.length > 0,
  };
}

module.exports = {
  DomainId,
  DOMAINS,
  DOMAINS_BY_ID,
  EXTRACTABLE_DOMAIN_IDS,
  TRANSLATABLE_FIX_METHOD_IDS,
  extractUrls,
  locateUrls,
  replaceLocated,
  twitterInfo,
  normalizeUrlForMatch,
  removeQueryParams,
  hoyolabMobileToDesktopUrl,
  domainInUrl,
  replaceDomain,
  appendPathToUrl,
  findDomainForUrl,
  getFixMethod,
  applyFixMethod,
  fixUrl,
  fixMessageContent,
};
