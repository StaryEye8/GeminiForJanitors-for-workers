/**
 * Wrapper around Google AI's Gemini.
 *
 * Ported from gfjproxy/providers/gemini.py. User parameter is only used for
 * logging. Generation settings must all be passed inside the settings
 * parameter.
 */

import { globals } from "../globals.js";
import { TimeoutError, httpFetch, safeJson, safeText } from "./client.js";
import { xlog } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

///////////////////////////////////////////////////////////////////////////////

async function resolveLink(user, link) {
  let result = link;

  try {
    if (link.startsWith("https://vertexaisearch.cloud.google.com/grounding-api-redirect/")) {
      const response = await httpFetch(link, { timeout: 5 });
      if (response.status !== 302) {
        // Found
        if (response.status >= 400 || response.status >= 600) {
          throw new Error(`HTTP ${response.status}`);
        }
      }
      const location = response.headers.get("Location");
      if (location) {
        result = location;
      }
    }
  } catch (error) {
    if (error instanceof TimeoutError) throw error;
    xlog(user, `Could not resolve link:\n${error?.stack ?? error}`);
  }

  if (result !== link) {
    xlog(user, "Link resolved");
  } else {
    xlog(user, "Link not resolved");
  }

  return result;
}

function getFinishReasonFeedback(response) {
  /** Extracts a human-readable message from a failed GenerateContentResponse dictionary.
   *  Returns null if no message could be extracted. */

  const promptFeedback = response?.promptFeedback;
  if (promptFeedback && typeof promptFeedback === "object") {
    const blockReasonMessage = promptFeedback.blockReasonMessage;
    if (blockReasonMessage) {
      return String(blockReasonMessage);
    }
    const blockReason = promptFeedback.blockReason;
    if (blockReason) {
      return String(blockReason);
    }
  }

  try {
    return String(response["candidates"][0]["finishReason"]);
  } catch {
    return null;
  }
}

function getQuotaViolationFeedback(qid) {
  /** Converts a quota ID into a human-readable message.
   *  Returns null if an unknown quota ID is given. */

  if (
    qid.startsWith("GenerateContentInputTokensPerModelPerMinute") ||
    qid.startsWith("GenerateContentPaidTierInputTokensPerModelPerMinute")
  ) {
    return "Input Tokens per Minute quota exceeded.";
  }

  if (qid.startsWith("GenerateContentInputTokensPerModelPerDay")) {
    return "Input Tokens per Day quota exceeded.";
  }

  if (qid.startsWith("GenerateRequestsPerMinutePerProjectPerModel")) {
    return "Requests per Minute quota exceeded.";
  }

  if (qid.startsWith("GenerateRequestsPerDayPerProjectPerModel")) {
    return "Requests per Day quota exceeded.";
  }

  return null;
}

///////////////////////////////////////////////////////////////////////////////

