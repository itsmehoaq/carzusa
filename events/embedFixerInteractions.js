// Components, modals and autocomplete belonging to the embed fixer's commands.
const { Events } = require("discord.js");
const ui = require("../utils/embed/settingsUi");
const store = require("../utils/embed/store");
const { translate } = require("../utils/embed/i18n");
const { ephemeral } = require("../utils/embed/commands");
const translang = require("../commands/translang");

async function route(interaction) {
  const [, scope, kind, target] = interaction.customId.split(":");
  if (scope === "g") return ui.handleGuildComponent(interaction, kind, target);
  if (scope === "gm") return ui.handleGuildModal(interaction, kind);
  if (scope === "u") return ui.handleUserComponent(interaction, kind);
  if (scope === "um") return ui.handleUserModal(interaction);
  if (scope === "reset") {
    const { lang } = await store.getGuildSettings(interaction.guildId);
    await store.resetGuildSettings(interaction.guildId);
    return interaction.update({ content: translate("reset_done", lang), components: [] });
  }
  return null;
}

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction) {
    try {
      if (interaction.isAutocomplete?.()) {
        if (interaction.commandName === "translang") await translang.autocomplete(interaction);
        return;
      }
      if (!interaction.customId?.startsWith("ef:")) return;
      await route(interaction);
    } catch (error) {
      console.error("[EmbedFixer] Interaction failed:", error.message);
      const reply = ephemeral("Could not save that. Check that the database is set up (scripts/init_postgres.sql).");
      if (interaction.replied || interaction.deferred) await interaction.followUp?.(reply).catch(() => {});
      else await interaction.reply?.(reply).catch(() => {});
    }
  },
};
