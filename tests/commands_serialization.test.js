const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

test("every command file serializes offline with a unique name and an execute function", () => {
  const names = new Set();
  for (const file of fs.readdirSync(path.join(__dirname, "../commands")).filter((file) => file.endsWith(".js"))) {
    const command = require(`../commands/${file}`);
    // Existing manual_gasnotify.js is an empty placeholder, skipped by the production loader too.
    if (!command.data && !command.execute) continue;
    assert.equal(typeof command.execute, "function", file);
    const json = command.data.toJSON();
    // Message context menu commands have no description.
    if (!json.type || json.type === 1) assert.equal(typeof json.description, "string", file);
    assert.ok(!names.has(json.name), `Duplicate command ${json.name}`);
    names.add(json.name);
  }
});
