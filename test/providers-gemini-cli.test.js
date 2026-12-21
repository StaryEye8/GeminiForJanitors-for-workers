import { describe, expect, it } from "vitest";

import { initGlobals, setGlobals } from "../src/globals.js";
import {
  Credentials,
  geminiCliRefreshCredentials,
} from "../src/providers/gemini_cli.js";

describe("geminiCliRefreshCredentials", () => {
  it("reports missing OAuth configuration without making a request", async () => {
    setGlobals(initGlobals({}));
    const credentials = new Credentials({
      access_token: "expired-access-token",
      expiry_date: new Date(0),
      id_token: "id-token",
      refresh_token: "refresh-token",
      scope: "",
    });

    await expect(geminiCliRefreshCredentials(null, credentials)).resolves.toEqual({
      success: false,
      value: null,
      error: [503, "Gemini CLI OAuth client is not configured on this proxy"],
    });
  });
});
