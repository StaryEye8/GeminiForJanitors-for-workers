/**
 * Wrapper around Z.AI's Chat Completions API.
 * API keys must be prefixed with "z_ai/" to help the handlers distinguish
 * them, as official Z.AI's API keys don't have any prefix.
 *
 * Ported from gfjproxy/providers/z_ai.py. User parameter is only used for
 * logging.
 */

import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

export async function zAiGenerateContent(user, apiKey, model, messages, settings = null) {
  const zAiRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  // As of April 6, 2026, Z.AI documentation does not mention support for
  // top_k, frequency_penalty or repetition_penalty in their API. While these
  // settings do not return an error, //help advsettings still
  // documents Z.AI as having no support.

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      zAiRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      zAiRequest["max_tokens"] = value;
    } else if (key === "top_k") {
      zAiRequest["top_k"] = value;
    } else if (key === "top_p") {
      zAiRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      zAiRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      zAiRequest["presence_penalty"] = value;
    }
  }

  let zAiResult;
  try {
    const response = await httpPostJson("https://api.z.ai/api/paas/v4/chat/completions", {
      json: zAiRequest,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    zAiResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("z_ai.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from Z.AI";

      const errorJson = await safeJson(response);
      const inner = errorJson?.["error"];
      if (inner) {
        const errorCode = inner["code"];
        if (errorCode) {
          message += ` (${errorCode})`;
        }
        const errorMessage = inner["message"];
        if (errorMessage) {
          message += `: ${errorMessage}`;
        }
      } else {
        const errorText = await safeText(response);
        xlog(user, `${message}: ${JSON.stringify(errorText)}`);
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("z_ai.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("z_ai.failed.server");
      } else {
        trackStats("z_ai.failed.unknown");
      }

      return new JaiResult(response.status, message);
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("z_ai.failed.exception");
    return new JaiResult(502, "Unhanded exception from Z.AI.");
  }

  let text = "";
  let extras = "";
  const metadata = new JaiResultMetadata();

  let message = {};

  if (
    zAiResult &&
    typeof zAiResult === "object" &&
    Array.isArray(zAiResult["choices"]) &&
    zAiResult["choices"].length > 0 &&
    typeof zAiResult["choices"][0] === "object" &&
    zAiResult["choices"][0] !== null &&
    (message = zAiResult["choices"][0]["message"] ?? {}) &&
    typeof message === "object"
  ) {
    text = message["content"] ?? "";
  }

  const usage = zAiResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      reasoningTokens: usage["completion_tokens_details"]?.["reasoning_tokens"] ?? null,
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text && message && typeof message === "object") {
    // The `//think on` jailbreak seems to make Z.AI models spill
    // the response into "reasoning_content" instead of "content".
    // Hopefully handlers.js can handle this down the line.
    text = message["reasoning_content"] ?? "";
    if (!text.includes("<response>") && !text.includes("</response>")) {
      extras = "Z.AI returned anomalous response. The `//think` command might cause this.";
    }
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(zAiResult)}`);
    trackStats("z_ai.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("z_ai.succeeded");
  return new JaiResult(200, text, { extras, metadata });
}
