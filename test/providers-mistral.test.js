/** Tests for the Workers-edition Mistral provider (no pytest counterpart). */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { JaiResult } from "../src/models.js";
import { mistralGenerateContent, parseMistralError } from "../src/providers/mistral.js";
import { resetPendingStats, pendingStatsSnapshot } from "../src/statistics.js";

///////////////////////////////////////////////////////////////////////////////

const MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions";

const SUCCESS_BODY = {
  id: "cmpl-4e3c41d760ff4ea4a4d5d39e3fa0dcc3",
  object: "chat.completion",
  created: 1734938888,
  model: "mistral-small-latest",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello! How can I help you today?" },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 15, completion_tokens: 9, total_tokens: 24 },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Returns the single call captured by the given fetch mock. */
function lastCall(fetchMock) {
  expect(fetchMock).toHaveBeenCalled();
  return fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
}

const MESSAGES = [
  { role: "system", content: "You are a helpful assistant." },
  { role: "user", content: "Hi!" },
];

describe("parse_mistral_error", () => {
  it("parses the FastAPI detail shape", () => {
    const [code, message] = parseMistralError({ detail: "Invalid API Key" });
    expect(code).toBe("");
    expect(message).toBe(": Invalid API Key");
  });

  it("parses FastAPI validation lists", () => {
    const [code, message] = parseMistralError({
      detail: [{ msg: "Input should be a valid integer" }],
    });
    expect(code).toBe("");
    expect(message).toBe(": Input should be a valid integer");
  });

  it("parses the flat Mistral error object", () => {
    const [code, message] = parseMistralError({
      object: "error",
      message: "Requests rate limit exceeded",
      type: "mil_rate_limit_error",
      code: 429,
    });
    expect(code).toBe(" (429)");
    expect(message).toBe(": Requests rate limit exceeded");
  });

  it("parses the nested OpenAI-style error object", () => {
    const [code, message] = parseMistralError({
      error: { code: 1211, message: "Model not found" },
    });
    expect(code).toBe(" (1211)");
    expect(message).toBe(": Model not found");
  });

  it("returns empty fragments for unknown payloads", () => {
    expect(parseMistralError(null)).toEqual(["", ""]);
    expect(parseMistralError("nope")).toEqual(["", ""]);
    expect(parseMistralError({})).toEqual(["", ""]);
  });
});

describe("mistral_generate_content", () => {
  let fetchMock;

  beforeEach(() => {
    resetPendingStats();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("builds the expected request and returns the completion text", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(SUCCESS_BODY));

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
      {
        temperature: 0.7,
        max_tokens: 500,
        top_k: 40,
        top_p: 0.9,
        frequency_penalty: 0.2,
        repetition_penalty: 1.1, // mapped to presence_penalty
        search: true, // silently ignored, like the other OpenAI-style providers
      },
    );

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe(MISTRAL_API_URL);
    expect(init.method).toBe("POST");
    expect(init.headers["Authorization"]).toBe("Bearer mistral-key-123");
    expect(init.headers["Accept"]).toBe("application/json");

    const body = JSON.parse(init.body);
    expect(body.model).toBe("mistral-small-latest");
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { content: "You are a helpful assistant.", role: "system" },
      { content: "Hi!", role: "user" },
    ]);
    expect(body.temperature).toBe(0.7);
    expect(body.max_tokens).toBe(500);
    expect(body.top_k).toBe(40);
    expect(body.top_p).toBe(0.9);
    expect(body.frequency_penalty).toBe(0.2);
    expect(body.presence_penalty).toBe(1.1);
    expect(body.search).toBeUndefined();

    expect(result).toBeInstanceOf(JaiResult);
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.text).toBe("Hello! How can I help you today?");
    expect(result.metadata.token_usage.prompt_tokens).toBe(15);
    expect(result.metadata.token_usage.completion_tokens).toBe(9);
    expect(result.metadata.token_usage.total_tokens).toBe(24);

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral"]).toBe(1);
    expect(stats["mistral.succeeded"]).toBe(1);
  });

  it("passes through FastAPI errors (401 invalid key)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "Invalid API Key" }, 401));

    const result = await mistralGenerateContent(
      "user",
      "bad-key",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error).toBe("Error from Mistral: Invalid API Key");

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.failed.client"]).toBe(1);
  });

  it("passes through flat Mistral error objects (429 rate limit)", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          object: "error",
          message: "Requests rate limit exceeded",
          type: "mil_rate_limit_error",
          code: 429,
        },
        429,
      ),
    );

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.error).toBe("Error from Mistral (429): Requests rate limit exceeded");

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.failed.client"]).toBe(1);
  });

  it("handles non-JSON error bodies (server error)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<html>Bad Gateway</html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(502);
    expect(result.error).toBe("Error from Mistral");

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.failed.server"]).toBe(1);
  });

  it("returns 504 on upstream timeout", async () => {
    // Simulates what AbortSignal.timeout does inside httpFetch
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted due to timeout", "TimeoutError"));

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(504);
    expect(result.error).toBe("Gateway Timeout");

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.time_out"]).toBe(1);
  });

  it("returns 502 on network exceptions", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(502);
    expect(result.error).toBe("Unhanded exception from Mistral.");

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.failed.exception"]).toBe(1);
  });

  it("treats an empty completion as a rejection", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "length" }],
        usage: { prompt_tokens: 15, completion_tokens: 0, total_tokens: 15 },
      }),
    );

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(502);
    expect(result.error).toBe("Response blocked/empty.");
    expect(result.metadata.token_usage.total_tokens).toBe(15);

    const stats = Object.values(pendingStatsSnapshot())[0];
    expect(stats["mistral.rejected"]).toBe(1);
  });

  it("treats a malformed completion payload as a rejection", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ object: "chat.completion", choices: [] }));

    const result = await mistralGenerateContent(
      "user",
      "mistral-key-123",
      "mistral-small-latest",
      MESSAGES,
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(502);
    expect(result.error).toBe("Response blocked/empty.");
  });
});
