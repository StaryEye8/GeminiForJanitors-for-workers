/** Ported from tests/test_cooldown.py. */

import { describe, it, expect } from "vitest";

import { Cooldown, CooldownPolicy } from "../src/cooldown.js";

///////////////////////////////////////////////////////////////////////////////

describe("cooldown parse (basic)", () => {
  it("parses plain durations", () => {
    expect(Cooldown.parse("")).toEqual(new Cooldown({ duration: 0 }));
    expect(Cooldown.parse("0")).toEqual(new Cooldown({ duration: 0 }));
    expect(Cooldown.parse("60")).toEqual(new Cooldown({ duration: 60 }));
    expect(Cooldown.parse("120")).toEqual(new Cooldown({ duration: 120 }));
  });
});

describe("cooldown parse (extended)", () => {
  it("parses cooldown:bandwidth pairs", () => {
    expect(Cooldown.parse("0:0")).toEqual(new Cooldown({ duration: 0, bandwidth: 0 }));
    expect(Cooldown.parse("60:0")).toEqual(new Cooldown({ duration: 60, bandwidth: 0 }));
    expect(Cooldown.parse("120:0")).toEqual(new Cooldown({ duration: 120, bandwidth: 0 }));

    expect(Cooldown.parse("0:100")).toEqual(new Cooldown({ duration: 0, bandwidth: 100 }));
    expect(Cooldown.parse("60:100")).toEqual(new Cooldown({ duration: 60, bandwidth: 100 }));
    expect(Cooldown.parse("120:100")).toEqual(new Cooldown({ duration: 120, bandwidth: 100 }));
  });
});

///////////////////////////////////////////////////////////////////////////////

describe("cooldown policy parse", () => {
  it("collapses duplicate bandwidth steps keeping the max duration", () => {
    expect(CooldownPolicy.parse("")).toEqual(new CooldownPolicy([new Cooldown({ duration: 0 })]));
    expect(CooldownPolicy.parse("0")).toEqual(new CooldownPolicy([new Cooldown({ duration: 0 })]));
    expect(CooldownPolicy.parse("0:0")).toEqual(new CooldownPolicy([new Cooldown({ duration: 0 })]));
    expect(CooldownPolicy.parse("0:0, 0:0, 0:0")).toEqual(
      new CooldownPolicy([new Cooldown({ duration: 0 })]),
    );

    expect(CooldownPolicy.parse("0:0, 1:0, 2:0")).toEqual(
      new CooldownPolicy([new Cooldown({ duration: 2 })]),
    );
  });

  it("sorts steps by descending bandwidth", () => {
    expect(CooldownPolicy.parse("0:0, 1:1, 2:2")).toEqual(
      new CooldownPolicy([
        new Cooldown({ duration: 2, bandwidth: 2 }),
        new Cooldown({ duration: 1, bandwidth: 1 }),
        new Cooldown({ duration: 0, bandwidth: 0 }),
      ]),
    );

    expect(CooldownPolicy.parse("0:0, 1:0, 0:1, 1:1, 0:2, 1:2")).toEqual(
      new CooldownPolicy([
        new Cooldown({ duration: 1, bandwidth: 2 }),
        new Cooldown({ duration: 1, bandwidth: 1 }),
        new Cooldown({ duration: 1, bandwidth: 0 }),
      ]),
    );
  });
});

///////////////////////////////////////////////////////////////////////////////

describe("cooldown policy apply", () => {
  it("applies the first matching bandwidth threshold", () => {
    const policy = CooldownPolicy.parse("30, 60:70, 90:80");

    // 0 GiB -> base cooldown
    expect(policy.apply(0)).toBe(30);
    // 69 GiB -> base cooldown
    expect(policy.apply(69 * 1024)).toBe(30);
    // 70 GiB -> 60
    expect(policy.apply(70 * 1024)).toBe(60);
    // 79 GiB -> 60
    expect(policy.apply(79 * 1024)).toBe(60);
    // 80 GiB -> 90
    expect(policy.apply(80 * 1024)).toBe(90);
  });
});
