const axios = require("axios");
const FacebookCache = require("./facebookCache");

const MAX_FILE_SIZE = 25 * 1024 * 1024;
const REQUEST_TIMEOUT = 30000;

// A page known to be missing the target must never fall through to page-wide media search.
class FacebookUnavailable extends Error {}

const decodeHtmlEntitiesFull = (str) => {
  if (!str) return "";
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
};

const parseMetaTags = (html) => {
  const meta = {
    ogType: null,
    ogTitle: null,
    ogDescription: null,
    ogUrl: null,
    ogImage: null,
    ogImageAlt: null,
    canonicalUrl: null,
    twitterTitle: null,
    twitterDescription: null,
    twitterImage: null,
    description: null,
    title: null,
  };

  // Facebook varies attribute order and quoting between share pages and posts.
  const headEnd = html.search(/<\/head\s*>/i);
  const head = headEnd < 0 ? html : html.slice(0, headEnd);
  const fields = {
    "og:type": "ogType", "og:title": "ogTitle", "og:description": "ogDescription",
    "og:url": "ogUrl", "og:image": "ogImage", "og:image:alt": "ogImageAlt",
    "twitter:title": "twitterTitle", "twitter:description": "twitterDescription",
    "twitter:image": "twitterImage", description: "description",
  };
  for (const [tag] of head.matchAll(/<(?:meta|link)\b[^>]*>/gi)) {
    const attrs = {};
    for (const [, name, , value] of tag.matchAll(/\s([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) {
      attrs[name.toLowerCase()] = decodeHtmlEntitiesFull(value);
    }
    if (attrs.rel?.toLowerCase() === "canonical" && attrs.href) meta.canonicalUrl ??= attrs.href;
    const name = (attrs.property || attrs.name)?.toLowerCase();
    if (Object.hasOwn(fields, name) && attrs.content) meta[fields[name]] ??= attrs.content;
  }
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  if (titleMatch) meta.title = decodeHtmlEntitiesFull(titleMatch[1]);

  return meta;
};

const detectPostType = (ogType) => {
  if (!ogType) return 'unknown';
  
  if (ogType.includes('video')) return 'video';
  if (ogType.includes('photo') || ogType.includes('image')) return 'photo';
  if (ogType === 'article' || ogType === 'website') return 'article';
  
  return 'unknown';
};

/// Query keys Facebook adds for sharing/attribution. facebed-rusty: url_clean.rs.
const TRACKING_PARAMS = new Set([
  "fs", "mibextid", "rdid", "share_url", "paipv", "_rdr", "eav", "refsrc",
  "_ft_", "__tn__", "__cft__", "__xts__", "fref", "hc_ref", "hc_location",
  "notif_id", "notif_t", "ref", "sfnsn", "wtsid",
]);

const cleanFacebookUrl = (rawUrl) => {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key) || key.startsWith("__cft__") || key.startsWith("__xts__")) {
      url.searchParams.delete(key);
    }
  }
  return url.toString();
};

/// Mobile sometimes wraps the real post in ?share_url=<encoded>.
const extractShareUrl = (rawUrl) => {
  try {
    const wrapped = new URL(rawUrl).searchParams.get("share_url");
    if (wrapped && /^https?:\/\/(www\.|m\.)?facebook\.com\//.test(wrapped)) {
      return cleanFacebookUrl(wrapped);
    }
  } catch {}
  return null;
};

/// The video the user actually asked for: ?v= on /watch, else the last numeric
/// path segment. facebed-rusty: parsers/video_watch.rs.
const targetVideoId = (rawUrl) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.pathname.replace(/^\//, "").startsWith("watch")) {
    const v = parsed.searchParams.get("v");
    if (v && /^\d+$/.test(v)) return v;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(segments[i])) return segments[i];
  }
  return null;
};

// Resolve links relative to their source, then validate before sending cookies.
function facebookPageUrl(rawUrl, base) {
  try {
    const url = new URL(rawUrl, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
        !/^(?:(?:www|m|mbasic|web)\.)?facebook\.com$/.test(url.hostname)) return null;
    url.protocol = "https:";
    url.hostname = "www.facebook.com";
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

// Rewrite the path before dispatch so comment links retain their target.
const classifyFacebookUrl = (rawUrl) => {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: "post", url: rawUrl };
  }
  const path = url.pathname;
  const query = url.searchParams;
  const group = path.match(/^\/groups\/([^/]+)\/?$/);
  const postId = query.get("multi_permalinks");
  const photo = path.match(/^\/[\w.-]+\/photos\/[^/]+\/(\d+)\/?$/);
  const video = path.match(/^\/videos\/(?:[^/]+\/)?(\d+)\/?$/);
  const reel = path.match(/^\/reel\/\d+\/(\d+)\/?$/);
  if (group && postId && /^[a-zA-Z0-9]+$/.test(postId)) {
    url.pathname = "/groups/" + group[1] + "/posts/" + postId + "/";
    query.delete("multi_permalinks");
  } else if (photo) {
    url.pathname = "/photo.php";
    query.set("fbid", photo[1]);
  } else if (video || reel) {
    url.pathname = "/reel/" + (video || reel)[1];
  }

  let kind = "post";
  const isPhoto = /^\/photo(?:\.php)?\/?$/.test(url.pathname);
  if (isPhoto && query.getAll("type").includes("3")) kind = "photocom";
  else if (query.get("comment_id")) kind = "comment";
  else if (/^\/stories\/\d+\/[A-Za-z0-9=_-]+\/?$/.test(url.pathname)) kind = "stories";
  else if (/^\/reel\/\d+\/?$/.test(url.pathname)) kind = "reel";
  else if (isPhoto) kind = "photo";
  else if (/^\/(?:watch\/?|[\w.-]+\/videos\/(?:[^/]+\/)?\d+\/?)$/.test(url.pathname)) kind = "watch";
  return { kind, url: url.href };
};

/// Group posts are the only place facebed trusts author markdown.
const isGroupPostUrl = (rawUrl) => {
  try {
    return new URL(rawUrl).pathname.startsWith("/groups/");
  } catch {
    return false;
  }
};

const parseGroupPostUrl = (url) => {
  if (!url) return null;
  
  const groupPostMatch = url.match(/\/groups\/(\d+)\/(posts|permalink)\/(\d+|pfbid[a-zA-Z0-9]+)/);
  if (groupPostMatch) {
    return {
      groupId: groupPostMatch[1],
      postId: groupPostMatch[3],
      isGroup: true,
    };
  }
  
  const groupNamePostMatch = url.match(/\/groups\/([^/]+)\/(posts|permalink)\/(\d+|pfbid[a-zA-Z0-9]+)/);
  if (groupNamePostMatch) {
    return {
      groupName: groupNamePostMatch[1],
      postId: groupNamePostMatch[3],
      isGroup: true,
    };
  }
  
  return null;
};

const extractGroupNameFromTitle = (ogTitle) => {
  if (!ogTitle) return null;
  
  const parts = ogTitle.split('|').map(p => p.trim());
  if (parts.length >= 2) {
    const groupName = parts[0];
    if (groupName.toLowerCase() !== 'facebook') {
      return groupName;
    }
  }
  
  return null;
};

const extractMobilePostInfo = (html) => {
  const meta = parseMetaTags(html);
  const postType = detectPostType(meta.ogType);
  const groupInfo = parseGroupPostUrl(meta.ogUrl || meta.canonicalUrl);
  const groupName = extractGroupNameFromTitle(meta.ogTitle);
  
  return {
    meta,
    postType,
    groupInfo,
    groupName,
    isVideo: postType === 'video',
    isPhoto: postType === 'photo',
    isGroupPost: groupInfo?.isGroup || false,
    thumbnailUrl: meta.ogImage,
    description: meta.ogDescription || meta.description,
    title: meta.ogTitle || meta.title,
    url: meta.ogUrl || meta.canonicalUrl,
  };
};

const collectObjects = (obj) => {
  const result = [];
  
  const collect = (value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      result.push(value);
      for (const v of Object.values(value)) {
        if (Array.isArray(v)) collect(v);
      }
      for (const v of Object.values(value)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) collect(v);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && !Array.isArray(item)) collect(item);
      }
      for (const item of value) {
        if (Array.isArray(item)) collect(item);
      }
    }
  };
  
  collect(obj);
  return result;
};

const findByKey = (obj, key, first = false) => {
  const result = [];
  for (const oo of collectObjects(obj)) {
    if (key in oo) {
      if (first) return oo[key];
      result.push(oo[key]);
    }
  }
  // Miss on a first-only lookup must be undefined, not []. Returning [] made
  // hasKeys() unconditionally true, so every block-selection check in this file
  // silently accepted whichever block came first.
  return first ? undefined : result;
};

