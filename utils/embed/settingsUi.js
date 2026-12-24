// /settings and /user-settings panels, built from message components and modals.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { DOMAINS, DOMAINS_BY_ID, DomainId, EXTRACTABLE_DOMAIN_IDS } = require("../embedFixer");
const store = require("./store");
const { DEFAULT_LANG, LANGS, translate } = require("./i18n");

const GUILD_SETTINGS = [
  "lang", "fix_mode", "choose_fix_service", "disable_fixes",
  "extract_media_channels", "disable_extract_media_domains", "show_post_content_channels", "disable_image_spoilers",
  "disable_fix_channels", "enable_fix_channels", "whitelist_role_ids", "funnel_target_channel",
  "bot_visibility", "disable_webhook_reply", "show_original_link_btn", "disable_embed_suppression",
  "hide_webhook_suffix", "disable_delete_reaction", "delete_msg_emoji", "rotate_fix_reaction", "remove_reactions_after",
];
const TOGGLES = new Set([
  "bot_visibility", "disable_webhook_reply", "show_original_link_btn", "disable_embed_suppression",
  "hide_webhook_suffix", "disable_delete_reaction", "rotate_fix_reaction",
]);
const CHANNEL_LISTS = new Set([
  "extract_media_channels", "show_post_content_channels", "disable_image_spoilers",
  "disable_fix_channels", "enable_fix_channels",
]);
const CHANNEL_TYPES = [
  ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildStageVoice,
  ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread,
];
const EPHEMERAL = MessageFlags.Ephemeral;

const row = (component) => new ActionRowBuilder().addComponents(component);

const stringSelect = (customId, options, { min = 1, max = 1 } = {}) =>
  new StringSelectMenuBuilder().setCustomId(customId).setMinValues(min).setMaxValues(max).addOptions(options);

const button = (customId, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);

function listing(title, lines) {
  let text = `\n\n**${title}**`;
  for (const [index, line] of lines.entries()) {
    if (text.length + line.length > 1500) return `${text}\n… +${lines.length - index}`;
    text += `\n- ${line}`;
  }
  return lines.length ? text : `${text}\n—`;
}

const fixModeOptions = (lang, current, followServer) => [
  ...(followServer ? [{ label: translate("fix_mode_follow_server", lang), value: "follow", default: !current }] : []),
  ...store.FIX_MODES.map((mode) => ({
    label: translate(`fix_mode_${mode}`, lang),
    description: translate(`fix_mode_${mode}_desc`, lang).slice(0, 100),
    value: mode,
    default: current === mode,
  })),
];

const domainOptions = (domains, isSelected) =>
  domains.map((domain) => ({ label: domain.name, value: String(domain.id), default: isSelected(domain) }));

const langOptions = (current) =>
  Object.entries(LANGS).map(([value, label]) => ({ label, value, default: value === (current || DEFAULT_LANG) }));

function fixServiceRows(settings, domainId) {
  const domain = DOMAINS_BY_ID.get(domainId);
  const chosen = settings.fix_methods[domainId];
  const fallback = domain.fixMethods.find((method) => method.isDefault) || domain.fixMethods[0];
  const native = domainId === DomainId.FACEBOOK;
  const methods = domain.fixMethods.map((method) => ({
    label: method.name,
    value: String(method.id),
    default: chosen ? method.id === chosen : !native && method === fallback,
  }));
  if (native) methods.unshift({ label: "Carzusa native (needs FB_COOKIES)", value: "default", default: !chosen });
  return [
    row(stringSelect("ef:g:domain:choose_fix_service", domainOptions(DOMAINS, (item) => item.id === domainId))),
    row(stringSelect(`ef:g:method:${domainId}`, methods)),
  ];
}

