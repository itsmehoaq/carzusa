// Turns fixes into messages: reply, resend, or delete-and-resend through a webhook.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} = require("discord.js");
const embedFixer = require("../embedFixer");
const store = require("./store");
const { translate } = require("./i18n");
const { USERNAME_SUFFIX, ownWebhooks, uploadLimit } = require("./pipeline");

const ERROR_DELETE_AFTER = 10_000;
const TIP_DELETE_AFTER = 10_000;
const ROTATE_EMOJI = "🔄";
const TRANSLATE_TIP =
  "\n\n-# Did you know: adding `/en` to the end of the URL can translate the post to :flag_gb: English? ";
const NO_PINGS = { parse: [], repliedUser: false };

const later = (callback, ms) => setTimeout(callback, ms)?.unref?.();

function temporaryNotice(channel, content) {
  return Promise.resolve(channel.send?.({ content, allowedMentions: NO_PINGS }))
    .then((notice) => notice && later(() => notice.delete().catch(() => {}), ERROR_DELETE_AFTER))
    .catch(() => {});
}

/** Split on line breaks to fit Discord's message limit. */
function splitText(text, limit = 2000) {
  const chunks = [];
  let current = "";
  for (const line of text.split("\n")) {
    for (let start = 0; start === 0 || start < line.length; start += limit) {
      const part = line.slice(start, start + limit);
      if (current && current.length + part.length + 1 > limit) {
        chunks.push(current);
        current = part;
      } else current = current ? `${current}\n${part}` : part;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

/** At most 10 files and `limit` bytes per message. */
function batchFiles(files, limit) {
  const batches = [];
  let size = 0;
  for (const file of files) {
    const length = file.buffer?.length ?? file.size ?? 0;
    const batch = batches.at(-1);
    if (!batch || batch.length >= 10 || size + length > limit) {
      batches.push([file]);
      size = length;
    } else {
      batch.push(file);
      size += length;
    }
  }
  return batches;
}

const toAttachment = (file) => {
  const attachment = new AttachmentBuilder(file.buffer || file.url, { name: file.name });
  if (file.spoiler) attachment.setSpoiler(true);
  return attachment;
};

function linkButton(url, label) {
  if (!url || url.length > 512) return [];
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(label),
  )];
}

function tweetLine(item) {
  const { username } = embedFixer.twitterInfo(item.fix.cleanUrl);
  const url = item.fix.fixedUrl;
  const line = username === "i" ? `-# [Original Tweet](${url})` : `[Tweet ▸ @${username}](${url})`;
  return item.spoilered ? `||${line}||` : line;
}

/** Text, files and buttons shared by automatic fixes, /fix and the context menus. */
function compose({ content, items, settings, channelId, mode, replyingTo, attachments = [] }) {
  const lang = settings?.lang;
  const fixes = items.filter((item) => item.fix);
  const medias = items.flatMap((item) => item.medias || []);
  const sauces = items.map((item) => item.sauce).filter(Boolean);
  const tweetsOnly = mode === "reply" && !medias.length && fixes.length > 0 &&
    fixes.every((item) => item.domainId === embedFixer.DomainId.TWITTER);

  let text = tweetsOnly ? fixes.map(tweetLine).join("\n") : embedFixer.replaceLocated(content, items).trim();
  const files = [];
  const links = [];
  for (const media of medias) {
    if (media.file) files.push({ ...media.file, spoiler: media.spoiler });
    else links.push(media.spoiler ? `||${media.url}||` : media.url);
  }
  files.push(...attachments);

  if (settings && !settings.show_original_link_btn && fixes.some((item) => item.fix.hasAds)) {
    text = `-# ${translate("recommend_original_link_btn", lang)}\n${text}`;
  }
  if (settings?.show_post_content_channels.includes(channelId)) {
    for (const { post } of items) {
      if (post?.authorMd) text += `\n-# ${post.authorMd}`;
      if (post?.content) text += `\n${post.content}`;
    }
  }
  if (sauces.length > 1) text += `\n||${sauces.map((sauce) => `<${sauce}>`).join("\n")}||`;
  if (replyingTo) text = `${replyingTo}\n${text}`;
  if (links.length) text += `\n${links.join("\n")}`;
  // A reply keeps the original, so an over-long copy can be cut down to just the links.
  if (mode !== "delete_and_resend" && !medias.length && text.length > 2000) {
    text = fixes.map((item) => item.fix.fixedUrl).join("\n");
  }

  let components = [];
  if (sauces.length === 1) components = linkButton(sauces[0], translate("sauce", lang));
  else if (!sauces.length && settings?.show_original_link_btn && fixes.length) {
    components = linkButton(fixes[0].fix.cleanUrl, translate("original_link", lang));
  }

  const chunks = splitText(text.trim());
  return { chunks, files, components, tweetsOnly };
}

/** One payload per message needed for the text chunks and file batches. */
function payloads({ chunks, files, components }, filesizeLimit) {
  const batches = batchFiles(files, filesizeLimit);
  const count = Math.max(chunks.length, batches.length);
  return Array.from({ length: count }, (_, index) => {
    const payload = { allowedMentions: NO_PINGS };
    if (chunks[index]) payload.content = chunks[index];
    if (batches[index]) payload.files = batches[index].map(toAttachment);
    if (index === 0 && components.length) payload.components = components;
    return payload;
  });
}

/** Why deleting the original would lose something or fail; null when it is safe. */
function replaceBlocker(message, target, filesizeLimit) {
  if (message.stickers?.size || message.poll || message.hasThread || message.pinned) return "content";
  if ([...(message.attachments?.values() || [])].some((file) => file.size > filesizeLimit)) return "content";
  const parent = target.isThread?.() ? target.parent : target;
  if (typeof parent?.fetchWebhooks !== "function") return "content";
  const me = message.guild.members?.me;
  if (me && message.channel.permissionsFor?.(me)?.has(PermissionFlagsBits.ManageMessages) === false) return "no_perms_to_delete_msg";
  if (me && parent.permissionsFor?.(me)?.has(PermissionFlagsBits.ManageWebhooks) === false) return "no_perms_to_manage_webhooks";
  return null;
}

async function targetChannel(message, settings) {
  if (!settings.funnel_target_channel) return message.channel;
  try {
    const channel = await message.client.channels.fetch(settings.funnel_target_channel);
    // Never post outside the server, whatever an imported settings file says.
    return channel?.guildId === message.guild.id ? channel : message.channel;
  } catch {
    return message.channel;
  }
}

async function webhookFor(channel) {
  const parent = channel.isThread?.() ? channel.parent : channel;
  const me = channel.client.user;
  const webhooks = await parent.fetchWebhooks();
  const webhook = webhooks.find((hook) => hook.owner?.id === me.id && hook.token) ||
    await parent.createWebhook({
      name: me.username.replace(/discord|clyde/gi, "bot").slice(0, 80),
      avatar: me.displayAvatarURL(),
    });
  ownWebhooks.add(webhook.id);
  return webhook;
}

function webhookIdentity(message, settings, channel) {
  const name = (message.member?.displayName || message.author.displayName || message.author.username)
    .replace(/discord/gi, (word) => `${word.slice(0, -1)}ɗ`);
  const suffix = settings.hide_webhook_suffix ? "" : USERNAME_SUFFIX;
  return {
    username: `${name.slice(0, 80 - suffix.length)}${suffix}`,
    avatarURL: (message.member || message.author).displayAvatarURL(),
    flags: MessageFlags.SuppressNotifications,
    ...(channel.isThread?.() ? { threadId: channel.id } : {}),
  };
}

const storedFixes = (items) => items.filter((item) => item.fix).map((item) => ({
  originalUrl: item.url,
  cleanUrl: item.fix.cleanUrl,
  fixedUrl: item.fix.fixedUrl,
  domainId: item.fix.domainId,
  methodId: item.fix.fixMethodId,
}));

/** The next service that can handle this URL, or null if there is no other. */
function nextFix(fix, translationLang) {
  const domain = embedFixer.DOMAINS_BY_ID.get(fix.domainId);
  const site = embedFixer.findDomainForUrl(fix.cleanUrl, { enabledDomainIds: [fix.domainId] })?.website;
  if (!domain || !site) return null;
  const methods = domain.fixMethods.filter((method) => !site.skipMethodIds?.has(method.id));
  const current = methods.findIndex((method) => method.id === fix.methodId);
  for (let step = 1; step < methods.length; step++) {
    const method = methods[(current + step) % methods.length];
    const fixedUrl = embedFixer.applyFixMethod(fix.cleanUrl, method, domain, { translationLang, originalUrl: fix.originalUrl });
    if (fixedUrl && fixedUrl !== fix.fixedUrl) return { ...fix, fixedUrl, methodId: method.id };
  }
  return null;
}

async function addReaction(sent, emoji, removeAfter) {
  const reaction = await sent.react(emoji);
  if (removeAfter) later(() => reaction?.users.remove().catch(() => {}), removeAfter * 1000);
}

/** Remember a fixed message and offer the delete and switch-service reactions. */
async function register(sent, { message, settings, sendType, fixes = [] }) {
  if (!sent?.id) return;
  await store.saveFixed({
    messageId: sent.id,
    guildId: message.guild.id,
    channelId: sent.channelId || message.channel.id,
    authorId: message.author.id,
    sendType,
    fixes,
  });
  if (!sent.react) return;
  if (settings.rotate_fix_reaction && fixes.some((fix) => nextFix(fix, settings.translate_target_lang))) {
    await addReaction(sent, ROTATE_EMOJI, settings.remove_rotate_reaction_after).catch(() => {});
  }
  if (!settings.disable_delete_reaction) {
    await addReaction(sent, settings.delete_msg_emoji, settings.remove_delete_reaction_after).catch(async () => {
      await temporaryNotice(sent.channel, translate("add_reaction_error", settings.lang, { emoji: settings.delete_msg_emoji }));
    });
  }
}

async function replyingToLine(message, lang) {
  if (!message.reference?.messageId || !message.fetchReference) return null;
  try {
    const referenced = await message.fetchReference();
    const record = referenced.webhookId ? await store.getFixed(referenced.id) : null;
    const authorId = record?.authorId || (referenced.webhookId ? null : referenced.author.id);
    const user = !authorId || authorId === message.author.id
      ? referenced.member?.displayName || referenced.author.displayName || referenced.author.username
      : `<@${authorId}>`;
    return translate("replying_to", lang, { user, url: referenced.url });
  } catch {
    return null;
  }
}

/**
 * Send the fixed version of a message according to the server's and author's fix mode.
 * `allowReplace: false` forces a reply when something else still needs the original.
 */
async function deliver({ message, settings, items, allowReplace = true }) {
  const user = await store.getUserSettings(message.author.id);
  let mode = user.fix_mode || settings.fix_mode;
  const filesizeLimit = uploadLimit(message.guild);
  let target = message.channel;

  if (mode !== "reply") target = await targetChannel(message, settings);
  if (mode === "delete_and_resend") {
    const blocker = allowReplace ? replaceBlocker(message, target, filesizeLimit) : "content";
    if (blocker) {
      mode = "reply";
      target = message.channel;
      if (blocker !== "content") await temporaryNotice(message.channel, translate(blocker, settings.lang));
    }
  }
  // NSFW media must not be funnelled into a channel that is not age-restricted.
  if (target !== message.channel && message.channel.nsfw && !target.nsfw) target = message.channel;

  const attachments = mode === "delete_and_resend"
    ? [...(message.attachments?.values() || [])].map((file) => ({
      url: file.url, name: file.name, size: file.size, spoiler: file.spoiler,
    }))
    : [];
  const build = async () => compose({
    content: message.content,
    items,
    settings,
    channelId: message.channel.id,
    mode,
    attachments,
    replyingTo: mode === "delete_and_resend" ? await replyingToLine(message, settings.lang) : null,
  });
  let composed = await build();

  let webhook;
  if (mode === "delete_and_resend") {
    try {
      webhook = await webhookFor(target);
    } catch (error) {
      console.warn(`[EmbedFixer] Webhook unavailable: ${error.message}`);
      await temporaryNotice(message.channel, translate("failed_to_send_webhook", settings.lang));
      mode = "reply";
      target = message.channel;
      composed = await build();
    }
  }

  const fixes = storedFixes(items);
  const messages = payloads(composed, filesizeLimit);
  // Nothing to send means nothing may be deleted or hidden.
  if (!messages.length) return { mode, sent: [] };
  if (composed.tweetsOnly && messages.length === 1) messages[0].content += TRANSLATE_TIP;

  const send = (payload, index) => {
    if (mode === "delete_and_resend") return webhook.send({ ...payload, ...webhookIdentity(message, settings, target) });
    if (mode === "reply" && index === 0) return message.reply(payload);
    return target.send(payload);
  };

  const sentMessages = [];
  for (const [index, payload] of messages.entries()) {
    let sent;
    try {
      sent = await send(payload, index);
    } catch (error) {
      if (error.code !== 40005 || !payload.files) throw error;
      // Too large to upload after all: link the originals instead.
      const urls = items.flatMap((item) => item.medias || []).map((media) => media.url);
      const { files, ...rest } = payload;
      sent = await send({ ...rest, content: splitText([rest.content, ...urls].filter(Boolean).join("\n"))[0] }, index);
      sentMessages.push({ sent, sendType: mode === "delete_and_resend" ? "webhook" : mode });
      if (mode === "delete_and_resend" && attachments.length) mode = "reply"; // keep the uploads
      continue;
    }
    sentMessages.push({ sent, sendType: mode === "delete_and_resend" ? "webhook" : mode });
    if (composed.tweetsOnly && index === 0 && messages.length === 1 && sent?.edit) {
      const content = payload.content.slice(0, -TRANSLATE_TIP.length);
      later(() => sent.edit({ content }).catch(() => {}), TIP_DELETE_AFTER);
    }
  }

  // Only now that everything has been sent is it safe to touch the original.
  if (mode === "delete_and_resend") {
    try {
      await message.delete();
    } catch {
      await temporaryNotice(message.channel, translate("no_perms_to_delete_msg", settings.lang));
    }
  } else if (!settings.disable_embed_suppression) {
    try {
      await message.suppressEmbeds(true);
    } catch {}
  }

  for (const [index, { sent, sendType }] of sentMessages.entries()) {
    await register(sent, { message, settings, sendType, fixes: index === 0 ? fixes : [] });
  }
  return { mode, sent: sentMessages.map((entry) => entry.sent) };
}

module.exports = {
  ROTATE_EMOJI,
  compose,
  payloads,
  deliver,
  register,
  nextFix,
  splitText,
  batchFiles,
  replaceBlocker,
  webhookFor,
  temporaryNotice,
};
