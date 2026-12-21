/**
 * Data models.
 *
 * Ported from gfjproxy/models.py. The name of some fields in here may not
 * match with the source they are from.
 */

import { parseMessage, stripMessage } from "./commands.js";
import { commaSplit } from "./utils.js";

///////////////////////////////////////////////////////////////////////////////

/**
 * Model name prefixes routed to the Mistral provider (Workers-edition
 * addition; the original proxy has no Mistral support). Voxtral models are
 * excluded on purpose: they are audio models, not chat models.
 */
export const MISTRAL_MODEL_PREFIXES = [
  "mistral-",
  "magistral-",
  "ministral-",
  "pixtral-",
  "codestral-",
  "devstral-",
];

export class JaiMessage {
  /** JanitorAI Message. */
  constructor({ commands = [], content = ".", role = "user" } = {}) {
    this.commands = commands;
    this.content = content;
    this.role = role;
  }

  static parse(data) {
    if (typeof data === "string") {
      data = JSON.parse(data);
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new TypeError("Invalid data");
    }

    const jaiMsg = new JaiMessage();

    const role = data.role;
    if (role) {
      jaiMsg.role = role;
    }

    const content = data.content;
    if (content) {
      if (role === "user") {
        const [commands, parsed] = parseMessage(content);
        jaiMsg.commands = commands;
        jaiMsg.content = parsed;
      } else {
        jaiMsg.content = stripMessage(content);
      }
    }

    return jaiMsg;
  }
}

///////////////////////////////////////////////////////////////////////////////

export class JaiRequest {
  /** JanitorAI Request. */
  constructor() {
    // Authorization header
    this.api_key = "";
    this.api_key_index = 1;
    this.api_key_count = 1;

    // Request body
    this.max_tokens = 0;
    this.messages = [];
    this.models = {};
    this.stream = false;
    this.temperature = 0;
    this.frequency_penalty = 0.0;
    this.repetition_penalty = 0.0;
    this.top_k = 0;
    this.top_p = 0.0;

    // Request URL
    this.quiet = false;
    this.quiet_commands = false; // Only for testing

    // Commands
    this.use_fixturns = false;
    this.use_btrick = false;
    this.use_dice_char = false;
    this.use_noass = false;
    this.use_nobot = false;
    this.use_ooctrick = false;
    this.use_prefill = false;
    this.use_preset = null;
    this.use_search = false;
    this.use_think = false;

    this.advsettings = {};
  }

  appendMessage(role, content) {
    this.messages.push(new JaiMessage({ content, role }));
  }

  static parse(data) {
    if (typeof data === "string") {
      data = JSON.parse(data);
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new TypeError("Invalid data");
    }

    const jaiReq = new JaiRequest();

    const maxTokens = data["max_tokens"];
    if (maxTokens) {
      jaiReq.max_tokens = maxTokens;
    }

    const messages = data["messages"];
    if (messages) {
      jaiReq.messages = messages.map((jaiMsg) => JaiMessage.parse(jaiMsg));
    }

    const model = data["model"];
    if (model) {
      for (const entry of commaSplit(String(model).toLowerCase())) {
        const slashIndex = entry.indexOf("/");
        if (slashIndex !== -1) {
          // "provider/model" syntax (first slash only, like Python maxsplit=1)
          const provider = entry.slice(0, slashIndex);
          const modelName = entry.slice(slashIndex + 1);
          jaiReq.models[provider] = modelName;
        } else if (entry.startsWith("gemini-") || entry.startsWith("gemma-")) {
          jaiReq.models["google"] = entry;
        } else if (entry.startsWith("deepseek-")) {
          jaiReq.models["deepseek"] = entry;
        } else if (MISTRAL_MODEL_PREFIXES.some((prefix) => entry.startsWith(prefix))) {
          jaiReq.models["mistral"] = entry;
        } else {
          // Build a comma-separated list of unknown models
          const unknown = jaiReq.models["unknown"];
          if (unknown) {
            jaiReq.models["unknown"] = `${unknown}, ${entry}`;
          } else {
            jaiReq.models["unknown"] = entry;
          }
        }
      }
    }

    const stream = data["stream"];
    if (stream) {
      jaiReq.stream = stream;
    }

    const temperature = data["temperature"];
    if (temperature) {
      jaiReq.temperature = temperature;
    }

    const topK = data["top_k"];
    if (topK) {
      jaiReq.top_k = topK;
    }

    const topP = data["top_p"];
    if (topP) {
      jaiReq.top_p = topP;
    }

    const frequencyPenalty = data["frequency_penalty"];
    if (frequencyPenalty) {
      jaiReq.frequency_penalty = frequencyPenalty;
    }

    const repetitionPenalty = data["repetition_penalty"];
    if (repetitionPenalty) {
      jaiReq.repetition_penalty = repetitionPenalty;
    }

    return jaiReq;
  }
}

///////////////////////////////////////////////////////////////////////////////

export class JaiResultTokenUsage {
  constructor({ promptTokens = null, completionTokens = null, reasoningTokens = null, totalTokens = null } = {}) {
    this.prompt_tokens = promptTokens;
    this.completion_tokens = completionTokens;
    this.reasoning_tokens = reasoningTokens;
    this.total_tokens = totalTokens;
  }
}

export class JaiResultMetadata {
  /** JanitorAI Generate Content Result Metadata */
  constructor({ apiKeyValid = true, rejectionFeedback = "", tokenUsage = null } = {}) {
    this.api_key_valid = apiKeyValid;
    this.rejection_feedback = rejectionFeedback;
    this.token_usage = tokenUsage;
  }
}

export class JaiResult {
  /** JanitorAI Generate Content Result */

  constructor(status, message, { extras = "", metadata = null } = {}) {
    this.status = status;

    if (status === 200) {
      this.text = message;
      this.error = "";
    } else {
      this.text = "";
      this.error = message;
    }

    this.extras = extras;
    this.metadata = metadata ?? new JaiResultMetadata();
  }

  /** Python's __bool__: truthy when the result is a success. */
  valueOf() {
    return this.status === 200;
  }

  get ok() {
    return this.status === 200;
  }
}
