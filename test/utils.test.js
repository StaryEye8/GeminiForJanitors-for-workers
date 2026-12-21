/** Ported from tests/test_utils.py. */

import { describe, it, expect } from "vitest";

import { ResponseHelper, commaSplit, isProxyTest } from "../src/utils.js";

///////////////////////////////////////////////////////////////////////////////

const SAMPLE_NORMAL_CHAT_JSON = {
  messages: [
    {
      content:
        "Bot description.\n<UserPersona>User persona description</UserPersona>\n<example_dialogs>Blah blah blah</example_dialogs>\n",
      role: "system",
    },
    { content: ".", role: "user" },
    { content: "Bot initial message", role: "assistant" },
    { content: "User persona: inital message", role: "user" },
    { content: "Bot reply", role: "assistant" },
  ],
  model: "gemini-2.5-pro",
  stream: false,
  temperature: 0.8,
};

const SAMPLE_PROXY_TEST_JSON = {
  max_tokens: 10,
  messages: [{ content: "Just say TEST", role: "user" }],
  model: "gemini-2.5-pro",
  temperature: 0,
};

describe("is_proxy_test", () => {
  it("detects proxy tests", () => {
    expect(isProxyTest(SAMPLE_PROXY_TEST_JSON)).toBe(true);
    expect(isProxyTest(SAMPLE_NORMAL_CHAT_JSON)).toBe(false);
  });
});

///////////////////////////////////////////////////////////////////////////////

describe("comma_split", () => {
  it("splits and trims", () => {
    expect(commaSplit("A")).toEqual(["A"]);
    expect(commaSplit("A, B, C")).toEqual(["A", "B", "C"]);

    // Drop trailing comma(s)
    expect(commaSplit("A, B, C,")).toEqual(["A", "B", "C"]);
    expect(commaSplit("A, B, C,,")).toEqual(["A", "B", "C"]);

    // Drop leading comma(s)
    expect(commaSplit(", A, B, C")).toEqual(["A", "B", "C"]);
    expect(commaSplit(",, A, B, C")).toEqual(["A", "B", "C"]);

    // Drop extraneous comma(s)
    expect(commaSplit("A,, B, C")).toEqual(["A", "B", "C"]);
    expect(commaSplit("A,, B,, C")).toEqual(["A", "B", "C"]);
  });
});

///////////////////////////////////////////////////////////////////////////////

const newLine = "\n";
const proxyOpen = ResponseHelper.PROXY_TAG_OPEN;
const proxyClose = ResponseHelper.PROXY_TAG_CLOSE;

/** Builds the JSON body the original tests expect from a chat response.
 *  The original helper used Python's repr()[1:-1] to escape the content. */
const makeJaiResStr = (...content) => {
  const escaped = JSON.stringify(content.join("")).slice(1, -1);
  return `{"choices": [{"index": 0, "message": {"role": "assistant", "content": "${escaped}"}, "finish_reason": "stop"}]}`;
};

