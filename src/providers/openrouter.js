/**
 * Wrapper around OpenRouter's Chat Completions API.
 *
 * Ported from gfjproxy/providers/openrouter.py. User parameter is only used
 * for logging.
 */

import { globals } from "../globals.js";
import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

export async function openrouterGenerateContent(user, apiKey, model, messages, settings = null, ctx = null) {
  const G = globals();
  const proxyUrl = ctx?.proxyUrl ?? "";

  const openrouterRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      openrouterRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      openrouterRequest["max_tokens"] = value;
    } else if (key === "top_k") {
      openrouterRequest["top_k"] = value;
    } else if (key === "top_p") {
      openrouterRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      openrouterRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      openrouterRequest["presence_penalty"] = value;
    }
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "HTTP-Referer": proxyUrl || G.PROXY_URL_OVERRIDE || "https://geminiforjanitors.onrender.com",
    "X-Title": G.PROXY_NAME,
  };

  let openrouterResult;
  try {
    const response = await httpPostJson("https://openrouter.ai/api/v1/chat/completions", {
      json: openrouterRequest,
      headers,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    openrouterResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("openrouter.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from OpenRouter";
      let extras = "";

      const errorJson = await safeJson(response);
      const inner = errorJson?.["error"];
      if (inner && typeof inner === "object") {
        const errorCode = inner["code"];
        if (errorCode) {
          message += ` (${errorCode})`;
        }
        const errorMessage = inner["message"];
        if (errorMessage) {
          message += `: ${errorMessage}`;
        }
        const errorMetadata = inner["metadata"];
        if (errorMetadata) {
          if (typeof errorMetadata === "object") {
            extras = String(errorMetadata["raw"] ?? "");
          } else {
            extras = String(errorMetadata);
          }
        }
      } else {
        const errorText = await safeText(response);
        xlog(user, `${message}: ${JSON.stringify(errorText)}`);
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("openrouter.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("openrouter.failed.server");
      } else {
        trackStats("openrouter.failed.unknown");
      }

      return new JaiResult(response.status, message, { extras });
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("openrouter.failed.exception");
    return new JaiResult(502, "Unhanded exception from OpenRouter.");
  }

  const anomalousError = openrouterResult?.["error"];
  if (anomalousError && typeof anomalousError === "object" && Object.keys(anomalousError).length > 0) {
    let message = "Error from OpenRouter";
    const errorCode = anomalousError["code"];
    if (errorCode) {
      message += ` (${errorCode})`;
    }
    const errorMessage = anomalousError["message"];
    if (errorMessage) {
      message += `: ${errorMessage}`;
    }
    xlog(user, `Error despite successful status: ${JSON.stringify(openrouterResult)}`);
    trackStats("openrouter.failed.anomalous");
    return new JaiResult(502, message);
  }

  let text = "";
  try {
    text = String(openrouterResult["choices"][0]["message"]["content"] ?? "");
  } catch {
    text = "";
  }

  const metadata = new JaiResultMetadata();
  const usage = openrouterResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(openrouterResult)}`);
    trackStats("openrouter.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("openrouter.succeeded");
  return new JaiResult(200, text, { metadata });
}
