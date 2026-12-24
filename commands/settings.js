const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const store = require("../utils/embed/store");
const ui = require("../utils/embed/settingsUi");
const { describe, translate } = require("../utils/embed/i18n");
const { adminOnly } = require("../utils/embed/commands");

// A modal has to be the first response, so it cannot wait long for the database.
const MODAL_DEADLINE = 2000;
const modals = { delete_msg_emoji: ui.emojiModal, remove_reactions_after: ui.reactionsModal };

const data = adminOnly(describe(new SlashCommandBuilder().setName("settings"), "settings_cmd_desc"))
  .addStringOption((option) => describe(option.setName("setting"), "setting_param_desc")
    .setRequired(true)
    .addChoices(...ui.GUILD_SETTINGS.map((setting) => ({ name: translate(setting, "en_US"), value: setting }))));

module.exports = {
  data,
  async execute(interaction) {
    const setting = interaction.options.getString("setting", true);
    const read = store.getGuildSettings(interaction.guildId);
    if (modals[setting]) {
      const fallback = new Promise((resolve) => setTimeout(resolve, MODAL_DEADLINE, store.sanitizeGuild(null)).unref());
      return interaction.showModal(modals[setting](await Promise.race([read, fallback])));
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return interaction.editReply(ui.guildPanel(setting, await read));
  },
};
