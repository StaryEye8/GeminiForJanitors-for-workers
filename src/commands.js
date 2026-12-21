/**
 * Commands and processing of messages.
 *
 * Ported from gfjproxy/commands.py. The Python decorator-based command
 * registry is replaced with an explicit registration helper that keeps the
 * same behavior (argspec validation, off|on|this settings, CommandExit).
 */

import { BANNER_VERSION, makeBanner, globals } from "./globals.js";
import { ResponseHelper } from "./utils.js";

///////////////////////////////////////////////////////////////////////////////

/** Coalesces multiple consecutive spaces into one. */
const stripmultispace = (string) => string.replace(/ +/g, " ");

const escapeRegex = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PROXY_TAG_REGEX = new RegExp(
  escapeRegex(ResponseHelper.PROXY_TAG_OPEN) + ".*?" + escapeRegex(ResponseHelper.PROXY_TAG_CLOSE),
  "gs",
);

/** Removes <proxy></proxy> tags and their content. */
const stripproxytext = (string) => string.replace(PROXY_TAG_REGEX, "");

/** Splits a string into '//' or longer tokens, words, white space and punctuation. */
function* tokenize(string) {
  const regex = /\/+|[\p{L}\p{N}_]+|\s+|./gu;
  for (const match of string.matchAll(regex)) {
    yield match[0];
  }
}

// Python str helpers over regex tokens
const tokenIsSpace = (token) => token.length > 0 && /^\s+$/.test(token);
const tokenIsAlnum = (token) => token.length > 0 && /^[\p{L}\p{N}]+$/u.test(token);

///////////////////////////////////////////////////////////////////////////////

export class Command {
  /** User proxy command. */

  // Command name (lowercase, without any leading //)
  name;

  // Optional command arguments (a single string, must match command argspec)
  args;

  // Command function
  func;

  constructor(name, args = "", func = null) {
    this.name = name;
    this.args = args;
    this.func = func;
  }

  /** Prefer to call this method instead of directly calling func. */
  call(user, jaiReq, response) {
    if (this.func === null) {
      throw new Error(`Calling ${this.name} without a function pointer`);
    }
    return this.func(this.args, user, jaiReq, response);
  }
}

export class CommandError extends Error {
  /** User error raised by commands. */
}

export class CommandExit extends Error {
  /** Exception to exit processing early, raised by commands. */
}

///////////////////////////////////////////////////////////////////////////////

const COMMANDS = {};

/**
 * Registers a command. Mirrors the original @command decorator:
 * - `argspec` is a regex source string; empty means the command takes no
 *   argument.
 * - `setting` marks the command as an "off|on|this" toggle for
 *   jaiReq.use_<setting> / user.use_<setting>.
 */
function command({ argspec = "", setting = null } = {}, func) {
  const regex = argspec ? new RegExp(`^(?:${argspec})$`, "u") : null;

  const wrapped = (args, user, jaiReq, response) => {
    if (regex && !regex.test(args)) {
      if (!args) {
        throw new CommandError(`\`//${func.name}\` requires an argument "\`${argspec}\`".`);
      }
      throw new CommandError(`\`//${func.name}\` only accepts "\`${argspec}\`", not \`${args}\`.`);
    }

    if (argspec === "off|on|this" && setting) {
      const attr = `use_${setting}`;

      if (args === "this") {
        jaiReq[attr] = true;
      } else if (args === "on") {
        jaiReq[attr] = true;
        user[attr] = true;
      } else {
        // "off"
        jaiReq[attr] = false;
        user[attr] = false;
      }
    }

    return func(args, user, jaiReq, response);
  };

  COMMANDS[func.name] = {
    argcount: argspec ? 1 : 0,
    func: wrapped,
  };

  return wrapped;
}

///////////////////////////////////////////////////////////////////////////////

