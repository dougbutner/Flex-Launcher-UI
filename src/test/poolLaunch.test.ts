import { describe, expect, it } from "vitest";
import { QUOTE_PRESETS } from "@/config/launch";
import { balanceKey, buildPoolJobs, offerFromSqrt, poolCatalog, resolveOffer, withNewPoolId, type PoolOffer, type RangeChoice } from "@/services/poolLaunch";
import { getTickAtSqrtRatio } from "@/services/tickMath";

const token = { symbol: "HOLOBTC", contract: "for3x", precision: 6 };
const xpr = { symbol: "XPR", contract: "eosio.token", precision: 4 };
const SQRT = "8738820592862829346";
const shared: RangeChoice = { kind: "percent", percent: 10, place: "under", size: 100 };

function xprOffer(poolId: number): PoolOffer {
  return offerFromSqrt(token, { id: "eosio.token:XPR:10000", quote: xpr, fee: 10000, feeLabel: "1.00%" }, poolId, SQRT);
}

describe("pool launcher", () => {
  it("reads the example pool price", () => {
    expect(getTickAtSqrtRatio(BigInt(SQRT))).toBe(-14943);
    const offer = xprOffer(11852);
    expect(offer.quotePerToken).toBeGreaterThan(400);
    expect(offer.quotePerToken).toBeLessThan(500);
  });

  it("lists every quote and fee tier except the token itself", () => {
    const rows = poolCatalog(token);
    expect(rows).toHaveLength(QUOTE_PRESETS.length * 3);
    expect(rows.some((row) => row.quote.symbol === "XPR" && row.fee === 10000)).toBe(true);
    expect(poolCatalog({ symbol: "XPR", contract: "eosio.token", precision: 4 }).some((row) => row.quote.symbol === "XPR")).toBe(false);
  });

  it("matches an open market and prices a missing fee from it", () => {
    const listed = [{ id: 11852, fee: 10000, sqrtPriceX64: SQRT, tokenA: { symbol: "XPR", contract: "eosio.token" }, tokenB: { symbol: "HOLOBTC", contract: "for3x" } }];
    const open = resolveOffer(token, { id: "eosio.token:XPR:10000", quote: xpr, fee: 10000, feeLabel: "1.00%" }, listed, 0, 0);
    const other = resolveOffer(token, { id: "eosio.token:XPR:3000", quote: xpr, fee: 3000, feeLabel: "0.30%" }, listed, 0, 0);
    expect(open.poolId).toBe(11852);
    expect(open.sqrtPriceX64).toBe(SQRT);
    expect(other.poolId).toBe(0);
    expect(other.sqrtPriceX64).toBe(SQRT);
    expect(resolveOffer(token, { id: "mon3y:EASY:500", quote: { symbol: "EASY", contract: "mon3y", precision: 6 }, fee: 500, feeLabel: "0.05%" }, listed, 0, 0).sqrtPriceX64).toBe("");
  });

  it("adds the example one-sided band under the price", () => {
    const jobs = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers: [xprOffer(11852)],
      selected: ["eosio.token:XPR:10000"],
      balances: { [balanceKey("eosio.token", "XPR")]: 8422406n, [balanceKey("for3x", "HOLOBTC")]: 0n },
      same: true,
      shared,
      ranges: {},
      onlyOpen: false,
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe("ready");
    expect(jobs[0].creates).toBe(false);
    expect(jobs[0].tickLower).toBe(-14800);
    expect(jobs[0].tickUpper).toBeGreaterThan(-14800);
    expect(jobs[0].amountText).toContain("XPR");
    expect(jobs[0].amountText).toContain("under the price");
    expect(jobs[0].actions.map((action) => action.name)).toEqual(["transfer", "addliquid"]);
    expect(jobs[0].actions[1].data).toMatchObject({
      poolId: 11852,
      owner: "holo.fl3x",
      tokenADesired: "842.2406 XPR",
      tokenBDesired: "0.000000 HOLOBTC",
      tickLower: -14800,
      tokenAMin: "800.1285 XPR",
      tokenBMin: "0.000000 HOLOBTC",
      deadline: 0,
    });
  });

  it("splits one balance across the markets that use it", () => {
    const other = offerFromSqrt(token, { id: "eosio.token:XPR:3000", quote: xpr, fee: 3000, feeLabel: "0.30%" }, 0, SQRT);
    const jobs = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers: [xprOffer(11852), other],
      selected: [xprOffer(11852).id, other.id],
      balances: { [balanceKey("eosio.token", "XPR")]: 8422406n },
      same: true,
      shared,
      ranges: {},
      onlyOpen: false,
    });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.status === "ready")).toBe(true);
    expect(jobs[0].actions[1].data.tokenADesired).toBe("421.1203 XPR");
    expect(jobs[1].actions[2].data.tokenADesired).toBe("421.1203 XPR");
  });

  it("puts the launched token over the price and both tokens on a full range", () => {
    const over = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers: [xprOffer(11852)],
      selected: ["eosio.token:XPR:10000"],
      balances: { [balanceKey("for3x", "HOLOBTC")]: 5_000_000n },
      same: true,
      shared: { kind: "percent", percent: 25, place: "over", size: 50 },
      ranges: {},
      onlyOpen: false,
    });
    expect(over[0].status).toBe("ready");
    expect(over[0].tickUpper).toBeLessThan(-14943);
    expect(over[0].actions[1].data).toMatchObject({
      tokenADesired: "0.0000 XPR",
      tokenBDesired: "2.500000 HOLOBTC",
    });

    const full = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers: [xprOffer(11852)],
      selected: ["eosio.token:XPR:10000"],
      balances: { [balanceKey("eosio.token", "XPR")]: 10_000n, [balanceKey("for3x", "HOLOBTC")]: 5_000_000n },
      same: true,
      shared: { kind: "full", percent: 0, place: "across", size: 100 },
      ranges: {},
      onlyOpen: false,
    });
    expect(full[0].status).toBe("ready");
    expect(full[0].tickLower).toBe(-443600);
    expect(full[0].tickUpper).toBe(443600);
    expect(full[0].amountText).toContain("and");
    expect(full[0].actions[0].name).toBe("transfer");
    expect(full[0].actions[1].name).toBe("transfer");
  });

  it("uses one shared band or a different band on each market", () => {
    const easy = offerFromSqrt(
      token,
      { id: "mon3y:EASY:3000", quote: { symbol: "EASY", contract: "mon3y", precision: 6 }, fee: 3000, feeLabel: "0.30%" },
      9,
      SQRT
    );
    const offers = [xprOffer(11852), easy];
    const balances = {
      [balanceKey("eosio.token", "XPR")]: 8422406n,
      [balanceKey("for3x", "HOLOBTC")]: 5_000_000n,
      [balanceKey("mon3y", "EASY")]: 5_000_000n,
    };
    const one = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers,
      selected: ["eosio.token:XPR:10000"],
      balances,
      same: true,
      shared,
      ranges: { "eosio.token:XPR:10000": { kind: "full", percent: 0, place: "across", size: 100 } },
      onlyOpen: false,
    });
    expect(one).toHaveLength(1);
    expect(one[0].tickLower).toBe(-14800);

    const each = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers,
      selected: offers.map((offer) => offer.id),
      balances,
      same: false,
      shared,
      ranges: { "mon3y:EASY:3000": { kind: "full", percent: 0, place: "across", size: 100 } },
      onlyOpen: false,
    });
    expect(each.map((job) => job.id)).toEqual(["eosio.token:XPR:10000", "mon3y:EASY:3000"]);
    expect(each[0].tickLower).toBe(-14800);
    expect(each[1].tickLower).toBe(-443580);
    expect(each[1].tickUpper).toBe(443580);
  });

  it("opens a missing market and skips one that is already open or unpriced", () => {
    const closed = offerFromSqrt(token, { id: "eosio.token:XPR:500", quote: xpr, fee: 500, feeLabel: "0.05%" }, 0, SQRT);
    const blank: PoolOffer = { ...closed, id: "mon3y:EASY:500", fee: 500, feeLabel: "0.05%", quote: { symbol: "EASY", contract: "mon3y", precision: 6 }, sqrtPriceX64: "", quotePerToken: 0 };
    const jobs = buildPoolJobs({
      token,
      owner: "holo.fl3x",
      offers: [xprOffer(11852), closed, blank],
      selected: [xprOffer(11852).id, closed.id, blank.id],
      balances: {},
      same: true,
      shared,
      ranges: {},
      onlyOpen: true,
    });
    expect(jobs.map((job) => job.status)).toEqual(["skip", "ready", "skip"]);
    expect(jobs[0].reason).toBe("Already open.");
    expect(jobs[1].actions).toHaveLength(1);
    expect(jobs[1].actions[0]).toMatchObject({
      account: "swap.alcor",
      name: "createpool",
      data: {
        account: "holo.fl3x",
        tokenA: { quantity: "0.0000 XPR", contract: "eosio.token" },
        tokenB: { quantity: "0.000000 HOLOBTC", contract: "for3x" },
        sqrtPriceX64: SQRT,
        fee: 500,
      },
    });
    expect(jobs[2].reason).toContain("No price");
    expect(withNewPoolId(jobs[1].actions, 11853)).toEqual(jobs[1].actions);
    const stamped = withNewPoolId(
      [{ account: "swap.alcor", name: "addliquid", data: { poolId: 0, owner: "holo.fl3x" } }],
      11853
    );
    expect(stamped[0].data.poolId).toBe(11853);
  });
});
