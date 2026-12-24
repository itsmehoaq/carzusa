const { Events } = require("discord.js");
const embedFixer = require("../utils/embedFixer");
const { extractFacebookUrl } = require("../utils/facebook");
const pipeline = require("../utils/embed/pipeline");
const delivery = require("../utils/embed/delivery");
const reposts = require("../utils/embed/twitterReposts");
const { handleWebhookReply } = require("../utils/embed/reactions");

const { DomainId } = embedFixer;
const WORKING_EMOJI = "⌛";

/** Facebook is handled by events/facebookFixer.js when it can scrape natively. */
const usesNativeFacebook = (settings) =>
  Boolean(process.env.FB_COOKIES?.trim()) && !settings.fix_methods[DomainId.FACEBOOK];

async function fixMessage(message, settings) {
  const nativeFacebook = usesNativeFacebook(settings);
  const extracting = settings.extract_media_channels.includes(message.channel.id);
  const reaction = extracting ? await message.react?.(WORKING_EMOJI).catch(() => null) : null;

  try {
    const { items } = await pipeline.findFixes(message.content, {
      settings,
      channelId: message.channel.id,
      isNsfw: Boolean(message.channel.nsfw || message.channel.parent?.nsfw),
      filesizeLimit: pipeline.uploadLimit(message.guild),
      excludedDomainIds: nativeFacebook ? [DomainId.FACEBOOK] : [],
    });
    if (!items.length) return false;

    const tweet = items.find((item) => item.domainId === DomainId.TWITTER);
    // The native Facebook handler replies to the original, so it has to stay.
    let allowReplace = !(nativeFacebook && extractFacebookUrl(message.content));
    if (tweet) {
      const warning = await reposts.checkRepost(message, tweet.url);
      if (warning) {
        try {
          await message.suppressEmbeds(true);
        } catch {}
        await message.reply({ embeds: [warning], allowedMentions: { repliedUser: true } });
        items.splice(items.indexOf(tweet), 1);
        if (!items.length) return true;
        // The repost warning points at this message, so it has to stay.
        allowReplace = false;
      }
    }

    const { mode, sent } = await delivery.deliver({ message, settings, items, allowReplace });
    if (tweet && mode === "delete_and_resend") await reposts.moveFirstPost(message, tweet.url, sent[0]);
    return true;
  } finally {
    await reaction?.users.remove().catch(() => {});
  }
}

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    if (!message.guild || pipeline.isOwnMessage(message)) return;

    try {
      // Skip the settings lookups for messages without a supported link.
      if (embedFixer.extractUrls(message.content).some(({ url }) => pipeline.isSupportedUrl(url))) {
        const settings = await pipeline.gate(message);
        if (settings && (await fixMessage(message, settings))) return;
      }
      await handleWebhookReply(message);
    } catch (error) {
      console.error("[EmbedFixer] Error:", error.message);
    }
  },
};
