/**
 * Forwards the request to another URL.
 *
 * This provider is for testing only. Ported from
 * gfjproxy/providers/proxy.py. User parameter is only used for logging.
 */

import { globals } from "../globals.js";
import { TimeoutError, httpPostJson } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult } from "../models.js";

export async function proxyGenerateContent(user, apiKey, model, messages, settings = null, ctx = null) {
  const G = globals();
  const proxyUrl = ctx?.proxyUrl ?? "";

  const atIndex = apiKey.indexOf("@");
  const cleanApiKey = apiKey.slice(0, atIndex);
  const url = apiKey.slice(atIndex + 1);

  const proxyRequest = {
    model,
    stream: false,
    messages: messages.map((message) => ({
      content: message.content,
      role: message.role,
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      proxyRequest["temperature"] = value;
    } else if (key === "max_tokens") {
      proxyRequest["max_tokens"] = value;
    } else if (key === "top_k") {
      proxyRequest["top_k"] = value;
    } else if (key === "top_p") {
      proxyRequest["top_p"] = value;
    } else if (key === "frequency_penalty") {
      proxyRequest["frequency_penalty"] = value;
    } else if (key === "repetition_penalty") {
      proxyRequest["presence_penalty"] = value;
    }
  }

  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${cleanApiKey}`,
    "HTTP-Referer": proxyUrl || G.PROXY_URL_OVERRIDE || "https://geminiforjanitors.onrender.com",
    "X-Title": G.PROXY_NAME,
  };

  let response;
  try {
    response = await httpPostJson(url, { json: proxyRequest, headers });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
  } catch (error) {
    if (error instanceof TimeoutError) {
      return new JaiResult(504, "Gateway Timeout");
    }

    const errorResponse = error?.response;
    if (errorResponse && typeof errorResponse.status === "number") {
      return new JaiResult(errorResponse.status, await errorResponse.text());
    }

    xlog(user, error?.stack ?? String(error));
    return new JaiResult(502, "Unhanded exception from proxy.");
  }

  return new JaiResult(response.status, await response.text());
}
