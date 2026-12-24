// Reactions on fixed messages: delete, switch service and notify the author.
const store = require("./store");
const { translate, DEFAULT_LANG } = require("./i18n");
const { ROTATE_EMOJI, nextFix, webhookFor, temporaryNotice } = require("./delivery");

function matchesEmoji(emoji, setting) {
  const customId = setting.match(/^<a?:\w+:(\d+)>$/)?.[1];
  return customId ? emoji.id === customId : !emoji.id && emoji.name === setting;
}

async function rotate(message, record, settings) {
  const first = record.fixes.find((fix) => nextFix(fix, settings.translate_target_lang));
  if (!first) return false;
  const fixes = record.fixes.map((fix) =>
    (fix.domainId === first.domainId && nextFix(fix, settings.translate_target_lang)) || fix);

  // Placeholders keep one URL that is a prefix of another from being rewritten twice.
  let content = message.content;
  const changed = fixes
    .map((fix, index) => ({ from: record.fixes[index].fixedUrl, to: fix.fixedUrl, key: `\u0000${index}\u0000` }))
    .filter((item) => item.from !== item.to)
    .sort((a, b) => b.from.length - a.from.length);
  for (const { from, key } of changed) content = content.split(from).join(key);
  for (const { to, key } of changed) content = content.split(key).join(to);
  if (content === message.content || content.length > 2000) return false;

  if (record.sendType === "webhook") {
    const webhook = await webhookFor(message.channel);
    await webhook.editMessage(message.id, {
      content,
      allowedMentions: { parse: [] },
      ...(message.channel.isThread() ? { threadId: message.channel.id } : {}),
    });
  } else {
    await message.edit({ content, allowedMentions: { parse: [], repliedUser: false } });
  }
  await store.saveFixed({ ...record, fixes });
  return true;
}

async function notifyAuthor(reaction, user, record) {
  const settings = await store.getUserSettings(record.authorId);
  if (!settings.notify_on_react) return;
  const author = await reaction.client.users.fetch(record.authorId);
  await author.send({
    content: translate("notify_on_react_msg", settings.lang || DEFAULT_LANG, {
      emoji: reaction.emoji.toString(),
      user: `<@${user.id}>`,
      message_link: `https://discord.com/channels/${record.guildId}/${record.channelId}/${record.messageId}`,
    }),
    allowedMentions: { parse: [] },
  });
}

async function handleReaction(reaction, user) {
  if (user.id === reaction.client.user.id) return;
  const record = await store.getFixed(reaction.message.id);
  if (!record) return;
  if (user.id !== record.authorId) return notifyAuthor(reaction, user, record).catch(() => {});

  const settings = await store.getGuildSettings(record.guildId);
  const deleting = !settings.disable_delete_reaction && matchesEmoji(reaction.emoji, settings.delete_msg_emoji);
  const rotating = settings.rotate_fix_reaction && !reaction.emoji.id && reaction.emoji.name === ROTATE_EMOJI;
  if (!deleting && !rotating) return;

  const message = reaction.message.partial ? await reaction.message.fetch() : reaction.message;
  if (deleting) {
    try {
      await message.delete();
      await store.deleteFixed([message.id]);
    } catch {
      await temporaryNotice(message.channel, translate("no_perms_to_delete_msg", settings.lang));
    }
    return;
  }
  try {
    if (await rotate(message, record, settings)) await reaction.users.remove(user.id).catch(() => {});
  } catch (error) {
    console.warn(`[EmbedFixer] Could not switch fix service: ${error.message}`);
  }
}

/** A reply to a webhook message would not ping its author, so mention them ourselves. */
async function handleWebhookReply(message) {
  const referencedId = message.reference?.messageId;
  if (!referencedId || !message.guild || message.author.bot || message.content.startsWith("$")) return;
  const record = await store.getFixed(referencedId);
  if (!record || record.sendType !== "webhook" || record.authorId === message.author.id) return;
  if (await store.isIgnored(message.author.id)) return;
  const settings = await store.getGuildSettings(message.guild.id);
  if (settings.disable_webhook_reply) return;
  try {
    const author = await message.client.users.fetch(record.authorId);
    if (author.bot) return;
    await message.reply({
      content: translate("replying_to", settings.lang, {
        user: `<@${record.authorId}>`,
        url: `https://discord.com/channels/${record.guildId}/${record.channelId}/${record.messageId}`,
      }),
      allowedMentions: { users: [record.authorId], repliedUser: false },
      flags: 1 << 12, // suppress notifications
    });
  } catch (error) {
    console.warn(`[EmbedFixer] Could not mention the replied-to author: ${error.message}`);
  }
}

module.exports = { handleReaction, handleWebhookReply, rotate, matchesEmoji };