command({}, function aboutme(args, user, jaiReq, response) {
  // U+200B ZERO WIDTH SPACE
  response.addProxyMessage(
    `Your user ID on this proxy is \`${user.xuid.toString()}\`.`,
    `You have used this proxy ${user.getRcounter()} time(s).`,
    `You were ${user.lastSeenMsg()}.`,
    "Your commands are:",
    `\u200B- //fixturns ${user.use_fixturns ? "on" : "off"}`,
    `\u200B- //btrick ${user.use_btrick ? "on" : "off"}`,
    `\u200B- //noass ${user.use_noass ? "on" : "off"}`,
    `\u200B- //dice_char ${user.use_dice_char ? "on" : "off"}`,
    `\u200B- //nobot ${user.use_nobot ? "on" : "off"}`,
    `\u200B- //ooctrick ${user.use_ooctrick ? "on" : "off"}`,
    `\u200B- //prefill ${user.use_prefill ? "on" : "off"}`,
    `\u200B- //prefill_mode ${user.prefill_mode}`,
    `\u200B- //search ${user.use_search ? "on" : "off"}`,
    `\u200B- //think ${user.use_think ? "on" : "off"}`,
    `\u200B- //think_text ${user.think_text}`,
    ...["temperature", "frequency_penalty", "repetition_penalty", "top_k", "top_p"].map(
      (setting) =>
        `\u200B- //advset_${setting} ${user.advsettings[setting] ? "on" : "off"}` +
        (user.advsettings[setting] ? ` (value \`${jaiReq[setting]}\`)` : ""),
    ),
    `This message is using API key ${jaiReq.api_key_index + 1} out of ${jaiReq.api_key_count}.`,
  );
  throw new CommandExit();
});

command({}, function banner(args, user, jaiReq, response) {
  user.doShowBanner(BANNER_VERSION);
  return response.addProxyMessage(makeBanner(globals(), jaiReq.proxyUrl ?? ""), "***");
});

command({ argspec: "[A-Za-z]+" }, function preset(args, user, jaiReq, response) {
  const PRESETS = globals().PRESETS;
  if (!(args in PRESETS)) {
    throw new CommandError(
      `"${args}" is not a valid preset.` +
        " Available presets: " +
        Object.keys(PRESETS)
          .map((key) => `\`${key}\``)
          .join(", "),
    );
  }

  jaiReq.use_preset = PRESETS[args];

  return response.addProxyMessage(`Added preset "${args}" to this message.`);
});

///////////////////////////////////////////////////////////////////////////////
//
// To add a new "off|on|this" command named xyz do the following:
// - Copy-paste any of the commands in here and write your command text
// - Add a "use_xyz" field to models.JaiRequest
// - Add a "use_xyz" getter/setter to storage.UserSettings
// - Include your command's setting to //aboutme output
// - Include your command's documentation to appropriate //help topics
// - Implement your commands' additional logic inside handlers.handleChatMessage
//
///////////////////////////////////////////////////////////////////////////////

