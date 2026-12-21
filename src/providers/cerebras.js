/**
 * Wrapper around Cerebras' Chat Completions API.
 *
 * Ported from gfjproxy/providers/cerebras.py. User parameter is only used
 * for logging.
 */

import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

export async function cerebrasGenerateContent(user, apiKey, model, messages, settings = null) {
  const cerebrasRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  // As of April 6, 2026, Cerebras does not support top_k
  // Pass the value(s) anyway and let the user get a relevant error

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      cerebrasRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      cerebrasRequest["max_completion_tokens"] = value;
    } else if (key === "top_k") {
      cerebrasRequest["top_k"] = value;
    } else if (key === "top_p") {
      cerebrasRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      cerebrasRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      cerebrasRequest["presence_penalty"] = value;
    }
  }

  let cerebrasResult;
  try {
    const response = await httpPostJson("https://api.cerebras.ai/v1/chat/completions", {
      json: cerebrasRequest,
      headers: { Authorization: `Bearer ${apiKey.replace(/^cerebras\//, "")}` },
    });
    if (response.status >= 400 && response.status < 600) {
      response.status_code = response.status;
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    cerebrasResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("cerebras.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from Cerebras";

      const errorJson = await safeJson(response);
      if (errorJson && typeof errorJson === "object" && Object.keys(errorJson).length > 0) {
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
        const errorText = await safeText(response);
        xlog(user, `${message}: ${JSON.stringify(errorText)}`);
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("cerebras.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("cerebras.failed.server");
      } else {
        trackStats("cerebras.failed.unknown");
      }

      return new JaiResult(response.status, message);
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("cerebras.failed.exception");
    return new JaiResult(502, "Unhanded exception from Cerebras.");
  }

  let text = "";
  try {
    text = String(cerebrasResult["choices"][0]["message"]["content"] ?? "");
  } catch {
    text = "";
  }

  const metadata = new JaiResultMetadata();
  const usage = cerebrasResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(cerebrasResult)}`);
    trackStats("cerebras.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("cerebras.succeeded");
  return new JaiResult(200, text, { metadata });
}
