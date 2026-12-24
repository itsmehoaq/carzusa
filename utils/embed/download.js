// Downloads media named by third-party APIs, so every URL is treated as untrusted.
const dns = require("node:dns");
const fs = require("node:fs/promises");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { execFile } = require("node:child_process");
const { DomainId } = require("../embedFixer");

const MAX_REDIRECTS = 5;
const MAX_CONCURRENT = 5;
const MAX_FILES = 30;
const TIMEOUT = 15_000;
const MAX_UGOIRA_ZIP = 100 * 1024 * 1024;
const MAX_UGOIRA_UNPACKED = 250 * 1024 * 1024;
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

// Media is only fetched from each platform's own CDN; anything else stays a link.
const MEDIA_HOSTS = {
  [DomainId.TWITTER]: ["twimg.com"],
  [DomainId.PIXIV]: ["pximg.net"],
  [DomainId.BLUESKY]: ["bsky.app", "bsky.social", "bsky.network", "tenor.com", "giphy.com"],
  [DomainId.KEMONO]: ["kemono.cr"],
  [DomainId.INSTAGRAM]: ["cdninstagram.com", "fbcdn.net", "seria.moe"],
};

const EXTENSIONS = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

const privateAddresses = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
]) privateAddresses.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
]) privateAddresses.addSubnet(address, prefix, "ipv6");

const isPrivateAddress = (address) => privateAddresses.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");

/** DNS lookup that refuses private addresses, checked on the address actually connected to. */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
      return callback(new Error(`Refusing to connect to non-public host ${hostname}`));
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/** HTTPS only, default port, no credentials and no IP literals (those skip DNS lookup). */
function safeUrl(raw, base) {
  const url = new URL(raw, base);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.port || url.username || url.password || net.isIP(host)) {
    throw new Error("Unsafe media URL");
  }
  return url;
}

function isAllowedMediaUrl(raw, domainId) {
  try {
    const { hostname } = safeUrl(raw);
    return (MEDIA_HOSTS[domainId] || []).some((host) => hostname === host || hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

function requestOnce(url, headers, limit) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers, lookup: publicLookup, signal: AbortSignal.timeout(TIMEOUT) }, (response) => {
      const { statusCode, headers: responseHeaders } = response;
      if (statusCode !== 200) {
        response.resume();
        return resolve({ status: statusCode, headers: responseHeaders });
      }
      if (Number(responseHeaders["content-length"]) > limit) {
        response.destroy();
        return resolve({ status: statusCode, headers: responseHeaders, tooLarge: true });
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) {
          response.destroy();
          resolve({ status: statusCode, headers: responseHeaders, tooLarge: true });
        } else chunks.push(chunk);
      });
      response.on("end", () => resolve({ status: statusCode, headers: responseHeaders, buffer: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.on("error", reject);
  });
}

async function fetchBuffer(rawUrl, { headers = {}, limit }) {
  let url = safeUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Cookies and referers are only for the host that was asked for.
    const sent = url.hostname === new URL(rawUrl).hostname ? headers : {};
    const response = await downloader.request(url, { "User-Agent": USER_AGENT, ...sent }, limit);
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      url = safeUrl(response.headers.location, url);
      continue;
    }
    if (response.status !== 200 || response.tooLarge || !response.buffer) return null;
    return { buffer: response.buffer, type: String(response.headers["content-type"] || "").split(";")[0].trim() };
  }
  return null;
}

function fileName(url, type, index) {
  const last = new URL(url).pathname.split("/").pop() || "";
  const [stem, ...rest] = last.split(".");
  const base = stem.replace(/[^\w-]/g, "").slice(0, 60) || "media";
  const fromUrl = rest.length ? rest.at(-1).replace(/\W/g, "").slice(0, 5) : "";
  const fromQuery = new URL(url).searchParams.get("format")?.replace(/\W/g, "");
  return `${base}_${index + 1}.${EXTENSIONS[type] || fromUrl || fromQuery || "bin"}`;
}

/**
 * Download media. Entries that cannot be fetched keep only their URL.
 * Returns [{ url, file?: { buffer, name } }] in the input order.
 */
async function downloadMedia(urls, { domainId, headers, fallbacks = {}, limit }) {
  const medias = urls.map((url) => ({ url }));
  let next = 0;
  const worker = async () => {
    while (next < Math.min(medias.length, MAX_FILES)) {
      const index = next++;
      const { url } = medias[index];
      for (const candidate of [url, fallbacks[url]].filter(Boolean)) {
        if (!isAllowedMediaUrl(candidate, domainId)) continue;
        try {
          const result = await fetchBuffer(candidate, { headers, limit });
          if (!result) continue;
          medias[index].file = { buffer: result.buffer, name: fileName(candidate, result.type, index) };
          break;
        } catch (error) {
          console.warn(`[EmbedFixer] Media download failed: ${error.message}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_CONCURRENT }, worker));
  return medias;
}

/** Minimal ZIP reader for ugoira frames; only plain file names with image extensions are accepted. */
function unzipFrames(zip) {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Invalid ZIP");
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  const files = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid ZIP directory");
    const method = zip.readUInt16LE(offset + 10);
    const compressed = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const skip = zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    const local = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + skip;
    if (!/^[\w-]+\.(jpe?g|png)$/i.test(name)) continue;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    if (method !== 0 && method !== 8) throw new Error("Unsupported ZIP compression");
    const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: MAX_UGOIRA_UNPACKED });
    total += data.length;
    if (total > MAX_UGOIRA_UNPACKED) throw new Error("ZIP too large");
    files.set(name, data);
  }
  return files;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(process.env.FFMPEG_PATH || "ffmpeg", args, { timeout: 90_000 }, (error) => (error ? reject(error) : resolve()));
  });
}

async function framesToMp4(zip, frames) {
  const files = unzipFrames(zip);
  if (!frames?.length || !frames.every((frame) => files.has(frame.file))) return null;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "carzusa-ugoira-"));
  try {
    for (const [name, data] of files) await fs.writeFile(path.join(directory, name), data);
    // The last frame is repeated so the concat demuxer honors its duration.
    const list = frames.map((frame) => `file '${frame.file}'\nduration ${(Number(frame.delay) || 100) / 1000}\n`);
    list.push(`file '${frames.at(-1).file}'\n`);
    const concat = path.join(directory, "concat.txt");
    const output = path.join(directory, "output.mp4");
    await fs.writeFile(concat, list.join(""));
    await runFfmpeg([
      "-y", "-f", "concat", "-safe", "0", "-i", concat,
      "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-movflags", "+faststart", "-an", output,
    ]);
    return await fs.readFile(output);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/** Convert a Pixiv ugoira to MP4, preferring the original resolution. Returns null without ffmpeg. */
async function downloadUgoira(meta, { headers, limit }) {
  for (const source of [meta.originalSrc, meta.src]) {
    if (!source || !isAllowedMediaUrl(source, DomainId.PIXIV)) continue;
    try {
      const zip = await fetchBuffer(source, { headers, limit: MAX_UGOIRA_ZIP });
      const video = zip && (await framesToMp4(zip.buffer, meta.frames));
      if (video && video.length <= limit) return { buffer: video, name: "ugoira.mp4" };
    } catch (error) {
      console.warn(`[EmbedFixer] Ugoira conversion failed: ${error.message}`);
    }
  }
  return null;
}

const downloader = {
  request: requestOnce,
  downloadMedia,
  downloadUgoira,
  fetchBuffer,
  isAllowedMediaUrl,
  isPrivateAddress,
  publicLookup,
  unzipFrames,
};

module.exports = downloader;