const findAllByKey = (obj, key) => findByKey(obj, key, false);
const findFirstByKey = (obj, key) => findByKey(obj, key, true);

function hasKeys(obj, ...keys) {
  return keys.every(key => findFirstByKey(obj, key) !== undefined);
}

const QUALITY_RANK = { HD: 0, SD: 1 };

function progressiveUrls(list) {
  if (!Array.isArray(list)) return [];
  const rank = item => QUALITY_RANK[item?.metadata?.quality] ?? 2;
  return [...list].sort((a, b) => rank(a) - rank(b)).map(item => item?.progressive_url);
}

/// Every playable URL under `node`, best-quality-first. Mirrors facebed-rusty
/// video_link_in_node (parsers/util.rs) but keeps ALL variants so an oversized
/// HD file can fall back to SD instead of being dropped.
const videoCandidatesInNode = (node) => {
  const out = [];
  const push = (url) => {
    if (typeof url === "string" && /^https?:\/\//.test(url) && !out.includes(url)) {
      out.push(url);
    }
  };

  for (const fragment of findAllByKey(node, "videoDeliveryResponseFragment")) {
    for (const list of findAllByKey(fragment, "progressive_urls")) {
      for (const url of progressiveUrls(list)) push(url);
    }
  }

  for (const legacy of findAllByKey(node, "videoDeliveryLegacyFields")) {
    if (!legacy || typeof legacy !== "object") continue;
    push(findFirstByKey(legacy, "browser_native_hd_url"));
    push(findFirstByKey(legacy, "browser_native_sd_url"));
  }

  push(findFirstByKey(node, "playable_url_quality_hd"));
  push(findFirstByKey(node, "playable_url"));

  return out;
};

const videoLinkInNode = (node) => videoCandidatesInNode(node)[0] ?? null;

/// Best-effort preview image for a video node.
const thumbnailInNode = (node) => {
  const paths = [
    ["preferred_thumbnail", "image", "uri"],
    ["thumbnailImage", "uri"],
    ["image", "uri"],
  ];
  for (const path of paths) {
    let cur = node;
    for (const seg of path) cur = cur?.[seg];
    if (typeof cur === "string" && cur) return cur;
  }
  for (const key of ["preferred_thumbnail", "thumbnailImage"]) {
    const t = findFirstByKey(node, key);
    const uri = t?.image?.uri || t?.uri;
    if (typeof uri === "string" && uri) return uri;
  }
  return null;
};

const countFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });

function humanFormat(value) {
  if (value == null || value === "null") return null;
  const match = String(value).trim().match(/^(\d+(?:[.,]\d+)?)([KMBT])?$/i);
  if (!match || (!match[2] && /\D/.test(match[1]))) return String(value);
  const suffix = ["", "K", "M", "B", "T"];
  const power = suffix.indexOf(match[2]?.toUpperCase() || "");
  const count = Math.round(Number(match[1].replace(",", ".")) * 1000 ** power);
  if (count < 1_000_000) return countFormat.format(count);
  let index = 2;
  while (index < 4 && Math.round(count / 1000 ** (index - 1)) >= 1_000_000) index++;
  return Number((count / 1000 ** index).toFixed(3)) + suffix[index];
}

