/**
 * Cooldown policy parsing and application.
 *
 * Ported from gfjproxy/cooldown.py. The Python original only applies a
 * cooldown when a bandwidth usage value is available (queried from Render's
 * API). Cloudflare does not expose an equivalent API for this proxy, so on
 * Workers an unavailable usage is treated as zero bandwidth: plain entries
 * such as "30" apply always, bandwidth-thresholded entries ("60:70") apply
 * only if bandwidth tracking is somehow available.
 */

///////////////////////////////////////////////////////////////////////////////

export class Cooldown {
  /** Cooldown duration in seconds. */
  duration;
  /** Bandwidth threshold in GiB. */
  bandwidth;

  constructor({ duration, bandwidth = 0 } = {}) {
    this.duration = duration;
    this.bandwidth = bandwidth;
  }

  static parse(text) {
    const index = text.indexOf(":");
    if (index > 0) {
      return new Cooldown({
        duration: parseInt(text.slice(0, index), 10),
        bandwidth: parseInt(text.slice(index + 1), 10),
      });
    }
    if (text) {
      return new Cooldown({ duration: parseInt(text, 10) });
    }
    return new Cooldown({ duration: 0 });
  }

  toString() {
    return this.bandwidth !== 0 ? `${this.duration}:${this.bandwidth}` : `${this.duration}`;
  }
}

///////////////////////////////////////////////////////////////////////////////

export class CooldownPolicy {
  constructor(cooldowns) {
    this.cooldowns = cooldowns;
  }

  static parse(text) {
    const cooldowns = text
      .replace(/ /g, "")
      .split(",")
      .map((step) => Cooldown.parse(step));

    cooldowns.sort((a, b) => b.bandwidth - a.bandwidth);

    // groupby equivalent: keep the max-duration cooldown per bandwidth value
    const result = [];
    let groupStart = 0;
    while (groupStart < cooldowns.length) {
      let end = groupStart;
      while (end < cooldowns.length && cooldowns[end].bandwidth === cooldowns[groupStart].bandwidth) {
        end++;
      }
      let best = cooldowns[groupStart];
      for (let i = groupStart + 1; i < end; i++) {
        if (cooldowns[i].duration > best.duration) best = cooldowns[i];
      }
      result.push(best);
      groupStart = end;
    }

    return new CooldownPolicy(result);
  }

  toString() {
    return this.cooldowns.map(String).join(", ");
  }

  /** Applies the policy to a bandwidth value in MiB. */
  apply(usageTotal) {
    const bandwidth = Math.floor(usageTotal / 1024);
    for (const cooldown of this.cooldowns) {
      if (cooldown.bandwidth <= bandwidth) {
        return cooldown.duration;
      }
    }
    return 0;
  }
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Returns the cooldown for the given bandwidth usage.
 *
 * @param {CooldownPolicy} policy Parsed cooldown policy.
 * @param {number|null} usageTotal Total bandwidth usage in MiB, or null when
 *        unknown (the usual case on Cloudflare, treated as zero).
 */
export function getCooldown(policy, usageTotal = null) {
  return policy.apply(usageTotal ?? 0);
}
