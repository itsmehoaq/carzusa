// Carzusa's per-server repost tracking for X links (formerly events/twitterFixer.js).
const { EmbedBuilder } = require("discord.js");
const db = require("../db");
const { twitterInfo } = require("../embedFixer");

const tweetKey = ({ username, tweetId }) => `${username}/status/${tweetId}`;

/**
 * Count this posting of a tweet. Returns the warning embed for a repost, or null when the
 * link should be fixed as usual (first post, owner, media link, dev mode or database error).
 */
async function checkRepost(message, url) {
  const info = twitterInfo(url);
  if (!info || info.isMediaSpecific || process.env.DEV_MODE === "true") return null;

  const guildId = message.guild.id;
  const { rows, error } = await db.query(
    `INSERT INTO twitter_reposts
      (guild_id, tweet_key, first_user_id, first_channel_id, first_message_id, count)
     VALUES ($1, $2, $3, $4, $5, 1)
     ON CONFLICT (guild_id, tweet_key)
     DO UPDATE SET count = twitter_reposts.count + 1, updated_at = NOW()
     RETURNING id, guild_id, tweet_key, first_user_id, first_channel_id,
               first_message_id, count, (xmax = 0) AS is_first_post`,
    [guildId, tweetKey(info), message.author.id, message.channel.id, message.id],
  );
  const record = rows[0];
  if (error || !record || record.is_first_post) {
    if (error) console.error("Twitter repost database error:", error.message);
    return null;
  }
  if (message.author.id === process.env.OWNER) return null;

  const embed = new EmbedBuilder()
    .setColor("#FFCC00")
    .setTitle("Repost detected")
    .setDescription(`Repost count: **${record.count}**`)
    .addFields({ name: "First Posted By", value: `<@${record.first_user_id}>`, inline: true });

  if (record.first_channel_id && record.first_message_id) {
    const jumpUrl = `https://discord.com/channels/${guildId}/${record.first_channel_id}/${record.first_message_id}`;
    embed.addFields({ name: "Original Message", value: `[Jump to message](${jumpUrl})`, inline: true });
  }
  return embed;
}

/** When the first post was deleted and resent, point its record at the new message. */
async function moveFirstPost(message, url, sent) {
  const info = twitterInfo(url);
  if (!info || !sent?.id || process.env.DEV_MODE === "true") return;
  const { error } = await db.query(
    `UPDATE twitter_reposts SET first_channel_id = $1, first_message_id = $2
     WHERE guild_id = $3 AND tweet_key = $4 AND first_message_id = $5`,
    [sent.channelId, sent.id, message.guild.id, tweetKey(info), message.id],
  );
  if (error) console.error("Twitter repost database error:", error.message);
}

module.exports = { checkRepost, moveFirstPost };
