const { ApplicationCommandType, ContextMenuCommandBuilder } = require("discord.js");
const { anywhere } = require("../utils/embed/commands");
const { fixTargetMessage } = require("../utils/embed/interactionFix");

module.exports = {
  data: anywhere(new ContextMenuCommandBuilder().setName("Extract Medias").setType(ApplicationCommandType.Message)),
  execute: (interaction) => fixTargetMessage(interaction, true),
};