// Parse each script once. Callers can sort a shallow copy for size-based lookups.
const getJsonBlocks = (html, sort = true) => {
  const blocks = [];
  for (const [, attributes, json] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\bdata-sjs\b/i.test(attributes) || !/\btype=["']application\/json["']/i.test(attributes)) continue;
    const length = attributes.match(/\bdata-content-len=["'](\d+)["']/i);
    try {
      blocks.push({ contentLen: Number(length?.[1] || json.length), json, parsed: JSON.parse(json) });
    } catch {
      // Ignore malformed preloads and keep the usable blocks.
    }
  }
  return sort ? blocks.sort((a, b) => b.contentLen - a.contentLen) : blocks;
};

const POST_ID_RE =
  /\/posts\/(?:[^/?]+\/)?([A-Za-z0-9]+)|\/permalink\/([A-Za-z0-9]+)|[?&]story_fbid=([A-Za-z0-9]+)|[?&]multi_permalinks=([A-Za-z0-9]+)|\/videos\/(?:[^/?]+\/)?([A-Za-z0-9]+)|\/reel\/([A-Za-z0-9]+)/;

const extractPostId = (pathOrUrl) => {
  const match = POST_ID_RE.exec(pathOrUrl || '');
  return match ? match.slice(1).find(Boolean) || null : null;
};

const isValidPostId = (id) => typeof id === 'string' && /^[A-Za-z0-9]+$/.test(id);

/// The post id a story's own wwwURL points at. facebed-rusty: json_post.rs.
const canonicalStoryPostId = (storyUrl) => {
  let parsed;
  try {
    parsed = new URL(storyUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$/.test(parsed.hostname)) return null;

  const segments = parsed.pathname.replace(/^\/|\/$/g, '').split('/');
  if (segments.some(segment => !segment)) return null;
  const [a, b, c, d] = segments;

  if (a === 'groups' && (c === 'posts' || c === 'permalink') && segments.length === 4) {
    return isValidPostId(d) ? d : null;
  }
  if (a !== 'groups' && b === 'posts' && segments.length === 3) return isValidPostId(c) ? c : null;
  if (a !== 'groups' && b === 'posts' && segments.length === 4) return isValidPostId(d) ? d : null;
  if (a === 'permalink' && segments.length === 2) return isValidPostId(b) ? b : null;
  if (segments.length === 1 && (a === 'story.php' || a === 'permalink.php')) {
    const id = parsed.searchParams.get('story_fbid');
    return isValidPostId(id) ? id : null;
  }
  if (a === 'groups' && segments.length === 2) {
    const id = parsed.searchParams.get('multi_permalinks');
    return isValidPostId(id) ? id : null;
  }
  return null;
};

const canonicalPagePostId = (meta) =>
  canonicalStoryPostId(meta?.canonicalUrl || '') || canonicalStoryPostId(meta?.ogUrl || '');

const storyMatchesPostId = (story, postId) =>
  String(story?.post_id ?? '') === String(postId) ||
  (typeof story?.wwwURL === 'string' && canonicalStoryPostId(story.wwwURL) === String(postId));

// The shared pfbid can differ from the page's own permalink. Only use
// node_v2 as a fallback after searching all blocks for an exact match.
function getPostJson(jsonBlocks, postId, canonicalPostId) {
  if (!postId) {
    const legacy = jsonBlocks.find(block => hasKeys(block.parsed, "i18n_reaction_count"));
    if (legacy) return legacy.parsed;
  }
  const permalinks = [];
  for (const { parsed, json } of jsonBlocks) {
    if (json && !json.includes("story")) continue;
    const root = getRootNode(parsed);
    const story = root?.content?.story;
    if (!story) continue;
    if ((postId && storyMatchesPostId(story, postId)) ||
        (canonicalPostId && storyMatchesPostId(story, canonicalPostId))) return parsed;
    if (postId?.startsWith("pfbid") && findFirstByKey(parsed, "data")?.node_v2?.comet_sections === root) {
      permalinks.push(parsed);
    }
  }
  if (permalinks.length === 1) return permalinks[0];
  throw new Error("cannot find post json");
}

function getRootNode(postJson) {
  const data = findFirstByKey(postJson, "data");
  if (data?.content?.story && data.comet_ufi_summary_and_actions_renderer) return data;
  return data?.node_v2?.comet_sections || data?.node?.comet_sections ||
    findFirstByKey(findFirstByKey(postJson, "group_hoisted_feed"), "comet_sections");
}

// Match feedback against the URL, canonical permalink, and numeric story ID.
function getInteractionCounts(postJson, ...ids) {
  const targets = new Set(ids.filter(id => id != null).map(String));
  const renderers = findAllByKey(postJson, "comet_ufi_summary_and_actions_renderer")
    .filter(renderer => renderer?.feedback);
  const focal = renderers.find(r => targets.has(String(r.feedback.subscription_target_id))) ||
    (!targets.size || (renderers.length === 1 && renderers[0].feedback.subscription_target_id == null)
      ? renderers[0] : null);
  const fb = focal?.feedback;
  if (!fb) return { likes: null, comments: null, shares: null };

  const adaptive = fb.adaptive_ufi_action_renderers;
  const firstCount = (key, read) => {
    if (!Array.isArray(adaptive)) return null;
    for (const item of adaptive) {
      const count = read(findFirstByKey(item, key));
      if (count != null) return count;
    }
  };
  const summary = findFirstByKey(focal, "comments_count_summary_renderer");
  const comments = firstCount("comment_rendering_instance", n => n?.comments?.total_count)
    ?? fb.total_comment_count ?? fb.comment_rendering_instance?.comments?.total_count
    ?? findFirstByKey(summary, "comment_rendering_instance")?.comments?.total_count;
  const shares = firstCount("share_count", n => n?.count) ?? fb.share_count?.count
    ?? (typeof fb.share_count !== "object" ? fb.share_count : null) ?? fb.i18n_share_count;
  const likes = firstCount("reaction_count", n => n?.count)
    ?? fb.reaction_count?.count ?? fb.i18n_reaction_count;
  return { likes: humanFormat(likes), comments: humanFormat(comments), shares: humanFormat(shares) };
}

function getGroupNameFromJson(jsonBlocks) {
  for (const block of jsonBlocks) {
    if (hasKeys(block.parsed, 'group_member_profiles', 'formatted_count_text')) {
      const groupObjects = findAllByKey(block.parsed, 'group');
      for (const groupObj of groupObjects) {
        if (groupObj && typeof groupObj === 'object' && 'name' in groupObj) {
          return groupObj.name;
        }
      }
    }
  }
  return null;
}

function extractAuthorAndText(rootNode) {
  const result = { authorName: null, text: '', imageLinks: [], videoLinks: [], postUrl: null };

  try {
    const story = rootNode?.content?.story;
    if (!story) return result;

    if (story.actors && story.actors.length > 0) {
      result.authorName = story.actors[0].name || null;
    }

    if (story.message && story.message.text) {
      result.text = story.message.text;
    }

    result.postUrl = story.wwwURL || null;

    const linkCard = extractLinkCard(story);
    if (linkCard.url) {
      result.text += linkCard.title ? `\n🔗 ${linkCard.title}: ${linkCard.url}` : `\n🔗 ${linkCard.url}`;
    }

    const extractMediaFromStory = (storyNode) => {
      const imgs = [];
      const vids = [];

      const allAttachments = findAllByKey(storyNode, 'attachment');
      for (const attachmentSet of allAttachments) {
        const hasSubattachments = Object.keys(attachmentSet).some(k => k.endsWith('subattachments'));

        if (hasSubattachments) {
          const subsets = Object.entries(attachmentSet)
            .filter(([k, v]) => k.endsWith('subattachments') && v && v.nodes)
            .map(([_, v]) => v);

          if (subsets.length > 0) {
            const maxImageCount = Math.max(...subsets.map(s => s.nodes?.length || 0));
            const validSubsets = subsets.filter(subset =>
              subset.nodes?.length === maxImageCount &&
              findAllByKey(subset, 'viewer_image').length > 0
            );

            if (validSubsets.length > 0) {
              const viewerImages = findAllByKey(validSubsets[0], 'viewer_image');
              for (const img of viewerImages) {
                if (img && img.uri && !imgs.includes(img.uri)) {
                  imgs.push(img.uri);
                }
              }
            }
          }
        } else if (attachmentSet.media && !JSON.stringify(attachmentSet).includes("'__typename': 'Sticker'")) {
          const photoImages = findAllByKey(attachmentSet, 'photo_image');
          for (const img of photoImages) {
            if (img && img.uri && !imgs.includes(img.uri)) {
              imgs.push(img.uri);
            }
          }
        }

        const candidates = videoCandidatesInNode(attachmentSet);
        if (candidates.length > 0 && !vids.some((entry) => entry[0] === candidates[0])) {
          vids.push(candidates);
        }
      }

      if (imgs.length === 0) {
        const resolvers = findAllByKey(storyNode, 'comet_photo_attachment_resolution_renderer');
        for (const resolver of resolvers) {
          if (resolver.image && resolver.image.uri && !imgs.includes(resolver.image.uri)) {
            imgs.push(resolver.image.uri);
          }
        }
      }

      if (imgs.length === 0) {
        const linkCardImage = extractLinkCardImage(storyNode);
        if (linkCardImage) imgs.push(linkCardImage);
      }

      return { imgs, vids };
    };

    const mainMedia = extractMediaFromStory(story);
    result.imageLinks.push(...mainMedia.imgs);
    result.videoLinks.push(...mainMedia.vids);

    if (story.attached_story && story.attached_story.actors) {
      const attachedStory = story.attached_story;
      const sharedAuthor = attachedStory.actors?.[0]?.name || '';
      const sharedText = (attachedStory.message && attachedStory.message.text) ? attachedStory.message.text : '';

      if (sharedAuthor || sharedText) {
        result.text += `\n╰┈➤ ${sharedAuthor}\n${sharedText}`;
      }

      if (!result.postUrl && attachedStory.wwwURL) {
        result.postUrl = attachedStory.wwwURL;
      }

      const sharedLinkCard = extractLinkCard(attachedStory);
      if (sharedLinkCard.url) {
        result.text += sharedLinkCard.title ? `\n🔗 ${sharedLinkCard.title}: ${sharedLinkCard.url}` : `\n🔗 ${sharedLinkCard.url}`;
      }

      const sharedMedia = extractMediaFromStory(attachedStory);
      for (const img of sharedMedia.imgs) {
        if (!result.imageLinks.includes(img)) result.imageLinks.push(img);
      }
      for (const vid of sharedMedia.vids) {
        if (!result.videoLinks.some((entry) => entry[0] === vid[0])) result.videoLinks.push(vid);
      }
    }
  } catch (e) {
    console.error('[Facebook] Error in extractAuthorAndText:', e.message);
  }

  return result;
}

function extractLinkCard(postJson) {
  const attachments = findAllByKey(postJson, 'attachment');
  for (const attachment of attachments) {
    const target = attachment?.target;
    if (!target || typeof target !== 'object' || !target.external_url) continue;
    const titleObj = attachment.title_with_entities;
    return {
      title: titleObj && typeof titleObj === 'object' ? titleObj.text || '' : '',
      url: target.external_url,
    };
  }
  return { title: '', url: '' };
}

function extractLinkCardImage(postJson) {
  const attachments = findAllByKey(postJson, 'attachment');
  for (const attachment of attachments) {
    const media = attachment?.media;
    if (!media || typeof media !== 'object') continue;
    for (const imgKey of ['large_share_image', 'flexible_height_share_image']) {
      const img = media[imgKey];
      if (img && typeof img === 'object' && img.uri) return img.uri;
    }
  }
  return '';
}

function extractPostDate(rootNode) {
  try {
    const metadata = rootNode?.context_layout?.story?.comet_sections?.metadata;
    if (!metadata) return null;
    const creationTime = findFirstByKey(metadata, 'creation_time');
    if (creationTime != null) return parseInt(creationTime, 10);
  } catch (e) {}
  return null;
}

const ownerHasName = owner => typeof owner?.name === "string" && !!owner.name.trim();

function ownerFromNode(node) {
  const context = node?.short_form_video_context;
  const candidates = [context?.video_owner, node?.video_owner, node?.owner, node?.owning_profile,
    node?.owner_as_page, node?.actors?.[0]];
  for (const candidate of candidates) {
    if (ownerHasName(candidate)) return candidate;
    if (ownerHasName(candidate?.owner_as_page)) return candidate.owner_as_page;
  }
  // Search inside the selected video's own context, not sibling suggestions.
  return findAllByKey(context, "video_owner").find(ownerHasName) || null;
}

const blockMentionsId = (node, id) =>
  !!id && findAllByKey(node, "id").some(value => String(value) === String(id));

// Never recursively collect playback URLs under a matched video. A recommended
// video can itself be a descendant of the requested video, even inside a fragment.
function directVideoCandidates(node) {
  const progressive = node?.videoDeliveryResponseFragment?.videoDeliveryResponseResult?.progressive_urls;
  const legacy = node?.videoDeliveryLegacyFields;
  const urls = progressiveUrls(progressive);
  urls.push(legacy?.browser_native_hd_url, legacy?.browser_native_sd_url,
    node?.playable_url_quality_hd, node?.playable_url);
  return [...new Set(urls.filter(url => typeof url === "string" && /^https?:\/\//.test(url)))];
}

const directThumbnail = node =>
  node?.preferred_thumbnail?.image?.uri || node?.thumbnailImage?.uri || node?.image?.uri;

function videoDate(node) {
  const story = node?.creation_story;
  const metadata = story?.comet_sections?.metadata;
  const entry = Array.isArray(metadata) && metadata.find(item => item?.story?.creation_time);
  return Number(node?.creation_time || story?.creation_time || entry?.story?.creation_time) || null;
}

function findReelContentNode(blocks, videoId) {
  for (const { parsed } of blocks) {
    for (const story of findAllByKey(parsed, "creation_story")) {
      if (!story || (videoId && String(story.id) !== String(videoId))) continue;
      if (story.short_form_video_context || directVideoCandidates(story).length ||
          Array.isArray(story.attachments)) return story;
    }
  }
  return null;
}

function reelCounts(objects, id, instagram) {
  // Some pages split the reaction button and comment/share counts into
  // siblings of video.id. Check each field independently of object order.
  const feedback = [];
  for (const node of objects) {
    if (String(node.id) !== id && String(node.video?.id) !== id) continue;
    feedback.push(node.feedback, node.fb_reel_react_button?.story?.feedback);
    for (const value of Object.values(node)) {
      if (value?.id == null || String(value.id) === id) feedback.push(value?.feedback);
    }
  }
  const read = pick => humanFormat(feedback.filter(Boolean).map(pick).find(count => count != null));
  return {
    likes: read(f => f.unified_reactors?.count ?? f.reaction_count?.count ??
      f.cross_universe_feedback_info?.aggregated_reaction_count ?? f.cross_universe_feedback_info?.ig_reaction_count),
    comments: read(f => (instagram ? f.cross_universe_feedback_info?.ig_comment_count : null) ?? f.total_comment_count),
    shares: read(f => f.share_count?.count ?? f.share_count_reduced),
  };
}

function parseReelContent(jsonBlocks, videoId) {
  const story = findReelContentNode(jsonBlocks, videoId);
  const id = String(videoId || story?.id || "");
  const objects = jsonBlocks.flatMap(b => collectObjects(b.parsed));
  const targets = objects.filter(node => String(node.id) === id);
  const playable = targets.filter(node => directVideoCandidates(node).length);
  const delivery = playable.includes(story) ? story : playable[0];
  const videoCandidates = directVideoCandidates(delivery);
  if (!delivery || !id) throw new FacebookUnavailable("Requested Reel video unavailable");

  // In the newer page layout creation_story holds the file, while a second
  // attachment with the same media ID supplies the actor, caption and date.
  const ownerIds = new Set(playable.map(n => n.owner?.id ?? n.video_owner?.id)
    .filter(value => value != null).map(String));
  if (!story && ownerIds.size > 1) throw new FacebookUnavailable("Conflicting Reel uploaders");
  const contexts = objects.filter(node => Array.isArray(node.attachments) &&
    node.attachments.some(item => String(item?.media?.id) === id) &&
    ownerHasName(node.actors?.[0]) &&
    (!ownerIds.size || ownerIds.has(String(node.actors[0].id))));
  const caption = node => node.message?.text || node.message_preferred_body?.text;
  const actors = new Set(contexts.map(c => String(c.actors[0].id ?? c.actors[0].name)));
  const captions = new Set(contexts.map(caption).filter(Boolean));
  const context = actors.size === 1 && captions.size <= 1
    ? contexts.find(caption) || contexts[0] : null;
  const renderer = playable.find(n => n.comment_rendering_instance || n.feedback?.comment_rendering_instance);
  if (videoId && !story && !renderer && !context) {
    throw new FacebookUnavailable("Requested Reel not present on page");
  }
  const nodes = [story, renderer, context, ...targets].filter(Boolean);
  // Only legacy callers without a requested ID can use standalone metadata.
  if (!videoId) nodes.push(...objects);
  const owner = nodes.map(n => n === context ? n.actors[0] : ownerFromNode(n)).find(Boolean);
  const linked = objects.find(n => [n.video_id, n.videoId, n.videoID].some(v => String(v) === id) && caption(n));
  const isIg = owner?.__typename?.startsWith("InstagramUser");
  const url = nodes.map(n => n.short_form_video_context?.shareable_url)
    .find(link => link && (!videoId || targetVideoId(link) === id));
  return {
    authorName: isIg && owner.username ? "📷 @" + owner.username : owner?.name || null,
    text: nodes.map(caption).find(Boolean) || (linked && caption(linked)) || "",
    postUrl: url || null,
    postDate: nodes.map(videoDate).find(Boolean) || null,
    videoCandidates,
    thumbnail: nodes.map(directThumbnail).find(Boolean) || null,
    ...reelCounts(objects, id, isIg),
  };
}

function isGenericWatchFeed(page) {
  return !!page && /^\/watch\/?$/.test(page.pathname) && !page.searchParams.get("v");
}

function parseWatchContent(jsonBlocks, videoId, meta = {}) {
  const objects = jsonBlocks.flatMap(b => collectObjects(b.parsed));
  const data = objects.map(node => node.result?.data).filter(Boolean);
  const results = data.filter(n => hasKeys(n.feedback || n, "comment_rendering_instance", "video_view_count_renderer"));
  const matches = node => videoId && String(node.id) === String(videoId);
  const exact = results.find(matches);
  if (!exact && isGenericWatchFeed(facebookPageUrl(meta.canonicalUrl))) {
    throw new FacebookUnavailable("Facebook served the generic watch feed, not this video");
  }
  const content = exact || results.find(n => !n.id && matches(n.video || {})) ||
    (results.length === 1 && (!videoId || (!results[0].id && !results[0].video?.id)) ? results[0] : null);
  if (!content) throw new FacebookUnavailable("Requested Watch video unavailable");

  const targets = objects.filter(matches);
  const nodes = [content, ...targets];
  // Older viewer pages split delivery and time into ID-less result.data
  // attachments. Only consider those direct paths, never a related feed item.
  for (const result of data) {
    if ((result.id && !matches(result)) || (result.video?.id && !matches(result.video))) continue;
    for (const list of [result.attachments, result.video?.story?.attachments]) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item?.media && !item.media.id) nodes.push(item.media);
      }
    }
  }
  const media = nodes.find(n => directVideoCandidates(n).length);
  if (!media) throw new FacebookUnavailable("Requested Watch media unavailable");
  const standalone = jsonBlocks.find(b => b.parsed?.creation_time && !b.parsed.id);
  const feedback = content.feedback;
  return {
    authorName: nodes.map(ownerFromNode).find(Boolean)?.name || null,
    text: content.title?.text || "",
    videoCandidates: directVideoCandidates(media),
    thumbnail: nodes.map(directThumbnail).find(Boolean) || null,
    postDate: nodes.map(videoDate).find(Boolean) || videoDate(standalone?.parsed),
    likes: humanFormat(feedback?.reaction_count?.count),
    comments: humanFormat(feedback?.total_comment_count),
    shares: humanFormat(feedback?.share_count?.count ?? feedback?.share_count_reduced),
  };
}

function parseStoriesContent(jsonBlocks, rawUrl) {
  const path = facebookPageUrl(rawUrl)?.pathname;
  const requested = path?.match(/^\/stories\/(\d+)\/([^/]+)\/?$/);
  for (const block of jsonBlocks) {
    for (const bucket of collectObjects(block.parsed)) {
      const edges = bucket.unified_stories_with_notes?.edges;
      if (!Array.isArray(edges)) continue;
      if (requested && bucket.owner?.id != null && String(bucket.owner.id) !== requested[1]) continue;
      for (const edge of edges) {
        const node = edge?.node;
        const media = node?.attachments?.[0]?.media;
        if (!media) continue;
        const permalink = node.story_card_info?.permalink_info?.uri;
        if (requested) {
          const linkedPath = facebookPageUrl(permalink)?.pathname.replace(/\/$/, "");
          const idMatch = String(bucket.owner?.id) === requested[1] &&
            [node.id, media.id].some(id => String(id) === requested[2]);
          if (!idMatch && linkedPath !== path.replace(/\/$/, "")) continue;
        }
        const videoCandidates = directVideoCandidates(media);
        const preview = directThumbnail(media);
        if (!videoCandidates.length && !preview) continue;
        return {
          authorName: bucket.owner?.name || null,
          text: "",
          postUrl: permalink || null,
          postDate: Number(node.creation_time) || null,
          imageLinks: videoCandidates.length ? [] : [preview],
          videoCandidates,
          thumbnail: videoCandidates.length ? preview || null : null,
        };
      }
    }
  }
  throw new FacebookUnavailable("Story unavailable (expired or restricted)");
}

function usablePhoto(uri, targeted = false) {
  if (!uri || typeof uri !== "string") return false;
  try {
    const { protocol, hostname, pathname } = new URL(uri);
    if (!/^https?:$/.test(protocol) || hostname.startsWith("static.") || pathname.includes("/rsrc.php/")) return false;
    return targeted || !/\/(?:t39\.30808-1|t1\.30497-1|t39\.1997-6)\//.test(pathname);
  } catch {
    return false;
  }
}

function prefetchedPhoto(parsed, targeted = false) {
  for (const list of findAllByKey(parsed, "prefetch_uris_v2")) {
    if (!Array.isArray(list)) continue;
    const photo = list.find(item => usablePhoto(item?.uri, targeted));
    if (photo) return photo.uri;
  }
}

const numericId = value => /^\d+$/.test(String(value)) ? String(value) : null;

function photoImage(blocks, targetId) {
  const matches = [];
  const unknown = [];
  const fallback = [];
  for (const { parsed } of blocks) {
    const media = findAllByKey(parsed, "currMedia").filter(Boolean);
    const exact = media.filter(m => targetId && String(m.id) === targetId);
    if (exact.length) matches.push({ parsed, media: exact });
    const unbound = media.filter(m => !targetId || !numericId(m.id));
    unknown.push(...unbound);
    if (!media.length || unbound.length) fallback.push(parsed);
  }
  const imageOf = media => [media.image, media.viewer_image, media.photo_image]
    .find(image => usablePhoto(image?.uri, true))?.uri;
  // A profile picture is legitimate when it belongs to the requested photo.
  for (const { media } of matches) {
    for (const item of media) {
      const uri = imageOf(item);
      if (uri) return uri;
    }
  }
  for (const { parsed } of matches) {
    const uri = prefetchedPhoto(parsed, true);
    if (uri) return uri;
  }
  for (const item of unknown) {
    const uri = imageOf(item);
    if (uri) return uri;
  }
  for (const parsed of fallback) {
    const uri = prefetchedPhoto(parsed);
    if (uri) return uri;
  }
}

function photoFeedbackIds(data) {
  const ids = [];
  for (let node = data; node; node = node.container_story) {
    ids.push(node.id, node.photo_id, node.post_id, node.story_fbid);
    const storyId = b64DecodeAscii(node.creation_story?.id || "");
    if (storyId?.startsWith("S:_I")) ids.push(numericId(storyId.split(":").at(-1)));
  }
  return ids;
}

function parseSinglePhotoContent(jsonBlocks, photoId) {
  const dataNodes = jsonBlocks.flatMap(b => findAllByKey(b.parsed, "data"))
    .filter(d => d && typeof d === "object" && ("message_preferred_body" in d || d.container_story));
  const requested = numericId(photoId);
  const data = dataNodes.find(d => requested && numericId(d.id ?? d.photo_id) === requested) ||
    dataNodes.find(d => !requested || !numericId(d.id ?? d.photo_id)) || {};
  const targetId = requested || numericId(data.id ?? data.photo_id);
  const image = photoImage(jsonBlocks, targetId);
  if (!image) throw new FacebookUnavailable("Requested Facebook photo unavailable");

  const text = [data.message_preferred_body?.text, data.container_story?.message?.text, data.message?.text]
    .filter(t => typeof t === "string" && t.trim())
    .sort((a, b) => b.length - a.length)[0] || "";
  return {
    authorName: data.owner?.name || null,
    text: text.trim(),
    postDate: Number(data.created_time) || null,
    imageLinks: [image],
    ...getInteractionCounts(jsonBlocks.map(b => b.parsed), targetId, ...photoFeedbackIds(data)),
  };
}

// Facebook uses type=3 for both comment images and plain album photos.
function parsePhotocomContent(jsonBlocks, photoId) {
  const data = jsonBlocks.flatMap(b => findAllByKey(b.parsed, "result"))
    .map(result => result?.data).find(node => node?.attached_comment);
  if (!data) return parseSinglePhotoContent(jsonBlocks, photoId);

  const media = jsonBlocks.flatMap(b => findAllByKey(b.parsed, "currMedia")
    .filter(m => m?.attached_comment && usablePhoto(m.image?.uri, true))
    .map(m => ({ media: m, block: b.parsed })));
  const match = media.find(m => photoId && String(m.media.id) === String(photoId)) ||
    media.find(m => !photoId || !numericId(m.media.id));
  if (!match) throw new FacebookUnavailable("Requested comment photo unavailable");
  const feedback = match.media.attached_comment.feedback;
  const reactions = feedback?.unified_reactors?.count ?? findFirstByKey(match.block, "unified_reactors")?.count;
  return {
    authorName: (data.owner?.name || "") + " (💬)",
    text: data.attached_comment.preferred_body?.text || "",
    postUrl: feedback?.url || null,
    postDate: Number(data.created_time) || null,
    imageLinks: [match.media.image.uri],
    likes: humanFormat(reactions),
  };
}

const commentIdIn = (rawUrl) => {
  try {
    return new URL(rawUrl).searchParams.get('comment_id') || null;
  } catch {
    return null;
  }
};

/// FB comment `id` fields are base64 of `comment:<post_fbid>_<comment_fbid>`.
const b64DecodeAscii = (s) => {
  try {
    return Buffer.from(s, 'base64').toString('utf8');
  } catch {
    return null;
  }
};

const commentCandidateNodes = (parsed) => {
  const out = [];
  const accept = (node) => {
    if (node?.preferred_body && node?.author) out.push(node);
  };
  for (const edges of findAllByKey(parsed, 'edges')) {
    if (!Array.isArray(edges)) continue;
    for (const edge of edges) accept(edge?.node);
  }
  for (const key of ['comment', 'attached_comment']) {
    for (const node of findAllByKey(parsed, key)) accept(node);
  }
  return out;
};

const commentNodeMatches = (node, commentId) => {
  if (node.legacy_fbid != null && String(node.legacy_fbid) === commentId) return true;
  if (findAllByKey(node, "url").some(u => commentIdIn(u) === commentId)) return true;
  if (typeof node.id === 'string') {
    const decoded = b64DecodeAscii(node.id);
    if (decoded?.startsWith('comment:') && decoded.endsWith(`_${commentId}`)) return true;
  }
  return false;
};

/// facebed-rusty: parsers/comment.rs. Returns null (not an error) when the
/// comment isn't server-rendered — the caller then embeds the parent post.
function parseCommentContent(jsonBlocks, commentId) {
  if (!commentId) return null;

  let node = null;
  for (const b of jsonBlocks) {
    node = commentCandidateNodes(b.parsed).find((n) => commentNodeMatches(n, commentId));
    if (node) break;
  }
  if (!node) return null;

  const videoCandidates = videoCandidatesInNode(node);
  const permalink =
    findAllByKey(node, 'url').find(
      u => commentIdIn(u) === commentId && facebookPageUrl(u)
    ) || null;
  const reactions = node.reactors?.count ?? findFirstByKey(node, 'unified_reactors')?.count;

  return {
    authorName: `${node.author?.name || ''} (💬)`,
    text: node.preferred_body?.text || '',
    postUrl: permalink,
    postDate: node.created_time != null ? parseInt(node.created_time, 10) : null,
    imageLinks: videoCandidates.length > 0 ? [] : extractImagesFromJson(node),
    videoCandidates,
    thumbnail: videoCandidates.length > 0 ? thumbnailInNode(node) : null,
    likes: reactions != null ? humanFormat(reactions) : null,
  };
}

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

const getBaseHeaders = () => ({
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Accept-Encoding": "gzip, deflate, br",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "max-age=0",
  Cookie: process.env.FB_COOKIES || "",
  Dpr: "0.8",
  Pragma: "no-cache",
  "priority": "u=0, i",
  "Sec-Ch-Prefers-Color-Scheme": "dark",
  "sec-ch-ua": '"Chromium";v="150", "Not:A-Brand";v="24", "Google Chrome";v="150"',
  "sec-ch-ua-full-version-list": '"Chromium";v="150.0.0.0", "Not:A-Brand";v="24.0.0.0", "Google Chrome";v="150.0.0.0"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-model": "\"\"",
  "sec-ch-ua-platform": "\"Windows\"",
  "sec-ch-ua-platform-version": "\"10.0.0\"",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
  "User-Agent": USER_AGENT,
  "Viewport-Width": "2019",
});

const createSession = () => {
  return axios.create({
    timeout: REQUEST_TIMEOUT,
    headers: getBaseHeaders(),
    maxRedirects: 0,
    validateStatus: () => true,
  });
};

const validateCookies = () => {
  const cookies = process.env.FB_COOKIES;
  if (!cookies || cookies.trim() === "") {
    console.warn("[Facebook] FB_COOKIES not configured in .env");
    return false;
  }
  return true;
};

function normalizeRequest(rawUrl, base) {
  const page = facebookPageUrl(rawUrl, base);
  if (!page || !rawUrl) throw new FacebookUnavailable("Invalid Facebook redirect");
  if (/^\/(?:login|checkpoint|recover|consent)(?:[./]|$)/.test(page.pathname)) {
    throw new FacebookUnavailable("Facebook requires login or account verification");
  }
  // Only unwrap the incoming link. On Facebook's redirect destinations,
  // share_url can point back to the short link we just resolved.
  const wrapped = !base && extractShareUrl(page.href);
  const url = facebookPageUrl(wrapped || cleanFacebookUrl(page.href));
  if (isGenericWatchFeed(url)) {
    throw new FacebookUnavailable("Facebook served the generic watch feed, not this video");
  }
  if (!url || !isFacebookUrl(url.href)) throw new FacebookUnavailable("Unsupported Facebook link");
  const target = new URL(classifyFacebookUrl(url.href).url);
  target.searchParams.sort();
  return target.href;
}

function checkAvailable(html, meta) {
  const canonical = facebookPageUrl(meta.canonicalUrl, "https://www.facebook.com");
  const loginPage = /^\/(?:login|checkpoint)(?:[./]|$)/i.test(canonical?.pathname || "");
  const refresh = /<meta\b(?=[^>]*http-equiv=["']refresh["'])[^>]*content=["'][^"']*url\s*=\s*(?:https?:\/\/[^/]+)?\/(?:login|checkpoint)\b/i;
  const loginForm = /login_data|useCometLogInFormQuery/.test(html);
  const hasContent = /"i18n_reaction_count"|"comet_ufi_summary_and_actions_renderer"|"unified_reactors"|"currMedia"|"unified_stories_with_notes"/.test(html);
  if (loginPage || refresh.test(html) || (loginForm && !hasContent)) {
    throw new FacebookUnavailable("Facebook requires login or account verification");
  }
}

async function loadPage(session, url) {
  // Read every redirect explicitly. The next URL is validated and shares the
  // same cache entry as a direct link, including while that link is in flight.
  const response = await session.get(url);
  if (response.status >= 300 && response.status < 400) {
    return { redirect: normalizeRequest(response.headers?.location, url) };
  }
  if (response.status >= 400 || typeof response.data !== "string" || !response.data.trim()) {
    throw new FacebookUnavailable("Facebook page unavailable (" + response.status + ")");
  }
  const html = response.data;
  const info = extractMobilePostInfo(html);
  checkAvailable(html, info.meta);
  if (new URL(url).pathname.startsWith("/share/")) {
    for (const candidate of [info.meta.canonicalUrl, info.meta.ogUrl]) {
      if (!candidate) continue;
      const target = facebookPageUrl(candidate, url);
      if (target && isFacebookUrl(target.href) && !target.pathname.startsWith("/share/")) {
        return { redirect: normalizeRequest(candidate, url) };
      }
    }
    throw new FacebookUnavailable("Facebook share link did not resolve to a post");
  }
  return parsePage(session, url, html, info);
}

const parseEscapedString = (str) => {
  try {
    const cleaned = str.replace(/\\\//g, "/");
    return JSON.parse(`"${cleaned}"`);
  } catch {
    return str.replace(/\\\//g, "/");
  }
};

const decodeHtmlEntities = (str) => {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'");
};

const parseFeedImages = (html) => {
  const images = [];
  const feedImagePattern = /<img[^>]*data-imgperflogname="feedImage"[^>]*src="([^"]+)"[^>]*>/gi;
  const matches = [...html.matchAll(feedImagePattern)];
  
  for (const match of matches) {
    if (match[1]) {
      const url = decodeHtmlEntities(match[1]);
      if (url.includes('fbcdn.net') && !url.includes('emoji')) {
        images.push(url);
      }
    }
  }
  
  const altFeedImagePattern = /<img[^>]*src="([^"]+)"[^>]*data-imgperflogname="feedImage"[^>]*>/gi;
  const altMatches = [...html.matchAll(altFeedImagePattern)];
  
  for (const match of altMatches) {
    if (match[1]) {
      const url = decodeHtmlEntities(match[1]);
      if (url.includes('fbcdn.net') && !url.includes('emoji') && !images.includes(url)) {
        images.push(url);
      }
    }
  }
  
  return images;
};

const extractImagesFromJson = (postJson) => {
  const images = [];
  
  try {
    const allAttachments = findAllByKey(postJson, 'attachment');
    
    for (const attachmentSet of allAttachments) {
      const hasSubattachments = Object.keys(attachmentSet).some(k => k.endsWith('subattachments'));
      
      if (hasSubattachments) {
        const subsets = Object.entries(attachmentSet)
          .filter(([k, v]) => k.endsWith('subattachments') && v && v.nodes)
          .map(([_, v]) => v);
        
        if (subsets.length > 0) {
          const maxImageCount = Math.max(...subsets.map(s => s.nodes?.length || 0));
          const validSubsets = subsets.filter(subset => 
            subset.nodes?.length === maxImageCount && 
            findAllByKey(subset, 'viewer_image').length > 0
          );
          
          if (validSubsets.length > 0) {
            const viewerImages = findAllByKey(validSubsets[0], 'viewer_image');
            for (const img of viewerImages) {
              if (img && img.uri && !images.includes(img.uri)) {
                images.push(img.uri);
              }
            }
            if (images.length > 0) return images;
          }
        }
      } else if (attachmentSet.media && !JSON.stringify(attachmentSet).includes("'__typename': 'Sticker'")) {
        const photoImages = findAllByKey(attachmentSet, 'photo_image');
        for (const img of photoImages) {
          if (img && img.uri && !images.includes(img.uri)) {
            images.push(img.uri);
          }
        }
        if (images.length > 0) return images;
      }
    }
    
    const resolvers = findAllByKey(postJson, 'comet_photo_attachment_resolution_renderer');
    for (const resolver of resolvers) {
      if (resolver.image && resolver.image.uri && !images.includes(resolver.image.uri)) {
        images.push(resolver.image.uri);
      }
    }
    
    if (!images.length) {
      const prefetch = prefetchedPhoto(postJson);
      if (prefetch) images.push(prefetch);
    }
  } catch (e) {
    console.error('[Facebook] Error extracting images from JSON:', e.message);
  }
  
  return images;
};

const extractVideosFromJson = (postJson) => {
  const videos = [];
  for (const attachmentSet of findAllByKey(postJson, 'attachment')) {
    const candidates = videoCandidatesInNode(attachmentSet);
    if (candidates.length > 0 && !videos.some((entry) => entry[0] === candidates[0])) {
      videos.push(candidates);
    }
  }
  return videos;
};

const VIDEO_BLOCK_MARKERS = [
  'browser_native_hd_url',
  'browser_native_sd_url',
  'progressive_url',
  'video_view_count_renderer',
  'comment_rendering_instance',
  'i18n_reaction_count',
  'comet_ufi_summary_and_actions_renderer',
];

const parseMediaFromJsonBlocks = (html, blocks = getJsonBlocks(html)) => {
  const result = { images: [], videos: [] };

  // Video entries are candidate lists (best quality first), not bare URLs.
  const pushVideos = (parsed) => {
    const add = (entry) => {
      if (entry.length > 0 && !result.videos.some((existing) => existing[0] === entry[0])) {
        result.videos.push(entry);
      }
    };
    for (const entry of extractVideosFromJson(parsed)) add(entry);
    add(videoCandidatesInNode(parsed));
  };

  try {
    for (const block of blocks) {
      if (block.json.includes('i18n_reaction_count') ||
          block.json.includes('comet_ufi_summary_and_actions_renderer')) {
        const images = extractImagesFromJson(block.parsed);
        if (images.length > 0 && result.images.length === 0) {
          result.images.push(...images);
        }
      }

      if (block.json.includes('message_preferred_body') ||
          block.json.includes('container_story')) {
        for (const img of extractImagesFromJson(block.parsed)) {
          if (!result.images.includes(img)) result.images.push(img);
        }
      }

      if (VIDEO_BLOCK_MARKERS.some((marker) => block.json.includes(marker))) {
        pushVideos(block.parsed);
      }
    }

  } catch (e) {
    console.log('[Facebook] Error parsing media from JSON blocks:', e.message);
  }

  return result;
};

const parseProgressiveUrls = (html) => {
  try {
    const hdPattern = /"progressive_url"\s*:\s*"([^"]+)"[^}]*?"metadata"\s*:\s*\{\s*"quality"\s*:\s*"HD"\s*}/g;
    const hdMatches = [...html.matchAll(hdPattern)];
    
    for (const match of hdMatches) {
      if (match[1]) {
        const url = parseEscapedString(match[1]);
        if (url && url.includes('fbcdn.net') && (url.includes('.mp4') || url.includes('/v/'))) {
          return url;
        }
      }
    }

    const sdPattern = /"progressive_url"\s*:\s*"([^"]+)"[^}]*?"metadata"\s*:\s*\{\s*"quality"\s*:\s*"SD"\s*}/g;
    const sdMatches = [...html.matchAll(sdPattern)];
    
    for (const match of sdMatches) {
      if (match[1]) {
        const url = parseEscapedString(match[1]);
        if (url && url.includes('fbcdn.net') && (url.includes('.mp4') || url.includes('/v/'))) {
          return url;
        }
      }
    }

    const arrayPattern = /"progressive_urls"\s*:\s*\[([\s\S]*?)]/g;
    const arrayMatches = [...html.matchAll(arrayPattern)];
    
    for (const arrayMatch of arrayMatches) {
      const block = arrayMatch[1];
      
      const urlPattern = /"progressive_url"\s*:\s*"([^"]+)"/g;
      const qualityPattern = /"quality"\s*:\s*"(HD|SD)"/g;
      
      const urls = [...block.matchAll(urlPattern)].map(m => parseEscapedString(m[1]));
      const qualities = [...block.matchAll(qualityPattern)].map(m => m[1]);
      
      for (let i = 0; i < urls.length && i < qualities.length; i++) {
        if (qualities[i] === "HD" && urls[i] && urls[i].includes('fbcdn.net')) {
          return urls[i];
        }
      }
      
      for (let i = 0; i < urls.length && i < qualities.length; i++) {
        if (qualities[i] === "SD" && urls[i] && urls[i].includes('fbcdn.net')) {
          return urls[i];
        }
      }
      
      for (const url of urls) {
        if (url && url.includes('fbcdn.net')) {
          return url;
        }
      }
    }

    return null;
  } catch (error) {
    console.error("[Facebook] Error parsing progressive URLs:", error.message);
    return null;
  }
};

