/**
 * Keyring routes: GET /keyring and POST /keyring/api.
 *
 * Ported from gfjproxy/routes/keyring.py. The keyring lets users exchange
 * Gemini CLI OAuth credentials for a proxy-specific API key.
 */

import { globals } from "../globals.js";
import { renderKeyring } from "../templates.js";
import { xlog, xlogtime, base64UrlEncode, base64UrlDecode } from "../utils.js";
import { JaiMessage } from "../models.js";
import {
  Credentials,
  geminiCliGenerateContentEx,
  geminiCliLoadProjectId,
  geminiCliRefreshCredentials,
} from "../providers/gemini_cli.js";
import { hmacSha256 } from "../xuid.js";

const html = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

export async function handleKeyringIndex(request) {
  const G = globals();

  const requestPath = new URL(request.url).pathname;
  if (requestPath !== "/keyring") {
    return new Response(null, { status: 301, headers: { Location: "/keyring" } });
  }

  xlog(null, "Handling keyring index");

  return html(
    renderKeyring({
      title: `Keyring - ${G.PROXY_NAME}`,
      url: new URL(request.url).origin,
      placeholder:
        "{\n" +
        '  "access_token": "...",\n' +
        '  "scope": "...",\n' +
        '  "token_type": "...",\n' +
        '  "id_token": "...",\n' +
        '  "expiry_date": ...,\n' +
        '  "refresh_token": "..."\n' +
        "}\n",
    }),
  );
}

export async function handleKeyringApi(request, storage, proxyUrl) {
  const G = globals();

  let requestJson = null;
  try {
    requestJson = await request.json();
  } catch {
    requestJson = null;
  }
  if (!requestJson || typeof requestJson !== "object") {
    // This should never happen.
    return json({ error: "Missing/invalid JSON in API call." }, 400);
  }

  const credsType = requestJson["credsType"];
  if (credsType !== "gemini_cli") {
    return json(
      { error: `Missing/invalid credentials type in API call: "${credsType}".` },
      400,
    );
  }

  const model = requestJson["model"];
  if (typeof model !== "string") {
    return json({ error: "Missing/invalid model in API call." }, 400);
  }

  let credentials;
  try {
    const rawCredentials = requestJson["creds"];
    if (typeof rawCredentials !== "object" || rawCredentials === null) {
      return json({ error: "Missing/invalid credentials in API call." }, 400);
    }
    credentials = Credentials.parse(rawCredentials);
  } catch (error) {
    return json({ error: error.message }, 400);
  }

  const refTime = xlogtime(null, "Keyring processing");

  ///////////////////////////////////////////////////////////////////////////////
  // Step 1: Validate that the credentials work.
  // Basically just test that we can use Gemini CLI and make it generate a string.
  // Test that it can return the string "HELLO" similar to a JanitorAI proxy test.

  const rcr = await geminiCliRefreshCredentials(null, credentials);
  if (!rcr.success) {
    const [errorCode, errorMessage] = rcr.error;
    xlog(null, `Keyring processing failed: ${errorCode}: ${errorMessage}`);
    return json({ error: errorMessage }, errorCode);
  }
  credentials = rcr.value;

  const lpidr = await geminiCliLoadProjectId(null, credentials);
  if (!lpidr.success) {
    const [errorCode, errorMessage] = lpidr.error;
    xlog(null, `Keyring processing failed: ${errorCode}: ${errorMessage}`);
    return json({ error: errorMessage }, errorCode);
  }
  const projectId = lpidr.value;

  const gcexr = await geminiCliGenerateContentEx(
    null,
    credentials.access_token,
    projectId,
    model,
    [new JaiMessage({ content: "Just say HELLO" })],
    { temperature: 0 },
  );
  if (!gcexr.success) {
    const [errorCode, errorMessage, errorExtra] = gcexr.error;
    xlog(null, `Keyring processing failed: ${errorCode}: ${errorMessage}`);
    return json({ error: errorMessage, extra: errorExtra }, errorCode);
  }

  const text =
    gcexr.value?.["response"]?.["candidates"]?.[0]?.["content"]?.["parts"]?.[0]?.["text"] ?? "";

  if (!text.trim().toUpperCase().startsWith("HELLO")) {
    const errorCode = 502;
    const errorMessage = `Gemini CLI gave an unexpected response: ${JSON.stringify(text)}`;
    xlog(null, `Keyring processing failed: ${errorCode}: ${errorMessage}`);
    return json({ error: errorMessage }, errorCode);
  }

  ///////////////////////////////////////////////////////////////////////////////
  // Step 2: Generate an API key for the user.
  // Now that we have valid credentials that work, we can give the user a key.
  // The key is based on the proxy's URL and the credentials' subject field.
  // Both values are (hopefully) unique and stable so the key can be as well.

  let subjectDigest;
  try {
    const jwt = credentials.id_token.split(".");
    const jwtPayload = new TextDecoder().decode(base64UrlDecode(jwt[1]));
    const jwtPayloadJson = JSON.parse(jwtPayload);
    const subject = jwtPayloadJson["sub"];
    subjectDigest = await hmacSha256(G.XUID_SECRET || "gfjproxy-dev-secret", subject);
  } catch (error) {
    xlog(null, `Keyring processing exception during key generation: ${error?.stack ?? error}`);
    return json({ error: "Credentials have missing/invalid id_token" }, 400);
  }

  const apiKey = [
    "gfjproxy.gemini_cli",
    base64UrlEncode(proxyUrl),
    base64UrlEncode(subjectDigest),
  ].join(".");

  await storage.keyringPut(apiKey, JSON.stringify(credentials.json()));

  xlogtime(null, "Keyring processing done", refTime);

  return json({ value: apiKey }, 200);
}
