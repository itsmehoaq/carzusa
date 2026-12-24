const { MessageFlags, SlashCommandBuilder } = require("discord.js");
const axios = require("axios");
const store = require("../utils/embed/store");
const { describe, translate } = require("../utils/embed/i18n");
const { adminOnly } = require("../utils/embed/commands");

const MAX_SIZE = 1024 * 1024;

/** Validate an exported file into a complete settings object; throws if it is not one. */
function parseSettings(text) {
  // Upstream writes Discord IDs as numbers, which JavaScript cannot hold exactly.
  const data = JSON.parse(text.replace(/([[:,]\s*)(\d{16,20})(?=\s*[,\]}])/g, '$1"$2"'));
  if (!data?.guild_settings || typeof data.guild_settings !== "object") throw new TypeError("Not a settings file");
  const methods = Object.fromEntries((data.fix_methods || []).map((item) => [item.domain_id, item.fix_id]));
  return store.sanitizeGuild({ ...data.guild_settings, fix_methods: methods });
}

const data = adminOnly(describe(new SlashCommandBuilder().setName("import"), "import_cmd_desc"))
  .addAttachmentOption((option) => describe(option.setName("file"), "import_file_param_desc").setRequired(true));

module.exports = {
  parseSettings,
  data,
  async execute(interaction) {
    const file = interaction.options.getAttachment("file", true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { lang } = await store.getGuildSettings(interaction.guildId);
    let settings;
    try {
      if (file.size > MAX_SIZE) throw new Error("File too large");
      const response = await axios.get(file.url, { responseType: "text", timeout: 10_000, maxContentLength: MAX_SIZE, transformResponse: (body) => body });
      settings = parseSettings(response.data);
    } catch {
      return interaction.editReply(translate("import_invalid_file", lang));
    }
    await store.updateGuildSettings(interaction.guildId, settings);
    return interaction.editReply(translate("import_done", settings.lang));
  },
};
