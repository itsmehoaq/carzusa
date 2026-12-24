// Locales adapted from seriaati/embed-fixer's l10n files.
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_LANG = "en_US";
const DISCORD_LOCALES = { es_ES: "es-ES", nl: "nl", vi: "vi", zh_CN: "zh-CN", zh_TW: "zh-TW" };

const directory = path.join(__dirname, "locales");
const LOCALES = Object.fromEntries(
  fs.readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .map((file) => [file.slice(0, -5), require(path.join(directory, file))]),
);

const LANGS = Object.fromEntries(Object.entries(LOCALES).map(([code, strings]) => [code, strings.name]));

function translate(key, lang, values = {}) {
  const template = LOCALES[lang]?.[key] ?? LOCALES[DEFAULT_LANG][key] ?? key;
  return template.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
}

/** Discord `description_localizations` for a command or option. */
function localizations(key) {
  const result = {};
  for (const [code, locale] of Object.entries(DISCORD_LOCALES)) {
    const value = LOCALES[code]?.[key];
    if (value) result[locale] = value.slice(0, 100);
  }
  return result;
}

/** English description plus localizations, for any discord.js builder. */
function describe(builder, key) {
  return builder
    .setDescription(translate(key, DEFAULT_LANG).slice(0, 100))
    .setDescriptionLocalizations(localizations(key));
}

module.exports = { DEFAULT_LANG, LANGS, translate, describe };
