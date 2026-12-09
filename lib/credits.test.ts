import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();

function incrbySync(key: string, n: number) {
  const next = Number(store.get(key) || 0) + Number(n);
  store.set(key, next);
  return next;
}

vi.mock("@upstash/redis", () => ({
  Redis: {
    fromEnv: () => ({
      async get(key: string) {
        return store.has(key) ? store.get(key) : null;
      },
      async decrby(key: string, amount: number) {
        return incrbySync(key, -Number(amount));
      },
      async incrby(key: string, amount: number) {
        return incrbySync(key, Number(amount));
      },
      async eval(_script: string, keys: string[], args: string[]) {
        const monthlyGrant = args.length === 2;
        const markers = monthlyGrant ? keys.slice(0, -1) : [keys[0]];
        const target = monthlyGrant ? keys[keys.length - 1] : keys[1];
        const mode = monthlyGrant ? args[1] : "add";
        if (markers.some((marker) => store.has(marker))) return 0;
        if (mode === "set") store.set(target, Number(args[0]));
        else incrbySync(target, Number(args[0]));
        for (const marker of markers) store.set(marker, "1");
        return 1;
      },
      async lpush(key: string, value: unknown) {
        const list = Array.isArray(store.get(key))
          ? (store.get(key) as unknown[])
          : [];
        list.unshift(value);
        store.set(key, list);
        return list.length;
      },
      async ltrim(key: string, start: number, stop: number) {
        const list = Array.isArray(store.get(key))
          ? (store.get(key) as unknown[])
          : [];
        store.set(key, list.slice(start, stop + 1));
        return "OK";
      },
    }),
  },
}));

import {
  FREE_MONTHLY,
  PRO_MONTHLY,
  PRO_PLUS_MONTHLY,
  addPurchasedCredits,
  consumeCredits,
  getCreditBalances,
  getCredits,
  grantMonthlyCreditsOnce,
  grantPurchasedCreditsOnce,
  isPaidPlan,
  monthlyAllowanceForPlan,
  parsePlan,
  planLabel,
  refundCredits,
} from "./credits";

describe("parsePlan", () => {
  it("accepts paid plan values and defaults everything else to free", () => {
    expect(parsePlan("pro")).toBe("pro");
    expect(parsePlan("pro_plus")).toBe("pro_plus");
    expect(parsePlan("free")).toBe("free");
    expect(parsePlan("unknown")).toBe("free");
    expect(parsePlan(null)).toBe("free");
    expect(parsePlan(undefined)).toBe("free");
  });
});

describe("monthlyAllowanceForPlan", () => {
  it("returns the allowance for each plan", () => {
    expect(monthlyAllowanceForPlan("free")).toBe(FREE_MONTHLY);
    expect(monthlyAllowanceForPlan("pro")).toBe(PRO_MONTHLY);
    expect(monthlyAllowanceForPlan("pro_plus")).toBe(PRO_PLUS_MONTHLY);
  });
});

describe("planLabel", () => {
  it("returns the display label for each plan", () => {
    expect(planLabel("free")).toBe("Free");
    expect(planLabel("pro")).toBe("Pro");
    expect(planLabel("pro_plus")).toBe("Pro Plus");
  });
});

describe("isPaidPlan", () => {
  it("identifies paid and free plans correctly", () => {
    expect(isPaidPlan("free")).toBe(false);
    expect(isPaidPlan("pro")).toBe(true);
    expect(isPaidPlan("pro_plus")).toBe(true);
  });
});

describe("getCreditBalances and getCredits", () => {
  const userId = "user_mock_credits";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns monthly and purchased balances", async () => {
    store.set(`credits:${userId}:monthly`, 40);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 40,
      purchased: 10,
    });
  });

  it("sums monthly and purchased balances", async () => {
    store.set(`credits:${userId}:monthly`, 40);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(getCredits(userId)).resolves.toBe(50);
  });

  it("treats missing balances as zero", async () => {
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 0,
      purchased: 0,
    });
    await expect(getCredits(userId)).resolves.toBe(0);
  });

  it("normalizes numeric strings", async () => {
    store.set(`credits:${userId}:monthly`, "40");
    store.set(`credits:${userId}:purchased`, "10");

    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 40,
      purchased: 10,
    });
    await expect(getCredits(userId)).resolves.toBe(50);
  });
});