describe("response_helper", () => {
  // Basic error responses (Google AI or something returned an error)
  // ----------------------------------------------------------------

  it("preserves the status code", async () => {
    const res = new ResponseHelper().buildError("Lorem Ipsum", 400);
    expect(res.status).toBe(400);
  });

  it("returns plain text errors for chat responses", async () => {
    const res = new ResponseHelper().buildError("Lorem Ipsum", 400);
    expect(await res.text()).toBe("Lorem Ipsum");
  });

  it("wraps errors as JSON for proxy tests", async () => {
    const res = new ResponseHelper({ wrapErrors: true }).buildError("Lorem Ipsum", 400);
    expect(await res.text()).toBe('{"error": "PROXY ERROR 400: Lorem Ipsum"}');
  });

  it("downgrades multiple errors to a chat response", async () => {
    const res = new ResponseHelper()
      .addError("Lorem Ipsum", 400)
      .addError("Dolor Sit", 300)
      .build();
    expect(res.status).toBe(200);
  });

  it("wraps multiple errors around proxy tags", async () => {
    const res = new ResponseHelper().addError("Lorem", 400).addError("Ipsum", 300).build();
    expect(await res.text()).toBe(
      makeJaiResStr(proxyOpen, "Error 400: Lorem", newLine, "Error 300: Ipsum", proxyClose),
    );
  });

  // Basic chat responses (successful responses from Google AI)
  // ----------------------------------------------------------

  it("builds a valid chat response", async () => {
    const res = new ResponseHelper().buildMessage("Hello, World!");
    expect(res.status).toBe(200);

    expect(new ResponseHelper().addMessage("Hello, World!").message).toBe("Hello, World!");

    // Don't strip white space in this case
    expect(new ResponseHelper().addMessage("  \nZXY  \n").message).toBe("  \nZXY  \n");

    // Ensure the result is in the valid JanitorAI response format
    expect(await new ResponseHelper().buildMessage("abcdef").text()).toBe(makeJaiResStr("abcdef"));

    // wrap_errors should NOT have an effect on this
    expect(await new ResponseHelper({ wrapErrors: true }).buildMessage("abcdef").text()).toBe(
      makeJaiResStr("abcdef"),
    );

    // Ensure support for joining multiple bot messages together
    expect(new ResponseHelper().addMessage("Hello, World!", "Lorem Ipsum").message).toBe(
      "Hello, World!\nLorem Ipsum",
    );

    expect(
      await new ResponseHelper().buildMessage("Hello, World!", "Lorem Ipsum").text(),
    ).toBe(makeJaiResStr("Hello, World!", newLine, "Lorem Ipsum"));
  });

  // Basic proxy chat responses (non-inline command output from proxy)
  // -----------------------------------------------------------------

  it("wraps proxy messages", async () => {
    const helper = new ResponseHelper().addProxyMessage("Hello, World!");
    expect(helper.build().status).toBe(200);

    expect(helper.message).toBe(`${proxyOpen}Hello, World!${proxyClose}`);

    // Join multiple proxy messages together
    expect(
      new ResponseHelper().addProxyMessage("ABC").addProxyMessage("DEF").addProxyMessage("GHI")
        .message,
    ).toBe(`${proxyOpen}ABC\nDEF\nGHI${proxyClose}`);

    expect(
      await new ResponseHelper()
        .addProxyMessage("abc")
        .addProxyMessage("def")
        .addProxyMessage("ghi")
        .build()
        .text(),
    ).toBe(makeJaiResStr(proxyOpen, "abc", newLine, "def", newLine, "ghi", proxyClose));
  });

  // Complex multi-line chat responses (command output and bot responses)
  // --------------------------------------------------------------------

  it("interleaves proxy and chat messages", () => {
    // Ensure a proxy message in prefix position works
    expect(new ResponseHelper().addProxyMessage("ABC").addMessage("DEF").message).toBe(
      `${proxyOpen}ABC${proxyClose}\nDEF`,
    );

    // Ensure a proxy message in suffix position works
    expect(new ResponseHelper().addMessage("ABC").addProxyMessage("DEF").message).toBe(
      `ABC\n${proxyOpen}DEF${proxyClose}`,
    );

    // Ensure a proxy message can be sandwiched between bot responses
    expect(
      new ResponseHelper().addMessage("ABC").addProxyMessage("DEF").addMessage("GHI").message,
    ).toBe(`ABC\n${proxyOpen}DEF${proxyClose}\nGHI`);

    // Ensure proxy messages coalesce
    expect(
      new ResponseHelper()
        .addMessage("ABC")
        .addProxyMessage("LOREM")
        .addProxyMessage("IPSUM")
        .addMessage("DEF").message,
    ).toBe(`ABC\n${proxyOpen}LOREM\nIPSUM${proxyClose}\nDEF`);

    // Ensure proxy messages can be interleaved with bot responses
    expect(
      new ResponseHelper()
        .addMessage("AAA")
        .addProxyMessage("BBB")
        .addMessage("CCC")
        .addProxyMessage("DDD")
        .addMessage("EEE").message,
    ).toBe(
      [
        "AAA",
        `${proxyOpen}BBB${proxyClose}`,
        "CCC",
        `${proxyOpen}DDD${proxyClose}`,
        "EEE",
      ].join(newLine),
    );
  });

  // Complex multi-line chat responses (chat, error and proxy)
  // ---------------------------------------------------------

  it("wraps errors like proxy messages", () => {
    expect(
      new ResponseHelper().addMessage("AAA").addError("BBB", 404).addMessage("CCC").message,
    ).toBe(["AAA", `${proxyOpen}Error 404: BBB${proxyClose}`, "CCC"].join(newLine));

    // Ensure errors and proxy coalesce together
    expect(
      new ResponseHelper()
        .addMessage("AAA")
        .addError("BBB", 404)
        .addProxyMessage("CCC")
        .addMessage("DDD").message,
    ).toBe(["AAA", `${proxyOpen}Error 404: BBB\nCCC${proxyClose}`, "DDD"].join(newLine));
  });

  it("tests all features at once", async () => {
    const res = new ResponseHelper()
      .addMessage("  Bot reply with leading spaces")
      .addProxyMessage("Proxy banner")
      .addError("Proxy had an error", 500)
      .addMessage("This comes after the closing tag")
      .addMessage("Bot reply with trailing spaces  ")
      .addProxyMessage("More proxy banner")
      .addError("Proxy had another error", 502)
      .addMessage("Trailing bot reply")
      .build();

    expect(await res.text()).toBe(
      makeJaiResStr(
        "  Bot reply with leading spaces",
        newLine,
        proxyOpen + "Proxy banner" + newLine + "Error 500: Proxy had an error" + proxyClose,
        newLine,
        "This comes after the closing tag",
        newLine,
        "Bot reply with trailing spaces  ",
        newLine,
        proxyOpen +
          "More proxy banner" +
          newLine +
          "Error 502: Proxy had another error" +
          proxyClose,
        newLine,
        "Trailing bot reply",
      ),
    );
  });
});
