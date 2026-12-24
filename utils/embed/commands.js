// Shared setup for the embed fixer's commands.
const { ApplicationIntegrationType, InteractionContextType, MessageFlags } = require("discord.js");

/** Server administrators only, like upstream. */
const adminOnly = (builder) => builder
  .setDefaultMemberPermissions(0n)
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .setContexts(InteractionContextType.Guild);

/** Usable as a user app, in servers and DMs. */
const anywhere = (builder) => builder
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel);

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

module.exports = { adminOnly, anywhere, ephemeral };
