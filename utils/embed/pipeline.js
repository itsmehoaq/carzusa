// Who gets fixed, and what each link turns into (cogs/fixer.py upstream).
const embedFixer = require("../embedFixer");
const store = require("./store");
const fetcher = require("./fetchInfo");
const downloader = require("./download");

const { DomainId, EXTRACTABLE_DOMAIN_IDS } = embedFixer;
const USERNAME_SUFFIX = " (Carzusa)";
const UPLOAD_LIMITS = { 2: 50, 3: 100 };
// Webhooks this process has sent through, so their messages are recognised even without the name suffix.
const ownWebhooks = new Set();

/** Guild upload limit in bytes. */
const uploadLimit = (guild) => (UPLOAD_LIMITS[guild?.premiumTier] || 10) * 1024 * 1024;

/** Whether this message was sent by this bot, directly or through its webhook. */
function isOwnMessage(message) {
  const botId = message.client?.user?.id;
  if (botId && message.author.id === botId) return true;
  return Boolean(message.webhookId) &&
    (ownWebhooks.has(message.webhookId) || (botId && message.applicationId === botId) || Boolean(message.author.username?.endsWith(USERNAME_SUFFIX)));
}

function skipChannel(settings, channelId) {
  if (settings.enable_fix_channels.length && !settings.enable_fix_channels.includes(channelId)) return true;
  return settings.disable_fix_channels.includes(channelId);
}

const matchesProxyTag = (content, { prefix, suffix }) =>
  content.trim().startsWith(prefix) && content.trim().endsWith(suffix);

/** Settings for a message that should be fixed, or null when it must be left alone. */
async function gate(message) {
  if (!message.guild || isOwnMessage(message)) return null;
  if (await store.isIgnored(message.author.id)) return null;
  const settings = await store.getGuildSettings(message.guild.id);
  if (skipChannel(settings, message.channel.id)) return null;
  if (message.author.bot) return settings.bot_visibility && roleAllowed(message, settings) ? settings : null;
  if (!roleAllowed(message, settings)) return null;
  const user = await store.getUserSettings(message.author.id);
  return user.proxy_tags.some((tag) => matchesProxyTag(message.content, tag)) ? null : settings;
}

function roleAllowed(message, settings) {
  const roles = message.member?.roles?.cache;
  if (!settings.whitelist_role_ids.length || !roles) return true;
  return settings.whitelist_role_ids.some((id) => roles.has(id));
}

/** True when the URL belongs to any supported site, whatever the server's settings. */
function isSupportedUrl(url) {
  return Boolean(embedFixer.findDomainForUrl(embedFixer.normalizeUrlForMatch(url), { enabledDomainIds: [DomainId.YOUTUBE] }));
}

async function extractMedia(domainId, cleanUrl, { spoiler, filesizeLimit }) {
  const info = await fetcher.post(domainId, cleanUrl);
  if (!info) return null;
  try {
    await info.load?.();
  } catch (error) {
    console.warn(`[EmbedFixer] Could not list media: ${error.message}`);
    return null;
  }
  const options = { headers: info.headers, limit: filesizeLimit };
  const medias = await downloader.downloadMedia(info.mediaUrls, { ...options, domainId, fallbacks: info.fallbacks });
  if (info.ugoira) {
    const file = await downloader.downloadUgoira(info.ugoira, options);
    medias.unshift(file ? { url: cleanUrl, file } : { url: cleanUrl });
    // Without ffmpeg there is nothing to upload, so fall back to the link fix.
    if (!file && medias.length === 1) return null;
  }
  if (!medias.length) return null;
  return {
    medias: medias.map((media) => ({ ...media, spoiler })),
    post: { authorMd: info.authorMd.replace(/\p{Extended_Pictographic}/gu, ""), content: info.content.slice(0, 2000) },
  };
}

/**
 * Work out what to do with each link.
 *
 * `extract`: null follows the channel settings, true only extracts media.
 * `settings` null means server defaults with nothing disabled (the /fix command).
 */
async function findFixes(content, {
  settings,
  channelId,
  isNsfw,
  filesizeLimit,
  extract = null,
  excludedDomainIds = [],
}) {
  const items = [];
  const options = {
    disabledDomainIds: settings?.disabled_domains,
    enabledDomainIds: settings?.enabled_domains,
    fixMethodIds: settings?.fix_methods,
    translationLang: settings?.translate_target_lang,
    excludedDomainIds,
  };

  for (const located of embedFixer.locateUrls(content)) {
    const cleanUrl = embedFixer.normalizeUrlForMatch(located.url);
    const match = embedFixer.findDomainForUrl(cleanUrl, options);
    if (!match) continue;
    const domainId = match.domain.id;

    const extractHere = extract === true || Boolean(
      settings?.extract_media_channels.includes(channelId) &&
      !settings.disable_extract_media_domains.includes(domainId),
    );
    if (extractHere && EXTRACTABLE_DOMAIN_IDS.includes(domainId)) {
      const spoiler = located.spoilered ||
        Boolean(isNsfw && settings && !settings.disable_image_spoilers.includes(channelId));
      const extracted = await extractMedia(domainId, cleanUrl, { spoiler, filesizeLimit });
      if (extracted) {
        items.push({ ...located, ...extracted, replacement: "", sauce: cleanUrl, domainId });
        continue;
      }
    }
    if (extract === true) continue;

    const fix = embedFixer.fixUrl(located.url, options);
    if (fix) items.push({ ...located, replacement: fix.fixedUrl, fix, domainId });
  }

  return { items };
}

module.exports = {
  USERNAME_SUFFIX,
  ownWebhooks,
  uploadLimit,
  isOwnMessage,
  skipChannel,
  gate,
  isSupportedUrl,
  findFixes,
};
