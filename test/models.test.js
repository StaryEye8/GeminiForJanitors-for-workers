/** Ported from tests/test_models.py. */

import { describe, it, expect } from "vitest";

import { JaiRequest } from "../src/models.js";

///////////////////////////////////////////////////////////////////////////////

// From a proxy test
const SAMPLE_JAI_REQUEST_1 = {
  max_tokens: 10,
  messages: [{ content: "Just say TEST", role: "user" }],
  model: "gemini-2.5-pro",
  temperature: 0,
};

// A full chat request with provider syntax and unknown models
const SAMPLE_JAI_REQUEST_2 = {
  messages: [
    { content: "Bot description.", role: "system" },
    { content: "//think on //btrick on Hello!", role: "user" },
    { content: "Reply.", role: "assistant" },
  ],
  model: "google/gemini-2.5-flash, unknown-model, deepseek/deepseek-chat",
  stream: true,
  temperature: 1.5,
  top_k: 40,
  top_p: 0.9,
  frequency_penalty: 0.2,
  repetition_penalty: 1.1,
};

describe("jai_request", () => {
  it("parses a proxy-test sample", () => {
    const sample = SAMPLE_JAI_REQUEST_1;
    const jaiReq = JaiRequest.parse(sample);

    expect(jaiReq.max_tokens).toBe(sample["max_tokens"]);
    expect(jaiReq.messages.length).toBe(sample["messages"].length);

    for (const [jaiMsg, msg] of jaiReq.messages.map((m, i) => [m, sample["messages"][i]])) {
      expect(jaiMsg.content).toBe(msg["content"]);
      expect(jaiMsg.role).toBe(msg["role"]);
    }

    expect(jaiReq.models["google"]).toBe(sample["model"]);
    expect(jaiReq.stream).toBe(sample["stream"] ?? false);
    expect(jaiReq.temperature).toBe(sample["temperature"]);
  });

  it("parses provider models and unknown models", () => {
    const jaiReq = JaiRequest.parse(SAMPLE_JAI_REQUEST_2);

    expect(jaiReq.models["google"]).toBe("gemini-2.5-flash");
    expect(jaiReq.models["deepseek"]).toBe("deepseek-chat");
    expect(jaiReq.models["unknown"]).toBe("unknown-model");

    // User commands are parsed out of the last user message
    const lastMessage = jaiReq.messages[1];
    expect(lastMessage.commands.map((c) => c.name)).toEqual(["think", "btrick"]);
    expect(lastMessage.commands.map((c) => c.args)).toEqual(["on", "on"]);
    expect(lastMessage.content).toBe("Hello!");

    expect(jaiReq.stream).toBe(true);
    expect(jaiReq.top_k).toBe(40);
    expect(jaiReq.top_p).toBe(0.9);
    expect(jaiReq.frequency_penalty).toBe(0.2);
    expect(jaiReq.repetition_penalty).toBe(1.1);
  });

  it("routes Mistral model families to the mistral provider", () => {
    const jaiReq = JaiRequest.parse({
      messages: [{ content: "Just say TEST", role: "user" }],
      model: "mistral/mistral-large-latest, magistral-medium-latest, pixtral-large-latest",
    });

    // Explicit provider syntax and every auto-routed prefix
    expect(jaiReq.models["mistral"]).toBe("pixtral-large-latest"); // last one wins
    expect(jaiReq.models["unknown"]).toBeUndefined();
  });

  it("does not auto-route non-chat Mistral models or other names", () => {
    const jaiReq = JaiRequest.parse({
      messages: [{ content: "Just say TEST", role: "user" }],
      model: "voxtral-small-latest, codestral-latest, devstral-small",
    });

    // codestral/devstral are chat models and auto-route; voxtral is audio
    // and must land in the unknown bucket
    expect(jaiReq.models["mistral"]).toBe("devstral-small");
    expect(jaiReq.models["unknown"]).toBe("voxtral-small-latest");
  });
});