export async function geminiGenerateContent(user, apiKey, model, messages, settings = null) {
  const generationConfig = {};

  const geminiRequest = {
    safetySettings: [
      { threshold: "BLOCK_NONE", category: "HARM_CATEGORY_HATE_SPEECH" },
      { threshold: "BLOCK_NONE", category: "HARM_CATEGORY_DANGEROUS_CONTENT" },
      { threshold: "BLOCK_NONE", category: "HARM_CATEGORY_HARASSMENT" },
      { threshold: "BLOCK_NONE", category: "HARM_CATEGORY_SEXUALLY_EXPLICIT" },
      { threshold: "BLOCK_NONE", category: "HARM_CATEGORY_JAILBREAK" },
    ],
    generationConfig,
    contents: messages.map((msg) => ({
      role: msg.role === "user" ? "user" : "model",
      parts: [{ text: msg.content }],
    })),
  };

  for (const [key, value] of Object.entries(settings ?? {})) {
    if (key === "temperature") {
      generationConfig["temperature"] = value;
    } else if (key === "max_tokens") {
      generationConfig["maxOutputTokens"] = value;
    } else if (key === "top_k") {
      generationConfig["topK"] = value;
    } else if (key === "top_p") {
      generationConfig["topP"] = value;
    } else if (key === "frequency_penalty") {
      generationConfig["frequencyPenalty"] = value;
    } else if (key === "repetition_penalty") {
      generationConfig["presencePenalty"] = value;
    } else if (key === "search" && value) {
      geminiRequest["tools"] = [{ googleSearch: {} }];
    }
  }

  let geminiResult;
  try {
    const response = await httpFetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      { headers: { "x-goog-api-key": apiKey }, json: geminiRequest },
    );
    if (response.status >= 400 && response.status < 600) {
      // Python's raise_for_status: 4xx and 5xx raise
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    geminiResult = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      trackStats("g.time_out");
      return new JaiResult(504, "Gateway Timeout");
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      // HTTPStatusError path
      let message = "Error from Google AI";
      const metadata = new JaiResultMetadata();
      let extras = "";

      let statsKey;
      if (response.status >= 400 && response.status < 500) {
        statsKey = "g.failed.client";
      } else if (response.status >= 500 && response.status < 600) {
        statsKey = "g.failed.server";
      } else {
        statsKey = "g.failed.unknown";
      }

      const errorJson = await safeJson(response);
      if (errorJson && typeof errorJson === "object" && Object.keys(errorJson).length > 0) {
        let error = errorJson;
        if ("error" in error) {
          error = error["error"];
        }

        const errorCode = error?.code ?? response.status;
        let errorMessage = error?.message ?? "";
        const errorStatus = error?.status ?? "";
        const errorDetails = error?.details ?? [];

        if (errorStatus === "NOT_FOUND") {
          statsKey += ".not_found";
          if (errorMessage.startsWith("models/")) {
            statsKey += ".model";
            errorMessage = `Invalid/unsupported model '${model}'`;
          } else if (errorMessage.includes("no longer available")) {
            statsKey += ".unavailable";
            errorMessage = `Model '${model}' is no longer available`;
          }
        } else if (errorStatus === "UNAUTHENTICATED") {
          statsKey += ".unauthenticated";
          if (errorMessage.includes("invalid authentication credentials")) {
            statsKey += ".api_key";
            errorMessage =
              "Request had invalid authentication credentials.\n" +
              "Your API key is probably not valid.";
            metadata.api_key_valid = false;
          }
        } else if (errorStatus === "INVALID_ARGUMENT") {
          statsKey += ".invalid";
          if (errorMessage.includes("API key not valid")) {
            statsKey += ".api_key";
            metadata.api_key_valid = false;
          } else if (errorMessage.includes("ending with a model turn")) {
            statsKey += ".turns";
            extras = "Disable your prefills or use `//fixturns on`.";
          }
        } else if (errorStatus === "PERMISSION_DENIED") {
          statsKey += ".denied";
          let matched = false;
          for (const detail of errorDetails) {
            if (
              typeof detail !== "object" ||
              detail === null ||
              detail["@type"] !== "type.googleapis.com/google.rpc.ErrorInfo" ||
              !detail["reason"]
            ) {
              continue;
            }
            const reason = detail["reason"];
            if (reason === "SERVICE_DISABLED") {
              statsKey += ".disabled";
              errorMessage = "Generative Language API needs to be enabled";
              matched = true;
              break;
            }
            if (reason === "CONSUMER_SUSPENDED") {
              statsKey += ".suspended";
              errorMessage = "Customer suspended. You might be banned.";
              matched = true;
              break;
            }
          }
          if (!matched) {
            statsKey += ".unknown";
          }
        } else if (errorStatus === "RESOURCE_EXHAUSTED") {
          statsKey += ".quota";
          outer: for (const detail of errorDetails) {
            if (
              typeof detail !== "object" ||
              detail === null ||
              detail["@type"] !== "type.googleapis.com/google.rpc.QuotaFailure"
            ) {
              continue;
            }
            const violations = Array.isArray(detail["violations"]) ? detail["violations"] : [];
            const quotaIds = violations
              .filter((v) => typeof v === "object" && v !== null)
              .map((v) => String(v["quotaId"] ?? ""));
            let found = false;
            for (const qid of quotaIds) {
              const feedback = getQuotaViolationFeedback(qid);
              if (feedback) {
                statsKey += `.${qid}`;
                errorMessage = feedback;
                found = true;
                break;
              }
            }
            if (!found) {
              statsKey += ".unknown";
              break outer;
            }
          }
        }

        message += ` (${errorCode}): ${errorStatus}\n${errorMessage}`;
      } else {
        const errorText = await safeText(response);
        if (errorText) {
          xlog(user, `${message}: ${JSON.stringify(errorText)}`);

          message += ` (${response.status}):\n${errorText.slice(0, 100)}${
            errorText.length > 100 ? "..." : ""
          }`;
        }
      }

      trackStats(statsKey);
      return new JaiResult(response.status, message, { extras, metadata });
    }

    // These are R E A L L Y anomalous
    xlog(user, error?.stack ?? String(error));
    trackStats("g.failed.unknown");
    return new JaiResult(502, "Unhanded exception from Google AI.");
  }

  let text = "";
  let extras = "";
  const metadata = new JaiResultMetadata();

  const candidates = geminiResult?.candidates;
  if (Array.isArray(candidates)) {
    if (candidates.length > 1) {
      xlog(user, "Warning: more than one candidate found in response");
    }
    const candidate = candidates[0];
    if (candidate && typeof candidate === "object") {
      const content = candidate["content"];
      if (content && typeof content === "object" && Array.isArray(content["parts"])) {
        text = "";
        for (const part of content["parts"]) {
          if (part && typeof part === "object") {
            const partText = part["text"];
            const partThought = part["thought"] ?? false;
            if (typeof partText === "string" && !partThought) {
              text += partText;
            }
          }
        }
      }

      const gm = candidate["groundingMetadata"];
      if (gm && typeof gm === "object") {
        // U+3164 HANGUL FILLER

        const wsqs = gm["webSearchQueries"];
        if (Array.isArray(wsqs)) {
          xlog(user, `Made ${wsqs.length} web searches`);
          extras += "Searches:\n" + wsqs.map((wsq) => `\u3164- ${wsq}`).join("\n") + "\n";
        }

        const gcs = gm["groundingChunks"];
        if (Array.isArray(gcs)) {
          const links = [];
          for (const gc of gcs) {
            const uri = gc?.web?.uri;
            if (typeof uri === "string") {
              links.push(await resolveLink(user, uri));
            }
          }
          xlog(user, `Found ${gcs.length} grounding chunks ${links.length} links`);
          extras += "Links:\n" + links.map((link) => `\u3164- ${link}`).join("\n") + "\n";
        }
      }
    }
  }

  if (!text) {
    // Rejection

    let feedback = getFinishReasonFeedback(geminiResult);
    if (!feedback) {
      xlog(user, `No result text: ${JSON.stringify(geminiResult)}`);
      feedback = "UNKNOWN";
    }

    trackStats(`g.rejected.${feedback}`);
    return new JaiResult(502, `Response blocked/empty due to ${feedback}.`, {
      metadata: new JaiResultMetadata({ rejection_feedback: feedback }),
    });
  }

  const usage = geminiResult?.usageMetadata;
  if (usage && typeof usage === "object") {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["promptTokenCount"],
      completionTokens: usage["candidatesTokenCount"],
      reasoningTokens: usage["thoughtsTokenCount"],
      totalTokens: usage["totalTokenCount"],
    });
  }

  trackStats("g.succeeded");
  return new JaiResult(200, text, { extras, metadata });
}
