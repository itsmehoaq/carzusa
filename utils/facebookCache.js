// Cache completed Facebook replies and share redirects, never page HTML.
// The byte limit matters because one reply can hold several video buffers.
const TTL = 90_000;
const MAX_ENTRIES = 128;
const MAX_BYTES = 50 * 1024 * 1024;

class FacebookCache {
  #entries = new Map();
  #pending = new Map();
  #bytes = 0;

  delete(url) {
    const entry = this.#entries.get(url);
    if (!entry) return;
    this.#entries.delete(url);
    this.#bytes -= entry.bytes;
  }

  async getOrLoad(url, load) {
    const hit = this.#entries.get(url);
    if (hit && hit.expires > Date.now()) return hit.value;
    if (hit) this.delete(url);
    if (this.#pending.has(url)) return this.#pending.get(url);

    const pending = Promise.resolve().then(load);
    this.#pending.set(url, pending);
    try {
      const value = await pending;
      const bytes = value.files?.reduce((sum, f) => sum + f.buffer.length, 0) || 0;
      if (value.cacheable === false || bytes > MAX_BYTES) return value;
      while (this.#entries.size >= MAX_ENTRIES || this.#bytes + bytes > MAX_BYTES) {
        this.delete(this.#entries.keys().next().value);
      }
      this.#entries.set(url, { value, bytes, expires: Date.now() + TTL });
      this.#bytes += bytes;
      return value;
    } finally {
      this.#pending.delete(url);
    }
  }
}

module.exports = FacebookCache;