describe("consumeCredits", () => {
  const userId = "user_mock_consume";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("consumes monthly credits first", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(consumeCredits(userId, 1)).resolves.toEqual({
      source: "monthly",
    });
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 4,
      purchased: 10,
    });
  });

  it("falls back to purchased credits when monthly is insufficient", async () => {
    store.set(`credits:${userId}:monthly`, 0);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(consumeCredits(userId, 1)).resolves.toEqual({
      source: "purchased",
    });
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 0,
      purchased: 9,
    });
  });

  it("returns false and leaves balances unchanged when neither bucket is enough", async () => {
    store.set(`credits:${userId}:monthly`, 2);
    store.set(`credits:${userId}:purchased`, 2);

    await expect(consumeCredits(userId, 5)).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 2,
      purchased: 2,
    });
  });
});

describe("refundCredits", () => {
  const userId = "user_mock_refund";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("restores the monthly bucket after a successful monthly consume", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    const spent = await consumeCredits(userId, 1);
    expect(spent).toEqual({ source: "monthly" });
    if (!spent) throw new Error("expected monthly consume");

    await refundCredits(userId, spent.source);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 10,
    });
  });
});

describe("addPurchasedCredits", () => {
  const userId = "user_mock_add_purchased";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adds purchased credits without changing monthly", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(addPurchasedCredits(userId, 3)).resolves.toBe(18);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 13,
    });
  });

  it("treats a zero amount as a no-op", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(addPurchasedCredits(userId, 0)).resolves.toBe(15);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 10,
    });
  });
});

describe("grantPurchasedCreditsOnce", () => {
  const userId = "user_mock_grant_purchased";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("grants purchased credits on the first call", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantPurchasedCreditsOnce(userId, "cs_test_123", 1000)
    ).resolves.toBe(true);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 1010,
    });
  });

  it("does not grant again for the same grant ID", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantPurchasedCreditsOnce(userId, "cs_test_123", 1000)
    ).resolves.toBe(true);
    await expect(
      grantPurchasedCreditsOnce(userId, "cs_test_123", 1000)
    ).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 1010,
    });
  });

  it("rejects an empty grant ID and ignores a zero amount", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(grantPurchasedCreditsOnce(userId, "", 1000)).rejects.toThrow(
      "grantId is required"
    );
    await expect(
      grantPurchasedCreditsOnce(userId, "cs_test_zero", 0)
    ).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 10,
    });
  });
});

describe("grantMonthlyCreditsOnce", () => {
  const userId = "user_mock_grant_monthly";

  beforeEach(() => {
    store.clear();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://redis.mock.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "mock-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sets the monthly allowance on an initial subscription grant", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantMonthlyCreditsOnce(userId, ["in_test_1"], 1000, "set")
    ).resolves.toBe(true);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 1000,
      purchased: 10,
    });
  });

  it("does not apply the same subscription grant twice", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantMonthlyCreditsOnce(userId, ["in_test_1"], 1000, "set")
    ).resolves.toBe(true);
    await expect(
      grantMonthlyCreditsOnce(userId, ["in_test_1"], 1000, "set")
    ).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 1000,
      purchased: 10,
    });
  });

  it("adds an upgrade difference to the monthly bucket", async () => {
    store.set(`credits:${userId}:monthly`, 400);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantMonthlyCreditsOnce(
        userId,
        ["in_upgrade_1", "upgrade:sub_1:period_1"],
        1500,
        "add"
      )
    ).resolves.toBe(true);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 1900,
      purchased: 10,
    });
  });

  it("blocks a second upgrade grant that reuses an overlapping marker", async () => {
    store.set(`credits:${userId}:monthly`, 400);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(
      grantMonthlyCreditsOnce(
        userId,
        ["in_upgrade_1", "upgrade:sub_1:period_1"],
        1500,
        "add"
      )
    ).resolves.toBe(true);
    await expect(
      grantMonthlyCreditsOnce(
        userId,
        ["in_upgrade_2", "upgrade:sub_1:period_1"],
        1500,
        "add"
      )
    ).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 1900,
      purchased: 10,
    });
  });

  it("rejects invalid grant IDs and ignores a zero add amount", async () => {
    store.set(`credits:${userId}:monthly`, 5);
    store.set(`credits:${userId}:purchased`, 10);

    await expect(grantMonthlyCreditsOnce(userId, [], 1000, "set")).rejects.toThrow(
      "grantIds are required"
    );
    await expect(
      grantMonthlyCreditsOnce(userId, [""], 1000, "set")
    ).rejects.toThrow("grantIds are required");
    await expect(
      grantMonthlyCreditsOnce(userId, ["in_zero_add"], 0, "add")
    ).resolves.toBe(false);
    await expect(getCreditBalances(userId)).resolves.toEqual({
      monthly: 5,
      purchased: 10,
    });
  });
});
