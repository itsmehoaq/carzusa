const { Events } = require("discord.js");
const store = require("../utils/embed/store");

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute() {
    await store.purgeFixed();
    setInterval(() => store.purgeFixed(), 24 * 60 * 60 * 1000).unref();
  },
};
