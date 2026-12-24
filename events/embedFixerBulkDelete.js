const { Events } = require("discord.js");
const store = require("../utils/embed/store");

module.exports = {
  name: Events.MessageBulkDelete,
  async execute(messages) {
    await store.deleteFixed([...messages.keys()]);
  },
};