command({ argspec: "off|on|this", setting: "fixturns" }, function fixturns(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Fix requests turns ${jaiReq.use_fixturns ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "btrick" }, function btrick(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Braille Trick ${jaiReq.use_btrick ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "noass" }, function noass(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `NoAss ${jaiReq.use_noass ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "nobot" }, function nobot(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Bot description ${jaiReq.use_nobot ? "omitted" : "kept"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "ooctrick" }, function ooctrick(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `OOC Trick ${jaiReq.use_ooctrick ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "prefill" }, function prefill(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Prefill ${jaiReq.use_prefill ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "0|1|2|3" }, function prefill_mode(args, user, jaiReq, response) {
  const mode = parseInt(args, 10);
  user.prefill_mode = mode;
  if (jaiReq.quiet_commands) {
    return response;
  }

  let modeName;
  if (mode === 0) {
    modeName = "classic";
  } else {
    const modeNames = [];
    if (mode === 1 || mode === 3) {
      modeNames.push("interaction config");
    }
    if (mode === 2 || mode === 3) {
      modeNames.push("code starter");
    }
    modeName = modeNames.join(" + ");
  }

  return response.addProxyMessage(`Prefill mode set to ${args} (${modeName})`);
});

command({ argspec: "off|on|this", setting: "search" }, function search(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Google Search ${jaiReq.use_search ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "off|on|this", setting: "think" }, function think(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Thinking ${jaiReq.use_think ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: "keep|remove" }, function think_text(args, user, jaiReq, response) {
  user.think_text = args;
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Thinking text will be ${args === "keep" ? "kept" : "removed"}.` +
      (args === "keep" ? " Make sure to have `//think on` otherwise no thinking will show up." : ""),
  );
});

///////////////////////////////////////////////////////////////////////////////

command({ argspec: "off|on|this", setting: "dice_char" }, function dice_char(args, user, jaiReq, response) {
  if (jaiReq.quiet_commands) {
    return response;
  }
  return response.addProxyMessage(
    `Character dice ${jaiReq.use_dice_char ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)." : "."),
  );
});

command({ argspec: ".+" }, function dice_roll(args, user, jaiReq, response) {
  const dice = args.replaceAll("p", "+").replaceAll("m", "-");

  const match = dice.match(/^(\d+)?d(\d+)([+-]\d+)?([a-z])?$/i);
  if (!match) {
    return response.addProxyMessage(
      `Invalid dice syntax \`${args}\`\nUse the \`//dice_help\` command for more info.`,
    );
  }

  // randint(1, faces) inclusive on both ends, like Python
  const randint = (low, high) => low + Math.floor(Math.random() * (high - low + 1));

  const count = Math.min(Math.max(parseInt(match[1] ?? "1", 10), 1), 100);
  const faces = Math.max(parseInt(match[2], 10), 2);
  const extra = parseInt(match[3] ?? "0", 10);

  const rolls = Array.from({ length: count }, () => randint(1, faces));
  const result = rolls.reduce((a, b) => a + b, 0) + extra;

  const extraStr = extra !== 0 ? ` ${extra < 0 ? "-" : "+"} ${Math.abs(extra)}` : "";

  let resultStr = `${dice} roll: ${rolls.join(" + ")}${extraStr}`;
  if (extra !== 0 || rolls.length > 1) {
    resultStr += ` = ${result}`;
  }
  resultStr += ".";

  jaiReq.appendMessage("user", ["<system>", `  User ${resultStr}.`, "</system>"].join("\n"));

  return response.addProxyMessage(resultStr);
});

///////////////////////////////////////////////////////////////////////////////

function advset(setting, args, user, jaiReq, response) {
  if (args === "this") {
    jaiReq.advsettings[setting] = true;
  } else if (args === "on") {
    jaiReq.advsettings[setting] = true;
    user.advsettings[setting] = true;
  } else {
    // "off"
    jaiReq.advsettings[setting] = false;
    user.advsettings[setting] = false;
  }

  if (jaiReq.quiet_commands) {
    return response;
  }

  const value = jaiReq[setting];

  response.addProxyMessage(
    `Advanced setting ${setting} ${args !== "off" ? "enabled" : "disabled"}` +
      (args === "this" ? " (for this message only)" : "") +
      ` with value \`${value}\`.` +
      (value ? "" : "\nMake sure to set it to nonzero in JanitorAI's Generation Settings."),
  );

  if (!value) {
    throw new CommandExit();
  }
  return response;
}

command({ argspec: "off|on|this" }, function advset_temperature(args, user, jaiReq, response) {
  return advset("temperature", args, user, jaiReq, response);
});

command({ argspec: "off|on|this" }, function advset_frequency_penalty(args, user, jaiReq, response) {
  return advset("frequency_penalty", args, user, jaiReq, response);
});

command({ argspec: "off|on|this" }, function advset_repetition_penalty(args, user, jaiReq, response) {
  return advset("repetition_penalty", args, user, jaiReq, response);
});

command({ argspec: "off|on|this" }, function advset_top_k(args, user, jaiReq, response) {
  return advset("top_k", args, user, jaiReq, response);
});

command({ argspec: "off|on|this" }, function advset_top_p(args, user, jaiReq, response) {
  return advset("top_p", args, user, jaiReq, response);
});

///////////////////////////////////////////////////////////////////////////////

const HELP_COMMANDS = `***
You can include one or more commands in your messages, separated by spaces.
You can turn on some commands and they will apply across all messages in all chats.
Some commands can be called with \`this\` to make them only apply to the next message.
Preset commands need to be called every time you want to use them.

- \`//aboutme\`
  Shows you info about your proxy usage and what commands you have turned on or off.

- \`//banner\`
  Shows you the banner, regardless of whether you have seen it before or if you use the \`/quiet/\` URL.

- \`//help advsettings|commands|dice|multikey|providers\`
  Shows you info about specific topics or proxy features.

- \`//fixturns on|off|this\`
  Adds an empty user message to the end of the conversation, fixing the issues with models that can't take prefills right away.

- \`//noass on|off|this\`
  Coalesces the entire chat history into a single message, hopefully bypassing content filters. May break some models.

- \`//btrick on|off|this\`
  Uses U+2800 Braille Pattern Blank when talking to the AI to help bypass content filters.

- \`//ooctrick on|off|this\`
  Inserts two fake OOC messages into the chat when generating, hopefully fooling the content filters and bypassing them.

- \`//prefill on|off|this\`
  Adds a prefill/jailbreak to the chat. This could help prevent errors, but it is not guaranteed.

- \`//prefill_mode 0|1|2|3\`
  Selects what kind of prefill/jailbreak to use: classic (0), interaction config (1), starter (2), combined (3).

- \`//search on|off|this\`
  Enables the use of Google Search, allowing the model to look up any information relevant to the chat.

- \`//think on|off|this\`
  Tricks Gemini into doing its thinking inside the response to bypass content filters. *Note:* this might cause ᐸthinkᐳ/ᐸresponseᐳ to leak into the bot's messages.

- \`//think_text keep|remove\`
  Configures the proxy to either include the model's thinking in the response or remove it entirely.

- \`//nobot on|off|this\`
  Removes the bot's description from the chat, in case it contains ToS-breaking content. *Note:* use this only as a last resort. This will negatively impact your chat.

- \`//preset gigakostyl\`
  Adds a simple writing guideline for NSFW roleplay, plus "X-ray views" to sex scenes.

- \`//preset minipopka\`
  Adds a longer writing guideline to enhance narration and NSFW roleplay.

- \`//dice_roll [count]d(faces)[(p|m)(extra)]\`
- \`//dice_char on|off|this\`
  Rolls dices using proxy-provided random numbers. See \`//help dice\` for more info.

- \`//advset_temperature on|off|this\`
- \`//advset_frequency_penalty on|off|this\`
- \`//advset_repetition_penalty on|off|this\`
- \`//advset_top_k on|off|this\`
- \`//advset_top_p on|off|this\`
  Controls whether to apply advanced settings to the model. See \`//help advsettings\` for more info.
`;

const HELP_ADVSETTINGS = `***
# **Advanced Settings**

The proxy supports passing advanced settings to providers to tweak how the AI writes.

You can configure these in JanitorAI's Generation Settings.
They must be set to a number greater than zero in JanitorAI to apply.
Most of these also require a specific command to be enabled in the proxy.

## **Temperature**
\`//advset_temperature on|off|this\`

Controls how predictable the AI's word choises are.
- Low temperature makes the AI prefer more common or likely words.
- High temperature makes the AI to chose words more freely or randomly.

Setting temperature to zero makes the AI to always try to the exact same response.

## **Max Tokens**
The proxy always ignores this setting.

Limits how much the AI can write, however it cuts the thinking process too early
and usually leads to error and degraded responses, this it is ignored.

## **Context Size**

Controls how much of the chat history JanitorAI sends to the proxy.
- Low context size makes the AI forgetful and unware of older messages.
- High context size provides the AI with much more of the chat history.

Setting context size too high can cause Tokens Per Minute errors.

## **Top K**
\`//advset_top_k on|off|this\`
Not supported by \`z_ai\` models.

Sets an exact limit on how many words the AI can pick from.
- Low top k makes the AI pick from a small list of common words.
- High top k makes the AI pick from a larger list of words, common and uncommon.

Setting top k too hich can make the AI to accidentally use gibberish or random symbols.

## **Top P**
\`//advset_top_p on|off|this\`

Makes the selection of words the AI can pick from based on how likely they are.
- Low top p makes the AI pick only from the most common words.
- High top p makes the pick from a larger selection of words.

## **Repetition Penalty**
\`//advset_repetition_penalty on|off|this\`
Not supported by \`z_ai\` and some \`google\` models.

Encourages the AI to use new words.

The proxy always implements this setting as "Presence Penalty" for compatibility.

## **Frequency Penalty**
\`//advset_frequency_penalty on|off|this\`
Not supported by \`z_ai\` and some \`google\` models.

Prevents the AI from overusing specific words it has already generated.
`;

const HELP_DICE = `***
# **Dice Commands**

Language models can't produce random numbers without bias.
The proxy can provide the model with random numbers, allowing for a more authentic experience.
Use the \`//dice_roll\` command to roll any dice you specify, let the proxy generate the outcome and let the model interpret it for you.

## **Dice Specification**

To make a \`//dice_roll\` you first need to describe which kind of dice you want to roll.
Examples: use \`//dice_roll d6\` to roll one six-faced dice, use \`//dice_roll 3d20\` to roll three twenty-faced dice.
The syntax is \`//dice_roll [count]d(faces)[(p|m)(extra)]\`. Stuff inside (parens) is mandatory, stuff inside [brackets] is optional.
You must specify how many \`faces\` the dice you want to roll has. Any number greater than 1 works. Examples: \`d6\`, \`d20\`, \`d100\`.
You can add a \`count\` to roll the given dice multiple times. Any number greater than 1 works. Examples: \`2d10\`, \`8d15\`.
You can add or substract a fixed amount, the \`extra\`, to the end result. You must specify whether to add (\`p\` for "plus") or substract (\`m\` for "minus"). Any number works. Examples: \`d20p5\`, \`d3m2\`.
You can use all these features at the same time. Example: \`//dice_roll 5d20p10\` means "roll a twenty-faced dice five times and then add 10".

## **The \`//dice_roll\` and \`//dice_char\` commands**

When you use the \`//dice_roll\` command, you and the model get to see the result. This command is for your use.
When you enable the \`//dice_char\` command, the proxy will roll a dice on every message, hidden from you, in behalf of the character you are role-playing with.
The \`//dice_char\` command is for passively providing randomness to the environment and the character.
You can use the \`//dice_roll\` command multiple times in a single message for multiple separate dice rolls. The \`//dice_char\` command only rolls one dice per message.

## **Summary**

- \`//dice_roll [count]d(faces)[(p|m)(extra)]\`
  Rolls a dice for you.

- \`//dice_char on|off|this\`
  Rolls a hidden dice for the character on every message.
`;

const HELP_MULTIKEY = `***
# **Multiple API Keys**

You can put multiple API keys, separated by commas, in your proxy settings. You can have multiples keys from the same company as well as from different companies.

The proxy switches between them on every request you make (chat message, enhance draft, continue reply, auto summarize).

You can use this to get more messages out of keys with limited quotas (such as Requests per Day) by distributing your usage across multiple of them.

## **Notes**

There is no limit as to how many keys you can use.

The proxy goes one by one through every key in the same order you put them.

After going through all your keys, the proxy loops to your first key and start over.

Your commands are stored in your first key. If you change the first key on your proxy settings, then you will have to send your commands again.
`;

const HELP_PROVIDERS = `***
# **Model Providers**

This proxy supports different AI companies, called providers, for models and API keys.

The proxy will try to automatically dispatch your requests to the appropriate provider, given your models and API keys. If that fails, you can always override the proxy's dispatch logic by adding the provider at the start of the model name or the API key. For example: \`google/AQ.Ab8RN...\` (Vertex AI API key), \`openrouter/z-ai/glm-4.5-air:free\` (Z.AI model through OpenRouter).

## **Google AI Studio and Vertex AI** (\`google\`)

\`https://aistudio.google.com/\`

All models that start with \`gemini-\` or \`gemma-\` will be routed to Google.

All API keys that start with \`AIza\` will be used with Google models. Vertex AI API keys have a different format and you must add \`google/\` at the start.

## **Cerebras Cloud Inference** (\`cerebras\`)

\`https://cloud.cerebras.ai/\`

To use any Cerebras model, you must add \`cerebras/\` at the start.

All API keys that start with \`csk-\` will be used with Cerebras models.

## **DeepSeek** (\`deepseek\`)

\`https://platform.deepseek.com/\`

To use any DeepSeek model, you must add \`deepseek/\` at the start.

You must add \`deepseek/\` at the start of any DeepSeek API key.

## **Mistral La Plateforme** (\`mistral\`)

\`https://console.mistral.ai/\`

Models that start with \`mistral-\`, \`magistral-\`, \`ministral-\`, \`pixtral-\`, \`codestral-\` or \`devstral-\` will be routed to Mistral. For any other Mistral model, you must add \`mistral/\` at the start.

Mistral API keys have no distinctive prefix and you must add \`mistral/\` at the start of any Mistral API key.

## **Nvidia NIM** (\`nvidia\`)

\`https://build.nvidia.com/\`

To use any model through Nvidia NIM, you must add \`nvidia/\` first and then the full model name.

All API keys that start with \`nvapi-\` will be used with Nvidia NIM.

## **OpenRouter** (\`openrouter\`)

\`https://openrouter.ai/\`

To use any model through OpenRouter, you must add \`openrouter/\` first and then the full model name.

All API keys that start with \`sk-or-v1-\` will be used with OpenRouter.

## **Z.AI** (\`z_ai\`)

\`https://chat.z.ai/\`

To use any Z.AI model, you must add \`z_ai/\` at the start.

You must add \`z_ai/\` at the start of any Z.AI API key.
`;

const HELP = {
  advsettings: HELP_ADVSETTINGS,
  commands: HELP_COMMANDS,
  dice: HELP_DICE,
  multikey: HELP_MULTIKEY,
  providers: HELP_PROVIDERS,
};

command({ argspec: ".+" }, function help(args, user, jaiReq, response) {
  response.addProxyMessage(
    HELP[args] ??
      `There is no help topic \`${args}\`.\n` +
        "Available topics are: `commands`, `dice`, `multikey`, `providers`.",
  );
  throw new CommandExit();
});

///////////////////////////////////////////////////////////////////////////////

/**
 * Parses a message into a list of commands and the message's content.
 * Returns [commands, content].
 */
export function parseMessage(message) {
  message = message.trim();

  if (!message.includes("//")) {
    // No commands to parse
    return [[], stripmultispace(message)];
  }

  const commands = [];
  const content = [];

  let cmdArgcount = 0;
  let prevToken = "";

  for (const token of tokenize(message)) {
    if (!cmdArgcount) {
      const cmd = COMMANDS[token.toLowerCase()];
      if (prevToken.startsWith("//") && cmd) {
        cmdArgcount = cmd.argcount;
        commands.push(new Command(token, "", cmd.func));
        content.pop(); // Remove "//" token
      } else {
        content.push(token);
      }
    } else if (tokenIsSpace(token)) {
      continue; // Skip white space between a command and its arguments
    } else if (tokenIsAlnum(token)) {
      cmdArgcount -= 1;
      commands[commands.length - 1].args += token; // Valid argument
    } else {
      // Invalid token means there was no valid or not enough arguments
      cmdArgcount = 0; // Stop parsing
      content.push(token); // Add the token as if there wasn't a command
      // The command function will show the appropriate error to the user
    }

    prevToken = token;
  }

  return [commands, stripmultispace(content.join("").trim())];
}

///////////////////////////////////////////////////////////////////////////////

/** Cleans up the text of a message, meant for model's output. */
export function stripMessage(rawMessage) {
  const message = stripproxytext(rawMessage.replace(/^\n+|\n+$/g, "")).split("\n");

  if (message.length === 0) {
    return "";
  }

  const result = [];

  for (let line of message) {
    const index = Math.max(line.indexOf("-"), line.indexOf("*"));
    const prefix = index === -1 ? "" : line.slice(0, index);
    const isList = index !== -1 && prefix.length > 0 && /^\s+$/.test(prefix);

    if (isList) {
      line = line.replace(/\s+$/, "");
    } else {
      line = line.trim();
    }

    if (isList) {
      line = line.slice(0, index) + stripmultispace(line.slice(index));
    } else {
      line = stripmultispace(line);
    }

    result.push(line);
  }

  return result.join("\n");
}
