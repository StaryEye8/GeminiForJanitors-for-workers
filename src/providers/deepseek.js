/**
 * Wrapper around DeepSeek's Chat Completions API.
 *
 * Ported from gfjproxy/providers/deepseek.py. User parameter is only used
 * for logging.
 */

import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

export async function deepseekGenerateContent(user, apiKey, model, messages, settings = null) {
  const deepseekRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      deepseekRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      deepseekRequest["max_tokens"] = value;
    } else if (key === "top_p") {
      deepseekRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      deepseekRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      deepseekRequest["presence_penalty"] = value;
    }
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  let deepseekResult;
  try {
    const response = await httpPostJson("https://api.deepseek.com/chat/completions", {
      json: deepseekRequest,
      headers,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    deepseekResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("deepseek.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from DeepSeek";
      const extras = "";

      const errorJson = await safeJson(response);
      if (errorJson && typeof errorJson === "object") {
        let inner = errorJson;
        if ("error" in inner) {
          inner = inner["error"];
        }
        const errorCode = inner?.code;
        if (errorCode) {
          message += ` (${errorCode})`;
        }
        const errorMessage = inner?.message;
        if (errorMessage) {
          message += `: ${errorMessage}`;
        }
      } else {
        xlog(user, `${message}: ${JSON.stringify(errorJson)}`);
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("deepseek.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("deepseek.failed.server");
      } else {
        trackStats("deepseek.failed.unknown");
      }

      return new JaiResult(response.status, message, { extras });
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("deepseek.failed.exception");
    return new JaiResult(502, "Unhanded exception from DeepSeek.");
  }

  let text = "";
  try {
    text = String(deepseekResult["choices"][0]["message"]["content"] ?? "");
  } catch {
    text = "";
  }

  const metadata = new JaiResultMetadata();
  const usage = deepseekResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      reasoningTokens: usage["completion_tokens_details"]?.["reasoning_tokens"] ?? null,
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(deepseekResult)}`);
    trackStats("deepseek.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("deepseek.succeeded");
  return new JaiResult(200, text, { metadata });
}