const parseVideoUrl = (html) => {
  const urlPattern =
    /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&\/=]*)/;

  const progressiveUrlResult = parseProgressiveUrls(html);
  if (progressiveUrlResult) {
    return progressiveUrlResult;
  }

  const hdMatch = html.match(/"browser_native_hd_url":"(([^\\"]|\\.)*)"/);
  if (hdMatch && hdMatch[1] && !hdMatch[1].includes("null")) {
    const parsed = parseEscapedString(hdMatch[1]);
    const extracted = parsed.match(urlPattern);
    if (extracted) {
      console.log('[Facebook] Found HD video URL');
      return extracted[0];
    }
  }

  const sdMatch = html.match(/"browser_native_sd_url":"(([^\\"]|\\.)*)"/);
  if (sdMatch && sdMatch[1] && !sdMatch[1].includes("null")) {
    const parsed = parseEscapedString(sdMatch[1]);
    const extracted = parsed.match(urlPattern);
    if (extracted) {
      console.log('[Facebook] Found SD video URL (HD not available)');
      return extracted[0];
    }
  }

  return null;
};

const fetchPhotoUrl = async (url, session) => {
  try {
    const response = await session.get(url);
    const match = response.data.match(/"image":{"uri":"(([^\\"]|\\.)*)"/);
    if (match && match[1]) {
      return parseEscapedString(match[1]);
    }
    return null;
  } catch (error) {
    console.error("[Facebook] Error fetching photo:", error.message);
    return null;
  }
};