/** Message body for one server setting. */
function guildPanel(setting, settings, { domainId = DomainId.TWITTER } = {}) {
  const lang = settings.lang;
  let content = `## ${translate(setting, lang)}\n${translate(`${setting}_desc`, lang)}`;
  let components = [];

  if (TOGGLES.has(setting)) {
    const on = settings[setting];
    components = [row(button(`ef:g:toggle:${setting}`, on ? "Enabled" : "Disabled", on ? ButtonStyle.Success : ButtonStyle.Secondary))];
  } else if (CHANNEL_LISTS.has(setting)) {
    content += listing(translate("selected_channels", lang), settings[setting].map((id) => `<#${id}>`));
    components = [
      row(new ChannelSelectMenuBuilder().setCustomId(`ef:g:channels:${setting}`).setChannelTypes(CHANNEL_TYPES).setMinValues(0).setMaxValues(25)),
      row(button(`ef:g:clear:${setting}`, "Clear all", ButtonStyle.Danger)),
    ];
  } else if (setting === "whitelist_role_ids") {
    content += listing(translate("selected_roles", lang), settings[setting].map((id) => `<@&${id}>`));
    components = [
      row(new RoleSelectMenuBuilder().setCustomId(`ef:g:roles:${setting}`).setMinValues(0).setMaxValues(25)),
      row(button(`ef:g:clear:${setting}`, "Clear all", ButtonStyle.Danger)),
    ];
  } else if (setting === "funnel_target_channel") {
    const select = new ChannelSelectMenuBuilder().setCustomId(`ef:g:channel:${setting}`).setChannelTypes(CHANNEL_TYPES).setMinValues(0).setMaxValues(1);
    if (settings[setting]) select.setDefaultChannels(settings[setting]);
    components = [row(select)];
  } else if (setting === "disable_fixes") {
    const isDisabled = (domain) => (domain.enabledByDefault
      ? settings.disabled_domains.includes(domain.id)
      : !settings.enabled_domains.includes(domain.id));
    components = [row(stringSelect("ef:g:domains:disable_fixes", domainOptions(DOMAINS, isDisabled), { min: 0, max: DOMAINS.length }))];
  } else if (setting === "disable_extract_media_domains") {
    const domains = DOMAINS.filter((domain) => EXTRACTABLE_DOMAIN_IDS.includes(domain.id));
    components = [row(stringSelect(`ef:g:extract:${setting}`, domainOptions(domains, (domain) => settings[setting].includes(domain.id)), { min: 0, max: domains.length }))];
  } else if (setting === "lang") {
    components = [row(stringSelect("ef:g:value:lang", langOptions(lang)))];
  } else if (setting === "fix_mode") {
    components = [row(stringSelect("ef:g:value:fix_mode", fixModeOptions(lang, settings.fix_mode)))];
  } else if (setting === "choose_fix_service") {
    components = fixServiceRows(settings, domainId);
  }

  return { content, components, allowedMentions: { parse: [] } };
}

function textModal(customId, title, fields) {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title.slice(0, 45))
    .addLabelComponents(...fields.map(({ id, label, value, paragraph, required, maxLength, placeholder }) => {
      const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(Boolean(required))
        .setMaxLength(maxLength);
      if (value) input.setValue(value);
      if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
      return new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
    }));
}

function emojiModal(settings) {
  const lang = settings.lang;
  return textModal("ef:gm:emoji", translate("delete_msg_emoji", lang), [{
    id: "emoji", label: translate("emoji", lang), value: settings.delete_msg_emoji,
    required: true, maxLength: 100, placeholder: "<:emoji:123456789012345678> / ❌",
  }]);
}

function reactionsModal(settings) {
  const lang = settings.lang;
  const placeholder = translate("seconds_placeholder", lang, { min: 1, max: store.MAX_SECONDS });
  const field = (id, key, value) => ({
    id, label: translate(key, lang), value: value ? String(value) : "", maxLength: 4, placeholder,
  });
  return textModal("ef:gm:after", translate("remove_reactions_after", lang), [
    field("delete", "delete_reaction_seconds", settings.remove_delete_reaction_after),
    field("rotate", "rotate_reaction_seconds", settings.remove_rotate_reaction_after),
  ]);
}

/** Toggle every picked ID in a list, so lists longer than one select menu stay editable. */
const toggled = (current, picked) => [
  ...current.filter((id) => !picked.includes(id)),
  ...picked.filter((id) => !current.includes(id)),
];

async function handleGuildComponent(interaction, kind, target) {
  const guildId = interaction.guildId;
  const current = await store.getGuildSettings(guildId);

  if (kind === "domain") {
    return interaction.update(guildPanel("choose_fix_service", current, { domainId: Number(interaction.values[0]) }));
  }

  let setting = target;
  let patch;
  let domainId;
  if (kind === "toggle") patch = { [target]: !current[target] };
  else if (kind === "clear") patch = { [target]: [] };
  else if (kind === "channels" || kind === "roles") patch = { [target]: toggled(current[target], interaction.values) };
  else if (kind === "channel") patch = { [target]: interaction.values[0] || null };
  else if (kind === "extract") patch = { [target]: interaction.values.map(Number) };
  else if (kind === "value") patch = { [target]: interaction.values[0] };
  else if (kind === "domains") {
    const picked = interaction.values.map(Number);
    patch = {
      disabled_domains: picked,
      enabled_domains: DOMAINS.filter((d) => !d.enabledByDefault && !picked.includes(d.id)).map((d) => d.id),
    };
  } else if (kind === "method") {
    setting = "choose_fix_service";
    domainId = Number(target);
    const fixMethods = { ...current.fix_methods };
    if (interaction.values[0] === "default") delete fixMethods[domainId];
    else fixMethods[domainId] = Number(interaction.values[0]);
    patch = { fix_methods: fixMethods };
  } else return null;

  await store.updateGuildSettings(guildId, patch);
  return interaction.update(guildPanel(setting, store.sanitizeGuild({ ...current, ...patch }), { domainId }));
}

