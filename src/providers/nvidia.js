/**
 * Wrapper around Nvidia NIM API.
 *
 * Ported from gfjproxy/providers/nvidia.py. User parameter is only used for
 * logging.
 */

import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiMessage, JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

function simplifyErrorMessage(message) {
  if (!message) {
    return "[empty error message]";
  }

  // Nvidia sometimes seems to send duplicated error messages in the same string
  // I.e. the first half of the string is equal to the second half, separated by a space
  const halfLen = Math.floor(message.length / 2);
  if (message[halfLen] === " " && message.slice(0, halfLen) === message.slice(halfLen + 1)) {
    return message.slice(0, halfLen);
  }

  // No simplifications done
  return message;
}

export async function nvidiaGenerateContent(user, apiKey, model, messages, settings = null) {
  if (messages.length === 1 && messages[0].role === "assistant") {
    // For some models, "conversation roles must alternate user/assistant/user/assistant/"
    messages = [new JaiMessage({ content: ".", role: "user" }), ...messages];
  }

  const nvidiaRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      nvidiaRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      nvidiaRequest["max_tokens"] = value;
    } else if (key === "top_k") {
      nvidiaRequest["top_k"] = value;
    } else if (key === "top_p") {
      nvidiaRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      nvidiaRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      nvidiaRequest["presence_penalty"] = value;
    }
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };

  let nvidiaResult;
  try {
    const response = await httpPostJson("https://integrate.api.nvidia.com/v1/chat/completions", {
      json: nvidiaRequest,
      headers,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    nvidiaResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("nvidia.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let message = "Error from Nvidia NIM";
      const extras = "";

      const contentType = response.headers.get("content-type");
      if (contentType) {
        if (contentType.startsWith("text/plain")) {
          message += `: ${await safeText(response)}`;
        } else if (contentType.startsWith("application/json")) {
          const errorJson = await safeJson(response);
          const inner = errorJson?.["error"];
          if (inner && typeof inner === "object") {
            const errorCode = inner["code"];
            if (errorCode) {
              message += ` (${errorCode})`;
            }
            const errorMessage = inner["message"];
            if (errorMessage) {
              message += `: ${simplifyErrorMessage(errorMessage)}`;
            }
          }
        } else if (contentType.startsWith("application/problem+json")) {
          const responseJson = await safeJson(response);

          const title = responseJson?.["title"];
          if (title) {
            message += ` (${title})`;
          }
          const detail = responseJson?.["detail"];
          if (detail) {
            message += `: ${detail}`;
          }
        } else {
          const errorText = await safeText(response);
          xlog(user, `${message}: ${JSON.stringify(errorText)}`);
        }
      }

      if (response.status >= 400 && response.status < 500) {
        trackStats("nvidia.failed.client");
      } else if (response.status >= 500 && response.status < 600) {
        trackStats("nvidia.failed.server");
      } else {
        trackStats("nvidia.failed.unknown");
      }

      return new JaiResult(response.status, message, { extras });
    }

    xlog(user, error?.stack ?? String(error));
    trackStats("nvidia.failed.exception");
    return new JaiResult(502, "Unhanded exception from Nvidia NIM.");
  }

  let text = "";
  try {
    text = String(nvidiaResult["choices"][0]["message"]["content"] ?? "");
  } catch {
    text = "";
  }

  const metadata = new JaiResultMetadata();
  const usage = nvidiaResult?.usage;
  if (usage) {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["prompt_tokens"],
      completionTokens: usage["completion_tokens"],
      totalTokens: usage["total_tokens"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(nvidiaResult)}`);
    trackStats("nvidia.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("nvidia.succeeded");
  return new JaiResult(200, text, { metadata });
}