const parseAttachments = async (html, blocks, session) => {
  const attachments = [];
  const urlPattern =
    /^https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&\/=]*)/;

  // Entries are either a URL string (images) or a candidate list (videos).
  const firstUrl = (entry) => (Array.isArray(entry) ? entry[0] : entry);

  const jsonMedia = parseMediaFromJsonBlocks(html, blocks);

  if (jsonMedia.videos.length > 0) {
    for (const videoEntry of jsonMedia.videos) {
      if (!attachments.some((a) => firstUrl(a) === firstUrl(videoEntry))) {
        attachments.push(videoEntry);
      }
    }
  }

  if (jsonMedia.images.length > 0) {
    for (const imageUrl of jsonMedia.images) {
      if (!attachments.includes(imageUrl)) {
        attachments.push(imageUrl);
      }
    }
  }
  
  const hasVideoFromJson = jsonMedia.videos.length > 0;
  
  if (!hasVideoFromJson) {
    console.log('[Facebook] No videos from JSON parsing, trying regex fallback for videos');
    const videoUrl = parseVideoUrl(html);
    if (videoUrl && !attachments.includes(videoUrl)) {
      attachments.unshift(videoUrl);
    }
  }
  
  if (attachments.length > 0) {
    const videoCount = attachments.filter((entry) => {
      const url = firstUrl(entry);
      return url.includes('/v/') || url.includes('/o1/v/') || url.includes('.mp4');
    }).length;
    const imageCount = attachments.length - videoCount;
    console.log(`[Facebook] Found ${videoCount} videos, ${imageCount} images`);
    return attachments.filter((url) => url !== null);
  }

  console.log('[Facebook] No media found, falling back to full regex methods');

  const postIdMatch = html.match(/"post_id":"(\d+)"/);
  const postId = postIdMatch ? postIdMatch[1] : null;

  const videoUrl = parseVideoUrl(html);
  if (videoUrl) {
    attachments.push(videoUrl);
  }

  let photoIds = [];

  const att1 = html.match(/\\\\"photo_attachments_list\\\\":\[([^\]]+)/);
  const att2 = html.match(/\\\\"photo_attachments_list\\\\":\\\\([^\]^,]+)/);
  const att3 = html.match(/"photo_image":{"uri":"([^"]+)"/);

  let attString = "";
  if (att1) attString += att1[1];
  if (att2) attString += att2[1];

  if (att3 && !att1 && !att2) {
    const directUrl = parseEscapedString(att3[1]);
    if (urlPattern.test(directUrl)) {
      attachments.push(directUrl);
    }
  }

  const vid3 = html.match(/"video_id":"(\d+)"/);
  const videoIds = vid3 ? [vid3[1]] : [];

  const allIds = attString.match(/\d+/g) || [];
  photoIds = allIds.filter((id) => !videoIds.includes(id));

  if (photoIds.length > 0 && postId) {
    const photoPromises = photoIds.map((fbid) => {
      const photoUrl = `https://www.facebook.com/photo/?fbid=${fbid}&set=pcb.${postId}`;
      return fetchPhotoUrl(photoUrl, session);
    });

    const photoUrls = await Promise.all(photoPromises);
    attachments.push(...photoUrls.filter((url) => url !== null));
  }

  if (urlPattern.test(attString)) {
    attachments.push(attString);
  }

  const hasImages = attachments.some((entry) => firstUrl(entry).match(/\.(png|webp|jpg|jpeg|gif)/i) !== null);
  
  if (!hasImages && !videoUrl) {
    const feedImages = parseFeedImages(html);
    if (feedImages.length > 0) {
      attachments.push(...feedImages);
    }
  }

  return attachments.filter((url) => url !== null);
};

