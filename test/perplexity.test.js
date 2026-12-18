const { test } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const {
  getAIReply,
  extractModelOutput,
  extractSearchResults,
  parseCitations,
  formatContentWithCitations,
} = require("../utils/perplexity");

function configure(t, values = {}) {
  const settings = {
    PPLX_KEY: "test-router-key",
    PPLX_BASE_URL: undefined,
    PPLX_MODEL: undefined,
    DEV_MODE: undefined,
    ...values,
  };
  for (const [name, value] of Object.entries(settings)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

function completion(content, fields = {}) {
  return { choices: [{ message: { role: "assistant", content } }], ...fields };
}

test("the hosting machine uses local chat completions with the configured bearer key", async t => {
  configure(t);
  const post = t.mock.method(axios, "post", async () => ({ data: completion("  Jupiter  ") }));
  const reply = await getAIReply("Largest planet?");
  assert.deepEqual(reply, { content: "Jupiter", citations: [], error: null });
  assert.equal(post.mock.callCount(), 1);
  const [url, body, config] = post.mock.calls[0].arguments;
  assert.equal(url, "http://localhost:20128/v1/chat/completions");
  assert.deepEqual(body, {
    model: "perplexity-web/pplx-auto",
    messages: [
      { role: "system", content: body.messages[0].content },
      { role: "user", content: "Largest planet?" },
    ],
    temperature: 1,
    max_tokens: 1024,
    stream: false,
  });
  assert.match(body.messages[0].content, /Discord/);
  assert.deepEqual(config.headers, {
    Authorization: "Bearer test-router-key",
    "Content-Type": "application/json",
  });
  assert.equal(config.maxRedirects, 0);
  assert.equal(config.timeout, 30000);
});

test("development uses the hosted router and explicit settings take precedence", async t => {
  configure(t);
  const post = t.mock.method(axios, "post", async () => ({ data: completion("OK") }));
  for (const mode of ["true", "1", "false"]) {
    process.env.DEV_MODE = mode;
    await getAIReply("Test");
    const [url] = post.mock.calls.at(-1).arguments;
    const host = mode === "false" ? "localhost" : "161.118.235.106";
    assert.equal(url, "http://" + host + ":20128/v1/chat/completions");
  }
  process.env.PPLX_BASE_URL = "http://router.test/v1/";
  process.env.PPLX_MODEL = "custom-model";
  await getAIReply("Test");
  const [url, body] = post.mock.calls.at(-1).arguments;
  assert.equal(url, "http://router.test/v1/chat/completions");
  assert.equal(body.model, "custom-model");
});

test("only final assistant text is displayed, including multipart answers", () => {
  const data = completion([
    { type: "text", text: "First" },
    { type: "image", url: "https://example.org/image" },
    { type: "text", text: "Second" },
  ]);
  data.choices[0].message.reasoning_content = "Internal notes";
  assert.equal(extractModelOutput(data), "First\nSecond");
  assert.equal(extractModelOutput({ choices: [] }), "");
  assert.equal(extractModelOutput(undefined), "");
});

test("sources keep their original numbering and are linked in the Discord reply", async t => {
  configure(t);
  const data = completion("Answer [3] [2] [3].", {
    citations: ["https://example.org/a", null, "https://example.org/c"],
  });
  t.mock.method(axios, "post", async () => ({ data }));
  const reply = await getAIReply("Test");
  assert.deepEqual(reply.citations, [{ index: 3, url: "https://example.org/c", title: "Source 3" }]);
  assert.equal(formatContentWithCitations(reply.content, reply.citations),
    "Answer [[3]](https://example.org/c) [2] [[3]](https://example.org/c).");
});

test("search results and URL annotations both work when there is no citations array", () => {
  const source = { url: "https://example.org/a", title: "Example" };
  const data = completion("Answer [1].");
  data.choices[0].message.annotations = [{ type: "url_citation", url_citation: source }];
  assert.deepEqual(extractSearchResults(data), [source]);
  assert.deepEqual(parseCitations("Answer [1].", extractSearchResults({ search_results: [source] })),
    [{ ...source, index: 1 }]);
  assert.deepEqual(extractSearchResults(completion("No sources")), []);
});

test("a missing key skips the request, and empty completions do not create empty embeds", async t => {
  configure(t, { PPLX_KEY: "" });
  const post = t.mock.method(axios, "post", async () => ({ data: { choices: [] } }));
  assert.match((await getAIReply("Test")).error, /PPLX_KEY/);
  assert.equal(post.mock.callCount(), 0);
  process.env.PPLX_KEY = "test-router-key";
  const reply = await getAIReply("Test");
  assert.equal(reply.content, null);
  assert.match(reply.error, /No answer/);
});

test("router failures report the status without copying response bodies or credentials", async t => {
  configure(t);
  const log = t.mock.method(console, "error", () => {});
  t.mock.method(axios, "post", async () => {
    throw Object.assign(new Error("test-router-key"), { response: { status: 401, data: "private body" } });
  });
  const reply = await getAIReply("Test");
  assert.match(reply.error, /401/);
  assert.doesNotMatch(JSON.stringify([reply, log.mock.calls[0].arguments]), /test-router-key|private body/);
});

test("/google keeps Google results and replaces the waiting embed with the router answer", async t => {
  configure(t, { GG_API_KEY: "google-test-key", CSE_ID: "search-id" });
  const command = require("../commands/google");
  t.mock.method(axios, "get", async () => ({
    data: { items: [{ title: "Jupiter", link: "https://example.org/planet", snippet: "Planet" }] },
  }));
  t.mock.method(axios, "post", async () => ({ data: completion("Jupiter.") }));
  const edits = [];
  await command.execute({
    options: { getString: () => "Largest planet?" },
    deferReply: async () => {},
    editReply: async reply => edits.push(reply),
  });
  assert.equal(edits.length, 2);
  assert.match(edits[0].embeds[1].data.description, /Waiting/);
  assert.equal(edits[1].embeds[0].data.title, "Jupiter");
  assert.equal(edits[1].embeds[1].data.description, "Jupiter.");
});
