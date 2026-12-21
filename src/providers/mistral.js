/**
 * Wrapper around Mistral AI's (La Plateforme) Chat Completions API.
 *
 * This provider is a Workers-edition addition: the original Python proxy does
 * not support Mistral. The API is OpenAI-compatible, but its error payloads
 * come in several shapes (FastAPI {"detail": ...}, Mistral's flat
 * {object: "error", ...} and OpenAI-style {"error": {...}}), so all of them
 * are parsed. User parameter is only used for logging.
 */

import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

const MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions";

/**
 * Parses a Mistral error payload into [codeSuffix, messageSuffix] for the
 * "Error from Mistral" message. Handles every shape seen in the wild:
 * - OpenAI-style: {"error": {"code": ..., "message": ...}}
 * - Mistral flat: {"object": "error", "type": ..., "code": ..., "message": ...}
 * - FastAPI-style: {"detail": "..."} or {"detail": [{"msg": ...}, ...]}
 * Returns ["", ""] when nothing recognizable is found.
 */
export function parseMistralError(errorJson) {
  if (!errorJson || typeof errorJson !== "object") {
    return ["", ""];
  }

  const inner = errorJson["error"];
  if (inner && typeof inner === "object") {
    const code = inner["code"];
    const message = inner["message"];
    return [
      code ? ` (${code})` : "",
      message ? `: ${message}` : "",
    ];
  }

  const message = errorJson["message"];
  if (message) {
    const code = errorJson["code"] ?? errorJson["type"];
    return [
      code ? ` (${code})` : "",
      `: ${message}`,
    ];
  }

  const detail = errorJson["detail"];
  if (typeof detail === "string") {
    return ["", `: ${detail}`];
  }
  if (Array.isArray(detail)) {
    const messages = detail.map((entry) => entry?.msg).filter(Boolean);
    if (messages.length > 0) {
      return ["", `: ${messages.join("; ")}`];
    }
  }

  return ["", ""];
}

export async function mistralGenerateContent(user, apiKey, model, messages, settings = null) {
  const mistralRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      mistralRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      mistralRequest["max_tokens"] = value;
    } else if (key === "top_k") {
      mistralRequest["top_k"] = value;
    } else if (key === "top_p") {
      mistralRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      mistralRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      mistralRequest["presence_penalty"] = value;
    }
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };

  let mistralResult;
  try {
    const response = await httpPostJson(MISTRAL_API_URL, {
      json: mistralRequest,
      headers,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    mistralResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("mistral.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from Mistral";
      const extras = "";

      const errorJson = await safeJson(response);
      if (errorJson && typeof errorJson === "object") {
        const [codeSuffix, messageSuffix] = parseMistralError(errorJson);
        message += codeSuffix + messageSuffix;
      } else {
        const errorText = await safeText(response);
        xlog(user, `${message}: ${JSON.stringify(errorText)}`);
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("mistral.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("mistral.failed.server");
      } else {
        trackStats("mistral.failed.unknown");
      }

      return new JaiResult(response.status, message, { extras });
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("mistral.failed.exception");
    return new JaiResult(502, "Unhanded exception from Mistral.");
  }

  let text = "";
  try {
    text = String(mistralResult["choices"][0]["message"]["content"] ?? "");
  } catch {
    text = "";
  }

  const metadata = new JaiResultMetadata();
  const usage = mistralResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(mistralResult)}`);
    trackStats("mistral.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("mistral.succeeded");
  return new JaiResult(200, text, { metadata });
}