function checkMediaUrl({ protocol, hostname, port }) {
  if (!/^https?:$/.test(protocol) || port ||
      !/(^|\.)(?:facebook\.com|fbcdn\.net|fbsbx\.com|cdninstagram\.com)$/i.test(hostname)) {
    throw new Error("Invalid Facebook media destination");
  }
}

// Facebook's CDN can transcode a file without changing its URL suffix.
const MEDIA_EXTENSIONS = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/gif", "gif"], ["image/webp", "webp"],
  ["video/mp4", "mp4"], ["video/quicktime", "mov"], ["video/webm", "webm"],
]);

const downloadOne = async (url) => {
  try {
    const parsed = new URL(url);
    checkMediaUrl(parsed);
    const response = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: REQUEST_TIMEOUT,
      maxContentLength: MAX_FILE_SIZE,
      beforeRedirect: checkMediaUrl,
      headers: { "User-Agent": USER_AGENT },
    });
    const buffer = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
    if (buffer.length > MAX_FILE_SIZE) return { tooLarge: true };
    const mime = response.headers?.["content-type"]?.split(";")[0].trim().toLowerCase();
    const extension = MEDIA_EXTENSIONS.get(mime) ||
      parsed.pathname.match(/\.(png|webp|jpe?g|gif|mp4|mov|webm)\b/i)?.[1] ||
      (parsed.pathname.includes("/v/") ? "mp4" : "jpg");
    return { buffer, extension, tooLarge: false };
  } catch (error) {
    // Axios stops reading as soon as the byte limit is crossed. Preserve the
    // same lower-quality retry and skipped-file count as a completed download.
    if (error.message.includes("maxContentLength size")) return { tooLarge: true };
    console.error("[Facebook] Error downloading media:", error.message);
    return null;
  }
};

