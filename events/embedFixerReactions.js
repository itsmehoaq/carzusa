const { Events } = require("discord.js");
const { handleReaction } = require("../utils/embed/reactions");

module.exports = {
  name: Events.MessageReactionAdd,
  async execute(reaction, user) {
    try {
      await handleReaction(reaction, user);
    } catch (error) {
      console.error("[EmbedFixer] Reaction failed:", error.message);
    }
  },
};
