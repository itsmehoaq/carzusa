const { MessageFlags, SlashCommandBuilder } = require("discord.js");
const store = require("../utils/embed/store");
const ui = require("../utils/embed/settingsUi");
const { describe } = require("../utils/embed/i18n");
const { anywhere } = require("../utils/embed/commands");

module.exports = {
  data: anywhere(describe(new SlashCommandBuilder().setName("user-settings"), "user_settings_cmd_desc")),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const settings = await store.getUserSettings(interaction.user.id);
    return interaction.editReply(ui.userPanel(settings));
  },
};
