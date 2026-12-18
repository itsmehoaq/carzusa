const axios = require("axios");

const DEFAULT_MODEL = "perplexity-web/pplx-auto";
const MAX_REPLY_CHARS = 1024;

const SYSTEM_INSTRUCTION =
  "Answer search queries directly and concisely. Return ONLY the final answer. " +
  "Maximum 255 characters. No analysis, reasoning, explanation, or greetings. " +
  "Discord markdown is allowed. Prioritize current facts, dates, names, and numbers.";

function chatCompletionsUrl() {
  const isDev = process.env.DEV_MODE === "true" || process.env.DEV_MODE === "1";
  const base = process.env.PPLX_BASE_URL?.trim() ||
    (isDev ? "http://161.118.235.106:20128/v1" : "http://localhost:20128/v1");
  return base.replace(/\/+$/, "") + "/chat/completions";
}

async function getAIReply(query) {
  const apiKey = process.env.PPLX_KEY?.trim();

  if (!apiKey) {
    return {
      content: null,
      citations: [],
      error: "PPLX_KEY not configured",
    };
  }

  try {
    const response = await axios.post(
      chatCompletionsUrl(),
      {
        model: process.env.PPLX_MODEL?.trim() || DEFAULT_MODEL,
        messages: [
          { role: "system", content: SYSTEM_INSTRUCTION },
          { role: "user", content: query },
        ],
        temperature: 1,
        max_tokens: 1024,
        stream: false,
      },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        maxRedirects: 0,
        timeout: 30000,
      },
    );

    const data = response.data;
    const aiContent = truncateReply(extractModelOutput(data));

    if (!aiContent) {
      return {
        content: null,
        citations: [],
        error: "No answer in chat completion",
      };
    }

    return {
      content: aiContent,
      citations: parseCitations(aiContent, extractSearchResults(data)),
      error: null,
    };
  } catch (error) {
    const reason = error.response?.status || error.code || "request failed";
    console.error("Perplexity router error:", reason);
    return {
      content: null,
      citations: [],
      error: `Perplexity router error: ${reason}`,
    };
  }
}

function extractModelOutput(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function extractSearchResults(data) {
  const message = data?.choices?.[0]?.message;
  const sources = [data?.citations, message?.citations, data?.search_results, message?.annotations]
    .find((items) => Array.isArray(items) && items.length);
  // Preserve positions so a missing source cannot renumber later references.
  return (sources || []).map((source) =>
    typeof source === "string" ? { url: source } : source?.url_citation || source
  );
}

function truncateReply(content) {
  return content.length > MAX_REPLY_CHARS
    ? content.slice(0, MAX_REPLY_CHARS)
    : content;
}

function parseCitations(content, searchResults) {
  if (!content || !searchResults || searchResults.length === 0) {
    return [];
  }

  const citationPattern = /\[(\d+)\]/g;
  const foundIndices = new Set();
  let match;

  while ((match = citationPattern.exec(content)) !== null) {
    const index = parseInt(match[1], 10);
    if (index >= 1 && index <= searchResults.length) {
      foundIndices.add(index);
    }
  }

  const citations = [];
  for (const index of Array.from(foundIndices).sort((a, b) => a - b)) {
    const result = searchResults[index - 1];
    if (typeof result?.url === "string" && /^https?:\/\//i.test(result.url)) {
      citations.push({
        index,
        url: result.url,
        title: result.title || `Source ${index}`,
      });
    }
  }

  return citations;
}

function formatContentWithCitations(content, citations) {
  if (!content || !citations || citations.length === 0) {
    return content || "";
  }

  const citationMap = new Map();
  for (const c of citations) {
    citationMap.set(c.index, c.url);
  }

  return content.replace(/\[(\d+)\]/g, (match, num) => {
    const index = parseInt(num, 10);
    const url = citationMap.get(index);
    if (url) {
      return `[[${index}]](${url})`;
    }
    return match;
  });
}

module.exports = {
  getAIReply,
  parseCitations,
  formatContentWithCitations,
  extractModelOutput,
  extractSearchResults,
};
