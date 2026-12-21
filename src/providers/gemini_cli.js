/**
 * Wrapper around Google's Gemini CLI (Code Assist) API.
 *
 * Ported from gfjproxy/providers/gemini_cli.py. Python's Result dataclasses
 * are replaced with plain {success, value, error} objects.
 */

import { globals } from "../globals.js";
import { TimeoutError, httpPostJson, safeJson, safeText } from "./client.js";
import { xlog, xlogtime, base64UrlDecode, utcTimestamp } from "../utils.js";
import { JaiResult, JaiResultMetadata, JaiResultTokenUsage } from "../models.js";
import { trackStats } from "../statistics.js";

// https://github.com/google-gemini/gemini-cli/blob/17b37144a96da13bf7a0917411bc1d34142609d7/packages/core/src/code_assist/oauth2.ts#L72
// https://github.com/googleapis/google-cloud-python/blob/b9466f9c85c94331ffc39e1da3cf98fb5ff7d612/packages/google-auth/google/auth/_helpers.py#L42
const REFRESH_THRESHOLD = 3 * 60 + 45; // 3 minutes 45 seconds, in seconds

///////////////////////////////////////////////////////////////////////////////

// https://github.com/badlogic/pi-mono/blob/83378aad7e74a0e2bb8f37c007a9685fb4609d8a/packages/ai/src/utils/oauth/google-gemini-cli.ts#L232
function makeHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    "User-Agent": "google-api-nodejs-client/9.15.1",
    "X-Goog-Api-Client": "gl-node/22.17.0",
  };
}

// Based on the data model of ~/.gemini/oauth_creds.json
export class Credentials {
  constructor({ access_token, expiry_date, id_token, refresh_token, scope }) {
    this.access_token = access_token;
    this.expiry_date = expiry_date; // Date object
    this.id_token = id_token;
    this.refresh_token = refresh_token;
    this.scope = scope;
  }

  /** Calculates the credentials expiration time in fractional seconds.
   *  Positive: expired that many seconds ago; negative: seconds until expiry. */
  expired() {
    const skewedExpiry = this.expiry_date.getTime() / 1000 - REFRESH_THRESHOLD;
    return utcTimestamp() - skewedExpiry;
  }

  static parse(data) {
    const accessToken = data?.["access_token"];
    if (typeof accessToken !== "string") {
      throw new TypeError("Missing/invalid access_token");
    }

    const idToken = data?.["id_token"];
    if (typeof idToken !== "string") {
      throw new TypeError("Missing/invalid id_token");
    }

    const refreshToken = data?.["refresh_token"];
    if (typeof refreshToken !== "string") {
      throw new TypeError("Missing/invalid refresh_token");
    }

    const expiryDate = data?.["expiry_date"];
    if (typeof expiryDate !== "number" || !Number.isFinite(expiryDate)) {
      throw new TypeError("Missing/invalid expiry_date");
    }

    const scope = data?.["scope"];
    if (typeof scope !== "string") {
      throw new TypeError("Missing/invalid scope");
    }

    const tokenType = data?.["token_type"];
    if (tokenType !== "Bearer") {
      throw new TypeError("Missing/invalid token_type");
    }

    return new Credentials({
      access_token: accessToken,
      expiry_date: new Date(expiryDate), // expiry_date is in milliseconds
      id_token: idToken,
      refresh_token: refreshToken,
      scope,
    });
  }

  json() {
    return {
      access_token: this.access_token,
      id_token: this.id_token,
      refresh_token: this.refresh_token,
      expiry_date: this.expiry_date.getTime(),
      scope: this.scope,
      token_type: "Bearer",
    };
  }
}

function fromValue(value) {
  return { success: true, value, error: null };
}

function fromError(error) {
  return { success: false, value: null, error };
}

///////////////////////////////////////////////////////////////////////////////