async function handleGuildModal(interaction, name) {
  const { lang } = await store.getGuildSettings(interaction.guildId);
  const reply = (content) => interaction.reply({ content, flags: EPHEMERAL, allowedMentions: { parse: [] } });

  if (name === "emoji") {
    const emoji = interaction.fields.getTextInputValue("emoji").trim();
    await store.updateGuildSettings(interaction.guildId, { delete_msg_emoji: emoji });
    return reply(translate("emoji_changed", lang, { emoji }));
  }

  const parse = (id) => {
    const raw = interaction.fields.getTextInputValue(id).trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 1 && value <= store.MAX_SECONDS ? value : NaN;
  };
  const [remove, rotate] = [parse("delete"), parse("rotate")];
  if (Number.isNaN(remove) || Number.isNaN(rotate)) {
    return reply(translate("invalid_seconds", lang, { min: 1, max: store.MAX_SECONDS }));
  }
  await store.updateGuildSettings(interaction.guildId, {
    remove_delete_reaction_after: remove,
    remove_rotate_reaction_after: rotate,
  });
  const describe = (value) => (value
    ? translate("reaction_removed_after", lang, { seconds: value })
    : translate("reaction_removal_disabled", lang));
  return reply(translate("remove_reactions_after_changed", lang, { delete: describe(remove), rotate: describe(rotate) }));
}

const proxyTagLine = ({ prefix, suffix }) => [prefix, "text", suffix].filter(Boolean).join(" ");

/** `:cgg text` or `[text]`; null when there is no `text` with a prefix or suffix. */
function parseProxyTag(line) {
  const index = line.lastIndexOf("text");
  if (index < 0) return null;
  const prefix = line.slice(0, index).trim();
  const suffix = line.slice(index + 4).trim();
  return prefix || suffix ? { prefix, suffix } : null;
}

function userPanel(settings) {
  const lang = settings.lang;
  const section = (key) => `**${translate(key, lang)}** — ${translate(`${key}_desc`, lang)}`;
  return {
    content: ["notify_on_react", "fix_mode", "proxy_tags", "lang"].map(section).join("\n\n").slice(0, 2000),
    components: [
      new ActionRowBuilder().addComponents(
        button(
          "ef:u:notify",
          `${translate("notify_on_react", lang)}: ${settings.notify_on_react ? "✅" : "❌"}`,
          settings.notify_on_react ? ButtonStyle.Success : ButtonStyle.Secondary,
        ),
        button("ef:u:tags", `${translate("edit", lang)}: ${translate("proxy_tags", lang)}`.slice(0, 80)),
      ),
      row(stringSelect("ef:u:fix_mode", fixModeOptions(lang, settings.fix_mode, true))),
      row(stringSelect("ef:u:lang", langOptions(lang))),
    ],
  };
}

async function handleUserComponent(interaction, name) {
  const userId = interaction.user.id;
  const current = await store.getUserSettings(userId);
  if (name === "tags") {
    const lang = current.lang;
    return interaction.showModal(textModal("ef:um:tags", translate("proxy_tags", lang), [{
      id: "tags", label: translate("proxy_tags", lang), value: current.proxy_tags.map(proxyTagLine).join("\n"),
      paragraph: true, maxLength: 4000, placeholder: ":cgg text\n[text]",
    }]));
  }
  let patch;
  if (name === "notify") patch = { notify_on_react: !current.notify_on_react };
  else if (name === "fix_mode") patch = { fix_mode: interaction.values[0] === "follow" ? null : interaction.values[0] };
  else if (name === "lang") patch = { lang: interaction.values[0] };
  else return null;
  await store.updateUserSettings(userId, patch);
  return interaction.update(userPanel(store.sanitizeUser({ ...current, ...patch })));
}

async function handleUserModal(interaction) {
  const { lang } = await store.getUserSettings(interaction.user.id);
  const reply = (content) => interaction.reply({ content, flags: EPHEMERAL, allowedMentions: { parse: [] } });
  const lines = interaction.fields.getTextInputValue("tags").split("\n").filter((line) => line.trim());
  if (lines.length > store.MAX_PROXY_TAGS) return reply(translate("too_many_proxy_tags", lang, { max: store.MAX_PROXY_TAGS }));
  const tags = [];
  for (const line of lines) {
    const tag = parseProxyTag(line);
    if (!tag) return reply(translate("invalid_proxy_tag", lang, { tag: line.trim().slice(0, 200) }));
    tags.push(tag);
  }
  await store.updateUserSettings(interaction.user.id, { proxy_tags: tags });
  return reply(translate("proxy_tags_saved", lang));
}

module.exports = {
  GUILD_SETTINGS,
  guildPanel,
  emojiModal,
  reactionsModal,
  userPanel,
  parseProxyTag,
  handleGuildComponent,
  handleGuildModal,
  handleUserComponent,
  handleUserModal,
};
