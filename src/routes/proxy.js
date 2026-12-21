/**
 * Main proxy route: POST /, /chat/completions, /quiet/, /quiet/chat/completions.
 *
 * Ported from gfjproxy/routes/proxy.py.
 */

import { globals } from "../globals.js";
import { CooldownPolicy, getCooldown } from "../cooldown.js";
import { handleChatMessage, handleProxyTest } from "../handlers.js";
import { xlog, xlogtime } from "../utils.js";
import { JaiRequest } from "../models.js";
import { ResponseHelper, commaSplit, isProxyTest } from "../utils.js";
import { XUID } from "../xuid.js";
import { UserSettings } from "../storage.js";

/** The cooldown policy, re-parsed when the cooldown variable changes. */
let cachedPolicy = null;
let cachedPolicyText = null;

function cooldownPolicy() {
  const G = globals();
  if (cachedPolicy === null || cachedPolicyText !== G.COOLDOWN) {
    cachedPolicy = CooldownPolicy.parse(G.COOLDOWN);
    cachedPolicyText = G.COOLDOWN;
    xlog(null, `Using cooldown policy ${cachedPolicy}`);
  }
  return cachedPolicy;
}

export async function handleProxy(request, storage, proxyUrl) {
  const G = globals();

  let requestJson = null;
  try {
    requestJson = await request.json();
  } catch {
    requestJson = null;
  }
  if (!requestJson || typeof requestJson !== "object") {
    // This should never happen.
    return new Response("Bad Request. Missing or invalid JSON.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const requestPath = new URL(request.url).pathname;

  const jaiReq = JaiRequest.parse(requestJson);
  jaiReq.quiet = requestPath.includes("/quiet/");
  jaiReq.proxyUrl = proxyUrl;

  const proxyTest = isProxyTest(requestJson);

  const response = new ResponseHelper({ useStream: jaiReq.stream, wrapErrors: proxyTest });

  // JanitorAI provides the user's API key through HTTP Bearer authentication.
  // Google AI cannot be used without an API key and neither can this proxy.

  const authorization = request.headers.get("authorization") ?? "";
  // Python: split(" ", maxsplit=1) — the token itself may contain spaces
  const spaceIndex = authorization.indexOf(" ");
  const requestAuth =
    spaceIndex === -1
      ? [authorization]
      : [authorization.slice(0, spaceIndex), authorization.slice(spaceIndex + 1)];
  if (requestAuth.length !== 2 || requestAuth[0].toLowerCase() !== "bearer") {
    return response.buildError("Unauthorized. API key required.", 401);
  }

  const apiKeys = commaSplit(requestAuth[1]);
  const xuid = await XUID.create(apiKeys[0], G.XUID_SECRET || "gfjproxy-dev-secret");

  if (!(await storage.lock(xuid))) {
    xlog(xuid, "User attempted concurrent use");
    return response.buildError("Concurrent use is not allowed. Please wait a moment.", 403);
  }

  const user = await UserSettings.create(storage, xuid);

  // Cheap and easy rate limiting

  const seconds = user.lastSeen();
  const cooldown = getCooldown(cooldownPolicy());
  const delay = seconds && cooldown ? cooldown - seconds : 0;
  if (delay > 0) {
    xlog(user, `User told to wait ${delay} seconds`);
    await storage.unlock(xuid);
    return response.buildError(`Please wait ${delay} seconds.`, 429);
  }

  // Handle user's request

  const rcounter = user.getRcounter();
  const apiKeyIndex = rcounter % apiKeys.length;
  user.incRcounter();

  jaiReq.api_key = apiKeys[apiKeyIndex];
  jaiReq.api_key_index = apiKeyIndex;
  jaiReq.api_key_count = apiKeys.length;

  const logDetails = [`User ${user.lastSeenMsg()}`, `Request #${user.getRcounter()}`];

  if (apiKeys.length > 1) {
    logDetails.push(`Key ${apiKeyIndex + 1}/${apiKeys.length}`);
  }

  const refTime = xlogtime(
    user,
    `Processing ${jaiReq.stream ? "stream " : ""}${requestPath} (${logDetails.join(", ")})`,
  );

  try {
    if (Object.keys(jaiReq.models).length === 0) {
      response.addError("Please specify a model.", 400);
    }
    const unknown = jaiReq.models["unknown"];
    if (unknown) {
      response.addError(
        `Unknown model(s): ${unknown}\n` +
          "Make sure to use OpenRouter syntax `provider/model`.\n" +
          "Examples: `google/gemini-2.5-flash`, `cerebras/llama3.1-8b`, `deepseek/deepseek-chat`, etc.",
        400,
      );
    } else if (proxyTest) {
      await handleProxyTest(user, jaiReq, response, { storage, proxyUrl });
    } else {
      await handleChatMessage(user, jaiReq, response, { storage, proxyUrl });
    }
  } catch (error) {
    response.addError("Internal Proxy Error", 500);
    console.error(error?.stack ?? String(error));
  }

  if (200 <= response.status && response.status <= 299) {
    xlogtime(user, "Processing succeeded", refTime);

    if (!proxyTest) {
      const announcement = await storage.getAnnouncement();
      if (announcement) {
        response.addProxyMessage(`***\n${announcement}\n***`);
      }
    }
  } else {
    const messages = response.message.split("\n");
    xlogtime(user, `Processing failed: ${messages[0]}`, refTime);
    for (const message of messages.slice(1)) {
      xlog(user, `> ${message}`);
    }
  }

  if (user.valid) {
    await user.save();
  } else {
    xlog(user, "Invalid user not saved");
  }

  await storage.unlock(xuid);

  return response.build();
}
