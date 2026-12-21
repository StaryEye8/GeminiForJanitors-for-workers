/**
 * Global HTTP client helper.
 *
 * Ported from gfjproxy/http_client.py. The original wraps httpx2 with a
 * common User-Agent, no redirects and per-request timeouts. On Workers,
 * fetch() is used with AbortSignal timeouts and `redirect: "manual"` to
 * mirror httpx's default follow_redirects=False behavior.
 */

import { globals } from "../globals.js";

export class HttpError extends Error {
  constructor(message, response) {
    super(message);
    this.name = "HttpError";
    this.response = response; // Workers Response object
  }

  get status() {
    return this.response.status;
  }

  get isClientError() {
    return this.response.status >= 400 && this.response.status < 500;
  }

  get isServerError() {
    return this.response.status >= 500 && this.response.status < 600;
  }

  /** Python's httpx Response.raise_for_status(): raises on 4xx/5xx only. */
  raiseForStatus() {
    if (this.isClientError || this.isServerError) {
      throw this;
    }
    return this;
  }

  async json() {
    return this.response.json();
  }

  async text() {
    return this.response.text();
  }
}

export class TimeoutError extends Error {
  constructor() {
    super("Request timed out");
    this.name = "TimeoutError";
  }
}

/**
 * Performs a fetch with the proxy's common headers and timeout.
 * Returns a Workers Response. Throws TimeoutError on timeout.
 */
export async function httpFetch(url, { method = null, headers = {}, json = null, form = null, body = null, timeout = null, redirect = "manual" } = {}) {
  const G = globals();

  const effectiveTimeout = (timeout ?? G.PROCESS_TIMEOUT) * 1000;

  // Like httpx's client.post(..., json=...): a body implies POST
  const effectiveMethod = method ?? (json !== null || form !== null || body !== null ? "POST" : "GET");

  const finalHeaders = {
    "User-Agent": `gfjproxy/${G.PROXY_VERSION}`,
    ...headers,
  };

  let finalBody = body;
  if (json !== null) {
    finalBody = JSON.stringify(json);
    if (!("Content-Type" in finalHeaders) && !("content-type" in finalHeaders)) {
      finalHeaders["Content-Type"] = "application/json";
    }
  } else if (form !== null) {
    finalBody = new URLSearchParams(form).toString();
    if (!("Content-Type" in finalHeaders) && !("content-type" in finalHeaders)) {
      finalHeaders["Content-Type"] = "application/x-www-form-urlencoded";
    }
  }

  let response;
  try {
    response = await fetch(url, {
      method: effectiveMethod,
      headers: finalHeaders,
      body: finalBody,
      redirect,
      signal: AbortSignal.timeout(effectiveTimeout),
    });
  } catch (error) {
    // AbortSignal.timeout rejects with a DOMException named "TimeoutError"
    // (or "AbortError" in some runtimes), not with our TimeoutError class.
    // Normalize it so provider `instanceof TimeoutError` checks work like
    // httpx.TimeoutException did in the Python original.
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new TimeoutError();
    }
    throw error;
  }

  return response;
}

/**
 * GET that returns a HttpError-wrapped response (raiseForStatus available).
 */
export async function httpGet(url, opts = {}) {
  const response = await httpFetch(url, opts);
  return new HttpError("", response); // wrapper; raiseForStatus() throws when needed
}

/**
 * POST JSON and return a raise-able HttpError wrapper.
 */
export async function httpPostJson(url, { headers = {}, json, timeout = null, redirect = "manual" } = {}) {
  const response = await httpFetch(url, { method: "POST", headers, json, timeout, redirect });
  return new HttpError("", response);
}

/** Parses a response body as JSON, returning null on failure. */
export async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Reads a response body as text, returning "" on failure. */
export async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