/** Refreshes credentials for Gemini CLI. Might return the given credentials. */
export async function geminiCliRefreshCredentials(user, credentials) {
  const expired = credentials.expired();
  if (expired < 0) {
    xlog(user, "Credentials are fresh!");
    return fromValue(credentials);
  }

  const refTime = xlogtime(user, `Refreshing credentials (expired ${expired.toFixed(0)}s ago)`);

  const timestamp = new Date();
  const G = globals();
  if (!G.GEMINI_CLI_CLIENT_ID || !G.GEMINI_CLI_CLIENT_SECRET) {
    return fromError([503, "Gemini CLI OAuth client is not configured on this proxy"]);
  }

  let respJson;
  try {
    // https://github.com/badlogic/pi-mono/blob/83378aad7e74a0e2bb8f37c007a9685fb4609d8a/packages/ai/src/utils/oauth/google-gemini-cli.ts#L380
    const response = await httpPostJson("https://oauth2.googleapis.com/token", {
      form: {
        client_id: G.GEMINI_CLI_CLIENT_ID,
        client_secret: G.GEMINI_CLI_CLIENT_SECRET,
        refresh_token: credentials.refresh_token,
        grant_type: "refresh_token",
      },
      timeout: 5,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    respJson = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      return fromError([504, "Google OAuth timed out"]);
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let inner = {};
      if ((response.headers.get("content-type") ?? "").startsWith("application/json")) {
        inner = (await safeJson(response)) ?? {};
      }

      let message = `Refresh credentials error: ${response.status} ${response.statusText}`;

      if (inner && typeof inner === "object") {
        const errorType = inner["error"];
        if (errorType) {
          message += ` (${errorType})`;
        }
        const errorDescription = inner["error_description"];
        if (errorDescription) {
          message += `: ${errorDescription}`;
        }
      }

      const errorText = await safeText(response);
      xlog(user, `${message}\n${JSON.stringify(errorText)}`);
      return fromError([response.status, message]);
    }

    if (error instanceof TypeError) {
      // fetch() raises TypeError on network failures, like httpx.RequestError
      const message = `Refresh credentials network error: ${error.message}`;
      xlog(user, message);
      return fromError([502, message]);
    }

    xlog(user, `Refresh credentials unexpected error: ${error?.stack ?? error}`);
    return fromError([500, "Unknown exception"]);
  }

  xlogtime(user, "Refreshed credentials!", refTime);

  const expiryDate = new Date(
    timestamp.getTime() + (respJson?.["expires_in"] ?? 0) * 1000,
  );

  return fromValue(
    new Credentials({
      access_token: respJson?.["access_token"] ?? credentials.access_token,
      expiry_date: expiryDate,
      id_token: respJson?.["id_token"] ?? credentials.id_token,
      refresh_token: respJson?.["refresh_token"] ?? credentials.refresh_token,
      scope: respJson?.["scope"] ?? credentials.scope,
    }),
  );
}

/** Loads Google Cloud project id for Gemini CLI. Fails if not onboarded. */
export async function geminiCliLoadProjectId(user, credentials) {
  const headers = makeHeaders(credentials.access_token);

  const refTime = xlogtime(user, "Loading project id");

  let respJson;
  try {
    // https://github.com/badlogic/pi-mono/blob/83378aad7e74a0e2bb8f37c007a9685fb4609d8a/packages/ai/src/utils/oauth/google-gemini-cli.ts#L241
    const response = await httpPostJson("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
      headers,
      json: {
        metadata: {
          ideType: "IDE_UNSPECIFIED",
          platform: "PLATFORM_UNSPECIFIED",
          pluginType: "GEMINI",
        },
      },
      timeout: 5,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    respJson = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      return fromError([504, "Google Cloud Code timed out"]);
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      const message = `Load project id error: ${response.status} ${response.statusText}`;
      const errorText = await safeText(response);
      xlog(user, `${message}\n${JSON.stringify(errorText)}`);
      return fromError([response.status, message]);
    }

    const message = `Load project id network error: ${error?.message ?? error}`;
    xlog(user, message);
    return fromError([502, message]);
  }

  if (!respJson?.["currentTier"]) {
    return fromError([403, "User isn't onboarded to Gemini CLI"]);
  }

  const projectId = respJson?.["cloudaicompanionProject"];
  if (!projectId) {
    return fromError([403, "User needs to provide a project id"]);
  }

  xlogtime(user, "Loaded project id!", refTime);

  return fromValue(projectId);
}

export async function geminiCliGenerateContentEx(
  user,
  accessToken,
  projectId,
  model,
  messages,
  settings = null,
) {
  const refTime = xlogtime(user, "Gemini CLI generating");

  const contents = messages.map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));

  // Passed and modified by reference
  const generationConfig = {};

  const geminiCliRequest = {
    project: projectId,
    model,
    request: {
      contents,
      sessionId: crypto.randomUUID(),
      generationConfig,
    },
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
    }
  }

  let respJson;
  try {
    // https://github.com/badlogic/pi-mono/blob/83378aad7e74a0e2bb8f37c007a9685fb4609d8a/packages/ai/src/providers/google-gemini-cli.ts#L265
    const response = await httpPostJson("https://cloudcode-pa.googleapis.com/v1internal:generateContent", {
      headers: makeHeaders(accessToken),
      json: geminiCliRequest,
    });
    if (response.status >= 400 && response.status < 600) {
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    }
    respJson = await response.json();
  } catch (error) {
    if (error instanceof TimeoutError) {
      return fromError([504, "Google Cloud Code timed out", ""]);
    }

    const response = error?.response;
    if (response && typeof response.status === "number") {
      let errorJson = {};
      if ((response.headers.get("content-type") ?? "").startsWith("application/json")) {
        errorJson = (await safeJson(response)) ?? {};
      }

      let message = `Gemini CLI generate error: ${response.status} ${response.statusText}`;
      let extras = "";

      const inner = errorJson?.["error"];
      if (inner && typeof inner === "object") {
        const errorStatus = inner["status"];
        if (errorStatus) {
          message += ` (${errorStatus})`;
        }
        const errorMessage = inner["message"];
        if (errorMessage) {
          message += `: ${errorMessage}`;
        }

        for (const detail of inner["details"] ?? []) {
          const reason = detail?.["reason"];
          const detailMetadata = detail?.["metadata"] ?? {};
          if (reason === "VALIDATION_REQUIRED" && detailMetadata["validation_url"]) {
            extras = `Verify your account: ${String(detailMetadata["validation_url"]).trim()}`;
          }
        }
      }

      const errorText = errorJson && Object.keys(errorJson).length > 0 ? null : await safeText(response);
      xlog(user, `${message}\n${JSON.stringify(errorJson && Object.keys(errorJson).length > 0 ? errorJson : errorText)}`);
      return fromError([response.status, message, extras]);
    }

    const message = `Gemini CLI generate network error: ${error?.message ?? error}`;
    xlog(user, message);
    return fromError([502, message, ""]);
  }

  xlogtime(user, "Gemini CLI generated!", refTime);

  return fromValue(respJson);
}

