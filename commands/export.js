const { AttachmentBuilder, MessageFlags, SlashCommandBuilder } = require("discord.js");
const store = require("../utils/embed/store");
const { describe, translate } = require("../utils/embed/i18n");
const { adminOnly } = require("../utils/embed/commands");

/** Same layout as upstream's export, so files move between the two bots. */
function exportSettings(settings) {
  const { fix_methods: methods, ...guildSettings } = settings;
  return {
    guild_settings: guildSettings,
    fix_methods: Object.entries(methods).map(([domain, fix]) => ({ domain_id: Number(domain), fix_id: fix })),
  };
}

module.exports = {
  exportSettings,
  data: adminOnly(describe(new SlashCommandBuilder().setName("export"), "export_cmd_desc")),
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const settings = await store.getGuildSettings(interaction.guildId);
    const file = new AttachmentBuilder(Buffer.from(JSON.stringify(exportSettings(settings), null, 2)), {
      name: `embed_fixer_settings_${interaction.guildId}.json`,
    });
    return interaction.editReply({ content: translate("export_done", settings.lang), files: [file] });
  },
};
