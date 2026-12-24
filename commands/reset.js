const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } = require("discord.js");
const store = require("../utils/embed/store");
const { describe, translate } = require("../utils/embed/i18n");
const { adminOnly } = require("../utils/embed/commands");

module.exports = {
  data: adminOnly(describe(new SlashCommandBuilder().setName("reset"), "reset_cmd_desc")),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { lang } = await store.getGuildSettings(interaction.guildId);
    const confirm = new ButtonBuilder()
      .setCustomId("ef:reset")
      .setLabel(translate("reset_yes", lang))
      .setStyle(ButtonStyle.Danger);
    return interaction.editReply({
      content: translate("reset_confirm", lang),
      components: [new ActionRowBuilder().addComponents(confirm)],
    });
  },
};
