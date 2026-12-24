const { MessageFlags, SlashCommandBuilder } = require("discord.js");
const store = require("../utils/embed/store");
const { describe, translate } = require("../utils/embed/i18n");
const { adminOnly } = require("../utils/embed/commands");

const ISO_639_1 = ("aa ab ae af ak am an ar as av ay az ba be bg bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz " +
  "ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu " +
  "ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd " +
  "ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st " +
  "su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu").split(" ");
const names = new Intl.DisplayNames(["en"], { type: "language" });

// Script and region variants that both FxEmbed and BetterTwitFix accept.
const LANGUAGES = new Map([
  ...ISO_639_1.map((code) => [code, names.of(code)]),
  ["zh-hans", "Chinese (Simplified)"],
  ["zh-hant", "Chinese (Traditional)"],
  ["pt-br", "Portuguese (Brazil)"],
  ["pt-pt", "Portuguese (Portugal)"],
]);

const data = adminOnly(describe(new SlashCommandBuilder().setName("translang"), "translang_cmd_desc"))
  .addStringOption((option) => describe(option.setName("target-lang"), "translang_param_desc")
    .setRequired(true)
    .setAutocomplete(true));

module.exports = {
  data,
  async execute(interaction) {
    const value = interaction.options.getString("target-lang", true).toLowerCase();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { lang } = await store.getGuildSettings(interaction.guildId);
    if (value !== "disable" && !LANGUAGES.has(value)) {
      return interaction.editReply(translate("invalid_translang", lang));
    }
    const disable = value === "disable";
    await store.updateGuildSettings(interaction.guildId, { translate_target_lang: disable ? null : value });
    return interaction.editReply(disable
      ? translate("translang_disabled", lang)
      : translate("translang_set", lang, { lang_name: LANGUAGES.get(value) }));
  },
  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const choices = [["disable", translate("translang_disable", "en_US")], ...LANGUAGES]
      .filter(([code, name]) => code.includes(query) || name.toLowerCase().includes(query))
      .slice(0, 25);
    await interaction.respond(choices.map(([value, name]) => ({ name, value })));
  },
};
