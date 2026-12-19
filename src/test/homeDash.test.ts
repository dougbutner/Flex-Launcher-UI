import { describe, expect, it } from "vitest";
import { flexTaxTransfer, volumeRead } from "@/services/homeDash";

const codes = new Set(["3asy", "fl3x", "for3x"]);

describe("home volume", () => {
  it("keeps a partial sum when another token is still missing", () => {
    expect(volumeRead(120, 1, 0, true)).toEqual({ usd: 120, partial: true });
    expect(volumeRead(40, 0, 1, true)).toEqual({ usd: 40, partial: true });
  });

  it("does not show zero while the rest is still loading", () => {
    expect(volumeRead(0, 3, 0, true)).toEqual({ usd: null, partial: false });
    expect(volumeRead(0, 2, 0, false)).toEqual({ usd: null, partial: false });
  });

  it("shows a finished total, including a real zero", () => {
    expect(volumeRead(14, 0, 0, true)).toEqual({ usd: 14, partial: false });
    expect(volumeRead(0, 0, 0, true)).toEqual({ usd: 0, partial: false });
  });

  it("stays empty when every read failed", () => {
    expect(volumeRead(0, 0, 4, false)).toEqual({ usd: null, partial: false });
  });
});

describe("flex tax transfers", () => {
  it("counts a wallet send and an Alcor swap out", () => {
    expect(flexTaxTransfer("alice", "deposit", codes)).toBe(true);
    expect(flexTaxTransfer("swap.alcor", "Swap tokenOut - Pool ID 1", codes)).toBe(true);
  });

  it("skips payouts, liquidity removes, fee collects, and order cancels", () => {
    expect(flexTaxTransfer("fl3x", "swapexactin#1", codes)).toBe(false);
    expect(flexTaxTransfer("swap.alcor", "Decrease liquidity", codes)).toBe(false);
    expect(flexTaxTransfer("swap.alcor", "Collected Fee for TokenA", codes)).toBe(false);
    expect(flexTaxTransfer("alcor", "order c 12", codes)).toBe(false);
  });
});