///////////////////////////////////////////////////////////////////////////////

/** Wrapper around geminiCliGenerateContentEx for use by proxy handlers. */
export async function geminiCliGenerateContent(user, apiKey, model, messages, settings = null, ctx = null) {
  const storage = ctx?.storage ?? null;
  const proxyUrl = ctx?.proxyUrl ?? "";

  const rawCredentials = storage ? await storage.keyringGet(apiKey) : null;
  if (!rawCredentials) {
    const thisProxyUrl = proxyUrl.replace(/\/+$/, "");

    let message = "API key not valid.";
    try {
      const proxyUrlFromKey = new TextDecoder().decode(base64UrlDecode(apiKey.split(".")[2])).replace(/\/+$/, "");
      if (proxyUrlFromKey !== thisProxyUrl) {
        message = `This API key is from another proxy (${proxyUrlFromKey}).`;
      }
    } catch {
      // Malformed key; keep the default message
    }

    message += ` You need to create an API key on this proxy's keyring (${thisProxyUrl}/keyring).`;

    trackStats("g_cli.failed.client.invalid.api_key");
    return new JaiResult(400, message, {
      metadata: new JaiResultMetadata({ apiKeyValid: false }),
    });
  }

  let credentials;
  try {
    credentials = Credentials.parse(JSON.parse(rawCredentials));
  } catch (error) {
    xlog(user, `Exception while loading credentials from keyring: ${error?.stack ?? error}`);
    trackStats("g_cli.failed.system.creds");
    return new JaiResult(500, "Invalid/missing credentials in API key");
  }

  const rcr = await geminiCliRefreshCredentials(user, credentials);
  if (!rcr.success) {
    const [errorCode, errorMessage] = rcr.error;
    trackStats("g_cli.failed.system.refresh");
    return new JaiResult(errorCode, errorMessage);
  }
  credentials = rcr.value;

  if (storage) {
    await storage.keyringPut(apiKey, JSON.stringify(credentials.json()));
  }

  const lpidr = await geminiCliLoadProjectId(user, credentials);
  if (!lpidr.success) {
    const [errorCode, errorMessage] = lpidr.error;
    trackStats("g_cli.failed.system.load");
    return new JaiResult(errorCode, errorMessage);
  }
  const projectId = lpidr.value;

  const gcexr = await geminiCliGenerateContentEx(
    user,
    credentials.access_token,
    projectId,
    model,
    messages,
    settings,
  );
  if (!gcexr.success) {
    const [errorCode, errorMessage, errorExtras] = gcexr.error;
    trackStats("g_cli.failed");
    return new JaiResult(errorCode, errorMessage, { extras: errorExtras });
  }
  const result = gcexr.value?.["response"] ?? {};

  let text = "";
  let extras = "";
  const metadata = new JaiResultMetadata();

  // lol
  const candidates = result?.["candidates"];
  if (
    result &&
    Array.isArray(candidates) &&
    candidates.length > 0 &&
    typeof candidates[0] === "object" &&
    candidates[0] !== null
  ) {
    const parts = candidates[0]?.["content"]?.["parts"];
    if (Array.isArray(parts) && parts.length > 0 && typeof parts[0]?.["text"] === "string") {
      // lmao even
      text = parts[0]["text"];
    }
  }

  const usage = result?.["usageMetadata"];
  if (usage && typeof usage === "object") {
    metadata.token_usage = new JaiResultTokenUsage({
      promptTokens: usage["promptTokenCount"],
      completionTokens: usage["candidatesTokenCount"],
      reasoningTokens: usage["thoughtsTokenCount"],
      totalTokens: usage["totalTokenCount"],
    });
  }

  if (!text) {
    // Rejection?
    xlog(user, `No result text: ${JSON.stringify(result)}`);
    trackStats("g_cli.rejected");
    return new JaiResult(502, "Response blocked/empty.", { metadata });
  }

  trackStats("g_cli.succeeded");
  return new JaiResult(200, text, { extras, metadata });
}