/// Try quality candidates in order; first one under MAX_FILE_SIZE wins.
/// Accepts a bare URL (images) or an ordered candidate list (videos).
const downloadMedia = async (candidates) => {
  const urls = (Array.isArray(candidates) ? candidates : [candidates]).filter(Boolean);
  let oversized = null;
  for (const url of urls) {
    const result = await downloadOne(url);
    if (!result) continue;
    if (!result.tooLarge) return result;
    oversized = result;
    console.warn("[Facebook] Candidate over size limit, trying lower quality");
  }
  return oversized;
};

const escapeMarkdown = (text) => {
  if (!text) return "";
  const replacements = {
    "*": "\\*",
    _: "\\_",
    "~": "\\~",
    "|": "\\|",
    "`": "\\`",
    ">": "\\>",
  };
  let escaped = text;
  for (const [char, replacement] of Object.entries(replacements)) {
    escaped = escaped.split(char).join(replacement);
  }
  return escaped;
};

function parseTarget(routed, blocks, info) {
  const { url, kind } = routed;
  const parsed = new URL(url);
  const photoId = parsed.searchParams.get("fbid");
  switch (kind) {
    case "reel": return parseReelContent(blocks, targetVideoId(url));
    case "watch": return parseWatchContent(blocks, targetVideoId(url), info.meta);
    case "stories": return parseStoriesContent(blocks, url);
    case "photo": return parseSinglePhotoContent(blocks, photoId);
    case "photocom": return parsePhotocomContent(blocks, photoId);
    case "comment": {
      const comment = parseCommentContent(blocks, commentIdIn(url));
      if (comment) return comment;
      // Deep replies aren't always server-rendered. Dispatch the parent as its
      // own URL type (including Reels and photos), reusing the page if possible.
      parsed.searchParams.delete("comment_id");
      parsed.searchParams.delete("reply_comment_id");
      const parent = classifyFacebookUrl(parsed.href);
      try {
        return parseTarget(parent, blocks, info);
      } catch {
        return { redirect: normalizeRequest(parent.url) };
      }
    }
    default: {
      const postId = extractPostId(url);
      const canonical = canonicalPagePostId(info.meta);
      const root = getRootNode(getPostJson(blocks, postId, canonical));
      const story = root.content?.story;
      if (!story) throw new Error("Missing Facebook story");
      return {
        ...extractAuthorAndText(root),
        ...getInteractionCounts(root, postId, canonical, story.post_id),
        postDate: extractPostDate(root),
        groupName: getGroupNameFromJson(blocks) || info.groupName,
        allowMarkdown: isGroupPostUrl(url),
      };
    }
  }
}

