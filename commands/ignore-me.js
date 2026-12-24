const { MessageFlags, SlashCommandBuilder } = require("discord.js");
const store = require("../utils/embed/store");
const { describe, translate } = require("../utils/embed/i18n");
const { anywhere } = require("../utils/embed/commands");

module.exports = {
  data: anywhere(describe(new SlashCommandBuilder().setName("ignore-me"), "ignore_me_cmd_desc")),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { lang } = await store.getUserSettings(interaction.user.id);
    const ignored = await store.toggleIgnore(interaction.user.id);
    return interaction.editReply(translate(ignored ? "ignore_me_enabled" : "ignore_me_disabled", lang));
  },
};
