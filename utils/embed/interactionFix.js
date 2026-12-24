// /fix and the "Fix Embed" / "Extract Medias" message commands.
const { MessageFlags } = require("discord.js");
const store = require("./store");
const { translate } = require("./i18n");
const { findFixes, skipChannel, uploadLimit } = require("./pipeline");
const { compose, payloads } = require("./delivery");

async function fixForInteraction(interaction, { content, authorId, settings, extract }) {
  await interaction.deferReply();
  // Read only after deferring: a slow database must not expire the interaction.
  if (typeof settings === "function") settings = await settings();
  const lang = settings?.lang;
  const fail = async (key) => {
    // The deferred reply is public; replace it with a private one.
    await interaction.deleteReply();
    await interaction.followUp({ content: translate(key, lang), flags: MessageFlags.Ephemeral });
  };
  if (settings && skipChannel(settings, interaction.channelId)) return fail("no_fixes_found");

  const channel = interaction.channel;
  const filesizeLimit = interaction.attachmentSizeLimit || uploadLimit(interaction.guild);
  const { items } = await findFixes(content, {
    settings,
    channelId: interaction.channelId,
    isNsfw: !interaction.guildId || Boolean(channel?.nsfw || channel?.parent?.nsfw),
    filesizeLimit,
    extract,
  });
  if (!items.length) return fail("no_fixes_found");

  const composed = compose({ content, items, settings, channelId: interaction.channelId, mode: "interaction" });
  const [first, ...rest] = payloads(composed, filesizeLimit);
  const sent = [await interaction.editReply(first)];
  for (const payload of rest) sent.push(await interaction.followUp(payload));

  if (interaction.guildId) {
    for (const message of sent) {
      if (!message?.id) continue;
      await store.saveFixed({
        messageId: message.id,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        authorId,
        sendType: "interaction",
        fixes: [],
      });
    }
  }
}

async function fixTargetMessage(interaction, extract) {
  const target = interaction.targetMessage;
  return fixForInteraction(interaction, {
    content: target.content,
    authorId: target.author.id,
    settings: interaction.guildId ? () => store.getGuildSettings(interaction.guildId) : null,
    extract,
  });
}

module.exports = { fixForInteraction, fixTargetMessage };