async function parsePage(session, url, html, info) {
  const routed = classifyFacebookUrl(url);
  const blocks = getJsonBlocks(html);
  let post;
  try {
    post = parseTarget(routed, blocks, info);
  } catch (error) {
    if (error instanceof FacebookUnavailable) throw error;
    // Keep the legacy HTML fallback for older pages. A feed with a different
    // story, or an empty hydration shell, is not evidence of this post.
    const postId = extractPostId(url);
    const conflicting = blocks.some(b =>
      /"creation_story"|"unified_stories_with_notes"/.test(b.json) ||
      findAllByKey(b.parsed, "post_id").some(id => String(id) !== postId));
    const legacyMedia = /"photo_image"|"viewer_image"|photo_attachments_list|feedImage|"browser_native_(hd|sd)_url"|"progressive_url"/.test(html);
    const matchingPreview = postId && canonicalPagePostId(info.meta) === postId &&
      (info.meta.ogDescription || info.meta.ogImage);
    if (conflicting || (!legacyMedia && !matchingPreview)) {
      throw new FacebookUnavailable("Requested Facebook post unavailable");
    }
    const match = html.match(/"message":{"text":"(([^\\"]|\\.)*)"/);
    const text = match?.[1] && match[1] !== "Explore more in Video"
      ? parseEscapedString(match[1]) : info.description;
    const media = await parseAttachments(html, blocks, session);
    if (!media.length && usablePhoto(info.thumbnailUrl)) media.push(info.thumbnailUrl);
    post = { text, imageLinks: media, groupName: info.groupName };
  }
  if (post.redirect) return post;

  const videos = post.videoLinks || (post.videoCandidates?.length ? [post.videoCandidates] : []);
  const images = post.imageLinks || [];
  const entries = new Map();
  for (const entry of [...videos, ...images]) {
    const first = Array.isArray(entry) ? entry[0] : entry;
    if (first && !entries.has(first)) entries.set(first, entry);
  }
  const downloads = await Promise.all([...entries.values()].map(downloadMedia));
  const files = downloads.filter(d => d?.buffer).map(({ buffer, extension }) => ({ buffer, extension }));
  const skippedLargeFiles = downloads.filter(d => d?.tooLarge).length;
  const postUrl = facebookPageUrl(post.postUrl)?.href || facebookPageUrl(info.url)?.href || url;
  const text = post.text?.trim() || "";
  let message = post.allowMarkdown ? text : escapeMarkdown(text);
  if (message.length > 727) message = message.slice(0, 727) + "... [View more](" + postUrl + ")";
  if (!files.length && !message && !skippedLargeFiles) throw new FacebookUnavailable("Facebook content unavailable");

  return {
    files, message, skippedLargeFiles, error: null,
    cacheable: downloads.every(Boolean),
    postInfo: {
      postType: info.postType,
      isVideo: info.isVideo,
      isPhoto: info.isPhoto,
      isGroupPost: info.isGroupPost,
      groupInfo: info.groupInfo,
      groupName: info.groupName,
      title: info.title,
      url: postUrl,
    },
    authorName: post.authorName || null,
    postDate: post.postDate ?? null,
    likes: post.likes ?? null,
    comments: post.comments ?? null,
    shares: post.shares ?? null,
    groupName: post.groupName || null,
    isReel: videos.length > 0 && images.length === 0,
  };
}

let currentSession;
function resetSession() {
  currentSession = null;
}

async function scrapePost(rawUrl) {
  const visited = new Set();
  let session;
  try {
    if (!validateCookies()) throw new FacebookUnavailable("Facebook cookies not configured");
    let url = normalizeRequest(rawUrl);
    if (currentSession?.cookies !== process.env.FB_COOKIES) {
      currentSession = { cookies: process.env.FB_COOKIES, client: createSession(), cache: new FacebookCache() };
    }
    session = currentSession;
    while (!visited.has(url) && visited.size < 8) {
      visited.add(url);
      const page = await session.cache.getOrLoad(url, () => loadPage(session.client, url));
      if (!page.redirect) {
        const { cacheable, ...result } = page;
        return result;
      }
      url = page.redirect;
    }
    throw new FacebookUnavailable("Facebook redirect loop");
  } catch (error) {
    for (const key of visited) session.cache.delete(key);
    return {
      files: [], message: "", error: error.message, skippedLargeFiles: 0,
      postInfo: null, authorName: null, postDate: null, likes: null, comments: null,
      shares: null, groupName: null, isReel: false,
    };
  }
}

const isFacebookUrl = (rawUrl) => {
  const parsed = facebookPageUrl(rawUrl);
  if (!parsed) return false;
  const { pathname: path, searchParams: query } = parsed;
  if (/^\/share\/(?:[prv]\/)?[\w-]+\/?$/.test(path)) return true;
  const { kind, url } = classifyFacebookUrl(parsed.href);
  if (kind === "watch" && path.startsWith("/watch")) return /^\d+$/.test(query.get("v") || "");
  if (kind === "photo" || kind === "photocom") return !!new URL(url).searchParams.get("fbid");
  if (kind === "comment") return /^\d+$/.test(query.get("comment_id") || "");
  if (kind !== "post") return true;
  return canonicalStoryPostId(url) != null;
};

const extractFacebookUrl = (content) => {
  if (/\|\|[^|]*facebook\.com[^|]*\|\|/.test(content)) {
    return null;
  }

  const urlPattern =
    /https?:\/\/(?:(?:www|m|mbasic|web)\.)?facebook\.com\/[^\s<>"{}|\\^`\[\]]+/gi;
  const matches = content.match(urlPattern);

  if (matches) {
    for (const raw of matches) {
      const url = raw.replace(/[.,!?;:)\]]+$/, "");
      if (isFacebookUrl(url)) return url;
    }
  }

  return null;
};

module.exports = {
  scrapePost,
  isFacebookUrl,
  extractFacebookUrl,
  validateCookies,
  resetSession,
  escapeMarkdown,
  parseMetaTags,
  extractMobilePostInfo,
  detectPostType,
  parseGroupPostUrl,
  extractGroupNameFromTitle,
  findFirstByKey,
  findAllByKey,
  hasKeys,
  getJsonBlocks,
  parseMediaFromJsonBlocks,
  cleanFacebookUrl,
  extractShareUrl,
  isGroupPostUrl,
  targetVideoId,
  classifyFacebookUrl,
  parseWatchContent,
  parseStoriesContent,
  parsePhotocomContent,
  parseSinglePhotoContent,
  commentIdIn,
  parseCommentContent,
  extractPostId,
  canonicalStoryPostId,
  getPostJson,
  getInteractionCounts,
  videoCandidatesInNode,
  videoLinkInNode,
  thumbnailInNode,
  findReelContentNode,
  ownerFromNode,
  blockMentionsId,
  parseReelContent,
};
