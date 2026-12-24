const { SlashCommandBuilder } = require("discord.js");
const { describe } = require("../utils/embed/i18n");
const { anywhere } = require("../utils/embed/commands");
const { fixForInteraction } = require("../utils/embed/interactionFix");

const data = anywhere(describe(new SlashCommandBuilder().setName("fix"), "fix_url_command_desc"))
  .addStringOption((option) => describe(option.setName("link"), "fix_url_param_desc").setRequired(true))
  .addBooleanOption((option) => describe(option.setName("extract-media"), "fix_url_extract_media_param_desc"));

module.exports = {
  data,
  async execute(interaction) {
    await fixForInteraction(interaction, {
      content: interaction.options.getString("link", true),
      authorId: interaction.user.id,
      settings: null,
      extract: interaction.options.getBoolean("extract-media") ? true : null,
    });
  },
};
