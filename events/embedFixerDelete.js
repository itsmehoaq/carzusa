const { Events } = require("discord.js");
const store = require("../utils/embed/store");

module.exports = {
  name: Events.MessageDelete,
  async execute(message) {
    // Only bot and webhook messages can have a record (partials have no author).
    if (message.author && !message.author.bot) return;
    await store.deleteFixed([message.id]);
  },
};
