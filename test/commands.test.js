/** Ported from tests/test_commands.py. */

import { describe, it, expect } from "vitest";

import { Command, parseMessage, stripMessage } from "../src/commands.js";
import { ResponseHelper } from "../src/utils.js";

///////////////////////////////////////////////////////////////////////////////

// [input message, output message, commands]
const SAMPLE_PARSED_MESSAGES = [
  // No commands to parse
  ["Hello, World!", "Hello, World!", []],
  // Single commands
  ["//banner", "", [new Command("banner")]], // This one requires no argument
  ["//nobot on", "", [new Command("nobot", "on")]],
  ["//prefill on", "", [new Command("prefill", "on")]],
  // Multiple commands and white space
  ["//banner//banner//banner", "", [new Command("banner"), new Command("banner"), new Command("banner")]],
  ["//banner //banner //banner", "", [new Command("banner"), new Command("banner"), new Command("banner")]],
  [
    "//prefill on//prefill on//prefill on",
    "",
    [new Command("prefill", "on"), new Command("prefill", "on"), new Command("prefill", "on")],
  ],
  [
    "//prefill on //prefill on //prefill on",
    "",
    [new Command("prefill", "on"), new Command("prefill", "on"), new Command("prefill", "on")],
  ],
  // Command in leading/trailing position with user messages
  ["//banner Lorem", "Lorem", [new Command("banner")]],
  ["Lorem //banner", "Lorem", [new Command("banner")]],
  ["//banner Lorem //banner", "Lorem", [new Command("banner"), new Command("banner")]],
  // Commands interspaced with user messages
  [
    "//banner Lorem //banner Ipsum //banner",
    "Lorem Ipsum",
    [new Command("banner"), new Command("banner"), new Command("banner")],
  ],
  [
    "//prefill on Lorem //prefill on Ipsum //prefill on",
    "Lorem Ipsum",
    [new Command("prefill", "on"), new Command("prefill", "on"), new Command("prefill", "on")],
  ],
];

describe("parse_message", () => {
  it.each(SAMPLE_PARSED_MESSAGES)("parses %j", (inputMsg, outputMsg, cmdList) => {
    const [commands, content] = parseMessage(inputMsg);
    // The original Command dataclass excluded `func` from comparison
    expect(commands.map((c) => ({ name: c.name, args: c.args }))).toEqual(
      cmdList.map((c) => ({ name: c.name, args: c.args })),
    );
    expect(content).toBe(outputMsg);
  });
});

///////////////////////////////////////////////////////////////////////////////

const SAMPLE_BASIC_MESSAGE_STRIPPING = [
  // Don't alter simple messages
  ["Hello, World!", "Hello, World!"],
  // Strip leading/trailing lines
  ["Hello, World!\n", "Hello, World!"],
  ["\nHello, World!", "Hello, World!"],
  ["\nHello, World!\n", "Hello, World!"],
  // Remove leading/trailing white space around simple messages
  ["  abcdef", "abcdef"],
  ["abcdef  ", "abcdef"],
  ["  abcdef  ", "abcdef"],
  // Preserve markdown list indentations but still strip trailing white space
  ["- The ", "- The"],
  ["  - quick ", "  - quick"],
  ["     - brown ", "     - brown"],
  ["       - fox", "       - fox"],
  ["* Jumps ", "* Jumps"],
  ["  * over ", "  * over"],
  ["     * lazy", "     * lazy"],
  ["       * dog", "       * dog"],
  // Coalesce spaces between words
  ["a b c", "a b c"],
  ["a   b   c", "a b c"],
  ["   a   b     c ", "a b c"],
  // Coalesce spaces between list markers and content
  ["- Lorem", "- Lorem"],
  ["  -   Ipsum", "  - Ipsum"],
  ["* Lorem", "* Lorem"],
  ["  *   Ipsum", "  * Ipsum"],
  // Do not coalesce consecutive empty lines together
  ["A\nB\nC", "A\nB\nC"],
  ["A\n\nB\nC", "A\n\nB\nC"],
  ["A\n\nB\n\n\nC", "A\n\nB\n\n\nC"],
  // Remove leading/trailing white space per line
  ["  A\nB  \n  C  ", "A\nB\nC"],
];

describe("strip_message (basic)", () => {
  it.each(SAMPLE_BASIC_MESSAGE_STRIPPING)("strips %j", (inputStr, outputStr) => {
    expect(stripMessage(inputStr)).toBe(outputStr);
  });
});

///////////////////////////////////////////////////////////////////////////////

const PROXY_OPEN = ResponseHelper.PROXY_TAG_OPEN;
const PROXY_CLOSE = ResponseHelper.PROXY_TAG_CLOSE;

const SAMPLE_PROXY_MESSAGE_STRIPPING = [
  // Whole message comes from proxy
  [`${PROXY_OPEN}Lorem Ipsum${PROXY_CLOSE}`, ""],
  // Handle leading/trailing model messages
  [`AAA${PROXY_OPEN}XXX${PROXY_CLOSE}`, "AAA"],
  [`${PROXY_OPEN}XXX${PROXY_CLOSE}BBB`, "BBB"],
  [`AAA${PROXY_OPEN}XXX${PROXY_CLOSE}BBB`, "AAABBB"],
  // Handle model messages sandwiched in between proxy messages
  [`${PROXY_OPEN}XXX${PROXY_CLOSE}ABC${PROXY_OPEN}YYY${PROXY_CLOSE}`, "ABC"],
  // Handle proxy messages that span across multiple lines
  [`ABCDEF${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}`, "ABCDEF"],
  [`${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}ABCDEF`, "ABCDEF"],
  [`ABC${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}DEF`, "ABCDEF"],
  // Handle multiple multi-line proxy messages
  [
    `111${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}\n` +
      `${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}222\n` +
      `333${PROXY_OPEN}XXX\nYYY${PROXY_CLOSE}444`,
    "111\n222\n333444",
  ],
];

describe("strip_message (proxy)", () => {
  it.each(SAMPLE_PROXY_MESSAGE_STRIPPING)("removes proxy tags from %j", (inputStr, outputStr) => {
    expect(stripMessage(inputStr)).toBe(outputStr);
  });
});
