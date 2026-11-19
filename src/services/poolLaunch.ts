import { ALCOR_MAX_TICK, ALCOR_MIN_TICK, FEE_TIERS, QUOTE_PRESETS, SWAP_ALCOR, tickSpacing, type FeeTier } from "@/config/launch";
import { extendedAsset, zeroAsset } from "@/services/assets";
import { formatRaw, formatRawFace } from "@/services/airdrop";
import { sortPair, type ExtToken } from "@/services/eosioName";
import { depositAction, type ChainAction } from "@/services/launchActions";
import { depositForRange } from "@/services/launchMath";
import { getSqrtPriceX64AtTick, getTickAtSqrtRatio, nearestUsableTick, rawPriceFromTick, tickFromRawPrice } from "@/services/tickMath";

export type RangePlace = "under" | "across" | "over";

export type RangeChoice = {
  kind: "full" | "percent";
  /** Width of the band. Ignored for a full range. */
  percent: number;
  place: RangePlace;
  /** Share of this account's balance, 0-100. */
  size: number;
};

export type CatalogRow = {
  id: string;
  quote: ExtToken;
  fee: FeeTier;
  feeLabel: string;
};

export type ListedPool = {
  id?: number;
  fee?: number;
  sqrtPriceX64?: string | number;
  tokenA?: { symbol?: string; contract?: string };
  tokenB?: { symbol?: string; contract?: string };
};

export type PoolOffer = {
  id: string;
  quote: ExtToken;
  fee: FeeTier;
  feeLabel: string;
  /** 0 when Alcor does not have this fee tier yet. */
  poolId: number;
  sqrtPriceX64: string;
  /** Quote tokens per 1 of the launched token. 0 when unknown. */
  quotePerToken: number;
};

export type PoolJob = {
  id: string;
  title: string;
  status: "ready" | "skip";
  reason: string;
  creates: boolean;
  actions: ChainAction[];
  tickLower: number;
  tickUpper: number;
  amountText: string;
};

export function balanceKey(contract: string, symbol: string): string {
  return `${contract.toLowerCase()}:${symbol.toUpperCase()}`;
}

/** Quote presets times the three fee tiers, skipping a pair of the token with itself. */
export function poolCatalog(token: ExtToken): CatalogRow[] {
  const rows: CatalogRow[] = [];
  for (const quote of QUOTE_PRESETS) {
    if (quote.symbol.toUpperCase() === token.symbol.toUpperCase() && quote.contract.toLowerCase() === token.contract.toLowerCase()) continue;
    for (const tier of FEE_TIERS) {
      rows.push({
        id: `${quote.contract}:${quote.symbol}:${tier.fee}`,
        quote: { symbol: quote.symbol, contract: quote.contract, precision: quote.precision },
        fee: tier.fee,
        feeLabel: tier.label,
      });
    }
  }
  return rows;
}

function sameToken(side: { symbol?: string; contract?: string } | undefined, token: { symbol: string; contract: string }): boolean {
  return Boolean(
    side?.symbol &&
      side.contract &&
      side.symbol.toUpperCase() === token.symbol.toUpperCase() &&
      side.contract.toLowerCase() === token.contract.toLowerCase()
  );
}

function pairOf(pool: ListedPool, token: ExtToken, quote: ExtToken): boolean {
  return (
    (sameToken(pool.tokenA, token) && sameToken(pool.tokenB, quote)) ||
    (sameToken(pool.tokenA, quote) && sameToken(pool.tokenB, token))
  );
}

function sides(token: ExtToken, quote: ExtToken): { tokenA: ExtToken; tokenB: ExtToken; launchedIsA: boolean } {
  const [tokenA, tokenB] = sortPair(token, quote);
  return {
    tokenA,
    tokenB,
    launchedIsA: tokenA.contract === token.contract && tokenA.symbol === token.symbol,
  };
}

function rawAB(quotePerToken: number, launchedIsA: boolean, decA: number, decB: number): number {
  if (!(quotePerToken > 0)) return 0;
  const scale = 10 ** (decB - decA);
  return launchedIsA ? quotePerToken * scale : (1 / quotePerToken) * scale;
}

export function quotePerTokenAtTick(tick: number, launchedIsA: boolean, decA: number, decB: number): number {
  const humanAB = rawPriceFromTick(tick) * 10 ** (decA - decB);
  if (launchedIsA) return humanAB;
  return humanAB > 0 ? 1 / humanAB : 0;
}

function emptyOffer(row: CatalogRow): PoolOffer {
  return { id: row.id, quote: row.quote, fee: row.fee, feeLabel: row.feeLabel, poolId: 0, sqrtPriceX64: "", quotePerToken: 0 };
}

export function offerFromSqrt(token: ExtToken, row: CatalogRow, poolId: number, sqrtPriceX64: string): PoolOffer {
  const sqrt = /^\d+$/.test(sqrtPriceX64) ? sqrtPriceX64 : "";
  const { tokenA, tokenB, launchedIsA } = sides(token, row.quote);
  const tick = sqrt ? getTickAtSqrtRatio(BigInt(sqrt)) : 0;
  return {
    id: row.id,
    quote: row.quote,
    fee: row.fee,
    feeLabel: row.feeLabel,
    poolId: poolId > 0 ? poolId : 0,
    sqrtPriceX64: sqrt,
    quotePerToken: sqrt ? quotePerTokenAtTick(tick, launchedIsA, tokenA.precision, tokenB.precision) : 0,
  };
}

/** Closed markets can take a typed quote-per-token. Open markets keep the chain price. */
export function offerAtPrice(token: ExtToken, offer: PoolOffer, quotePerToken: number): PoolOffer {
  if (offer.poolId > 0) return offer;
  if (!(quotePerToken > 0) || !Number.isFinite(quotePerToken)) return { ...offer, sqrtPriceX64: "", quotePerToken: 0 };
  const { tokenA, tokenB, launchedIsA } = sides(token, offer.quote);
  const tick = nearestUsableTick(
    tickFromRawPrice(rawAB(quotePerToken, launchedIsA, tokenA.precision, tokenB.precision)),
    tickSpacing(offer.fee)
  );
  return offerFromSqrt(token, offer, 0, getSqrtPriceX64AtTick(tick).toString());
}

export function resolveOffer(token: ExtToken, row: CatalogRow, listed: ListedPool[], tokenUsd: number, quoteUsd: number): PoolOffer {
  const exact = listed.find(
    (pool) => pairOf(pool, token, row.quote) && Number(pool.fee) === row.fee && Number(pool.id) > 0 && /^\d+$/.test(String(pool.sqrtPriceX64 ?? ""))
  );
  if (exact) return offerFromSqrt(token, row, Number(exact.id), String(exact.sqrtPriceX64));
  const sibling = listed.find((pool) => pairOf(pool, token, row.quote) && Number(pool.id) > 0 && /^\d+$/.test(String(pool.sqrtPriceX64 ?? "")));
  if (sibling) return offerFromSqrt(token, row, 0, String(sibling.sqrtPriceX64));
  if (tokenUsd > 0 && quoteUsd > 0) return offerAtPrice(token, emptyOffer(row), tokenUsd / quoteUsd);
  return emptyOffer(row);
}

function bounds(spacing: number): { min: number; max: number } {
  return { min: nearestUsableTick(ALCOR_MIN_TICK, spacing), max: nearestUsableTick(ALCOR_MAX_TICK, spacing) };
}

function stepTick(tick: number, dir: 1 | -1, spacing: number): number {
  const { min, max } = bounds(spacing);
  const stepped = dir > 0 ? Math.floor(tick / spacing) * spacing + spacing : Math.ceil(tick / spacing) * spacing - spacing;
  if (stepped < min) return min;
  if (stepped > max) return max;
  return stepped;
}

function tickAt(quotePerToken: number, launchedIsA: boolean, decA: number, decB: number, spacing: number): number {
  return nearestUsableTick(tickFromRawPrice(rawAB(quotePerToken, launchedIsA, decA, decB)), spacing);
}

/** Full range, or a percent band under, across, or over the current price. */
export function ticksForChoice(args: {
  choice: RangeChoice;
  tick: number;
  quotePerToken: number;
  launchedIsA: boolean;
  spacing: number;
  decA: number;
  decB: number;
}): { tickLower: number; tickUpper: number } | null {
  const { min, max } = bounds(args.spacing);
  if (args.choice.kind === "full") return min < max ? { tickLower: min, tickUpper: max } : null;
  if (!(args.choice.percent > 0) || !(args.quotePerToken > 0)) return null;
  const cheapDir: 1 | -1 = args.launchedIsA ? -1 : 1;
  const factor = 1 + args.choice.percent / 100;
  if (args.choice.place === "across") {
    let lo = tickAt(args.quotePerToken / factor, args.launchedIsA, args.decA, args.decB, args.spacing);
    let hi = tickAt(args.quotePerToken * factor, args.launchedIsA, args.decA, args.decB, args.spacing);
    if (lo > hi) {
      const swap = lo;
      lo = hi;
      hi = swap;
    }
    let guard = 0;
    while (lo >= args.tick && lo > min && guard < 24) {
      const next = stepTick(lo, -1, args.spacing);
      if (next === lo) break;
      lo = next;
      guard += 1;
    }
    guard = 0;
    while (hi <= args.tick && hi < max && guard < 24) {
      const next = stepTick(hi, 1, args.spacing);
      if (next === hi) break;
      hi = next;
      guard += 1;
    }
    if (lo >= args.tick || hi <= args.tick || lo >= hi) return null;
    return { tickLower: lo, tickUpper: hi };
  }
  const dir: 1 | -1 = args.choice.place === "under" ? cheapDir : cheapDir === 1 ? -1 : 1;
  const near = stepTick(args.tick, dir, args.spacing);
  if ((dir > 0 && near <= args.tick) || (dir < 0 && near >= args.tick)) return null;
  const farQuote = args.choice.place === "under" ? args.quotePerToken / factor : args.quotePerToken * factor;
  let far = tickAt(farQuote, args.launchedIsA, args.decA, args.decB, args.spacing);
  const further = (candidate: number) => (dir > 0 ? candidate > near : candidate < near);
  if (!further(far)) far = stepTick(near, dir, args.spacing);
  if (!further(far)) return null;
  const lo = Math.min(near, far);
  const hi = Math.max(near, far);
  if (lo >= hi || (args.tick >= lo && args.tick <= hi)) return null;
  return { tickLower: lo, tickUpper: hi };
}

function portion(raw: bigint, percent: number): bigint {
  const milli = Math.round(percent * 1000);
  if (milli <= 0 || raw <= 0n) return 0n;
  return (raw * BigInt(Math.min(100000, milli))) / 100000n;
}

function slip(raw: bigint): bigint {
  return raw > 0n ? (raw * 95n) / 100n : 0n;
}

function titleOf(offer: PoolOffer): string {
  return `${offer.quote.symbol} · ${offer.feeLabel}`;
}

function skipped(offer: PoolOffer, reason: string): PoolJob {
  return { id: offer.id, title: titleOf(offer), status: "skip", reason, creates: false, actions: [], tickLower: 0, tickUpper: 0, amountText: "" };
}

function placeWord(choice: RangeChoice): string {
  if (choice.kind === "full") return "full range";
  if (choice.place === "under") return "under the price";
  if (choice.place === "over") return "over the price";
  return "across the price";
}

/**
 * createpool assigns the current `poolIdCounter`, then increments it.
 * addliquid in that same transaction uses the counter read just before signing.
 */
export function withNewPoolId(actions: ChainAction[], poolId: number): ChainAction[] {
  return actions.map((action) => (action.name === "addliquid" ? { ...action, data: { ...action.data, poolId } } : action));
}

export function buildPoolJobs(args: {
  token: ExtToken;
  owner: string;
  offers: PoolOffer[];
  selected: string[];
  balances: Record<string, bigint>;
  same: boolean;
  shared: RangeChoice;
  ranges: Record<string, RangeChoice>;
  onlyOpen: boolean;
}): PoolJob[] {
  const picked = new Set(args.selected);
  const share = new Map<string, number>();
  for (const offer of args.offers) {
    if (!picked.has(offer.id) || args.onlyOpen || !/^\d+$/.test(offer.sqrtPriceX64)) continue;
    const choice = args.same ? args.shared : args.ranges[offer.id] ?? args.shared;
    if (!(choice.size > 0) || choice.size > 100 || (choice.kind === "percent" && !(choice.percent > 0))) continue;
    const sqrt = BigInt(offer.sqrtPriceX64);
    const { tokenA, tokenB, launchedIsA } = sides(args.token, offer.quote);
    const tick = getTickAtSqrtRatio(sqrt);
    const ticks = ticksForChoice({
      choice,
      tick,
      quotePerToken: quotePerTokenAtTick(tick, launchedIsA, tokenA.precision, tokenB.precision),
      launchedIsA,
      spacing: tickSpacing(offer.fee),
      decA: tokenA.precision,
      decB: tokenB.precision,
    });
    if (!ticks) continue;
    const lo = getSqrtPriceX64AtTick(ticks.tickLower);
    const hi = getSqrtPriceX64AtTick(ticks.tickUpper);
    const capA = portion(args.balances[balanceKey(tokenA.contract, tokenA.symbol)] ?? 0n, choice.size);
    const capB = portion(args.balances[balanceKey(tokenB.contract, tokenB.symbol)] ?? 0n, choice.size);
    const bump = (token: ExtToken) => {
      const key = balanceKey(token.contract, token.symbol);
      share.set(key, (share.get(key) ?? 0) + 1);
    };
    if (sqrt <= lo && capA > 0n) bump(tokenA);
    else if (sqrt >= hi && capB > 0n) bump(tokenB);
    else if (sqrt > lo && sqrt < hi && capA > 0n && capB > 0n) {
      bump(tokenA);
      bump(tokenB);
    }
  }
  const jobs: PoolJob[] = [];
  for (const offer of args.offers) {
    if (!picked.has(offer.id)) continue;
    const title = titleOf(offer);
    if (args.onlyOpen) {
      if (offer.poolId > 0) {
        jobs.push(skipped(offer, "Already open."));
        continue;
      }
      if (!/^\d+$/.test(offer.sqrtPriceX64)) {
        jobs.push(skipped(offer, "No price yet. Enter a price to open it."));
        continue;
      }
      const { tokenA, tokenB } = sides(args.token, offer.quote);
      jobs.push({
        id: offer.id,
        title,
        status: "ready",
        reason: "",
        creates: true,
        tickLower: 0,
        tickUpper: 0,
        amountText: "Opens this market.",
        actions: [
          {
            account: SWAP_ALCOR,
            name: "createpool",
            data: {
              account: args.owner,
              tokenA: extendedAsset(zeroAsset(tokenA.precision, tokenA.symbol), tokenA.contract),
              tokenB: extendedAsset(zeroAsset(tokenB.precision, tokenB.symbol), tokenB.contract),
              sqrtPriceX64: offer.sqrtPriceX64,
              fee: offer.fee,
            },
          },
        ],
      });
      continue;
    }
    const choice = args.same ? args.shared : args.ranges[offer.id] ?? args.shared;
    if (!(choice.size > 0) || choice.size > 100) {
      jobs.push(skipped(offer, "Set a share of the balance from 1 to 100%."));
      continue;
    }
    if (choice.kind === "percent" && !(choice.percent > 0)) {
      jobs.push(skipped(offer, "Set a band above 0%."));
      continue;
    }
    if (!/^\d+$/.test(offer.sqrtPriceX64)) {
      jobs.push(skipped(offer, "No price yet. Enter a price to add liquidity."));
      continue;
    }
    const sqrt = BigInt(offer.sqrtPriceX64);
    const { tokenA, tokenB, launchedIsA } = sides(args.token, offer.quote);
    const tick = getTickAtSqrtRatio(sqrt);
    const quotePerToken = quotePerTokenAtTick(tick, launchedIsA, tokenA.precision, tokenB.precision);
    const ticks = ticksForChoice({
      choice,
      tick,
      quotePerToken,
      launchedIsA,
      spacing: tickSpacing(offer.fee),
      decA: tokenA.precision,
      decB: tokenB.precision,
    });
    if (!ticks) {
      jobs.push(skipped(offer, "That band does not fit this price."));
      continue;
    }
    const wholeA = portion(args.balances[balanceKey(tokenA.contract, tokenA.symbol)] ?? 0n, choice.size);
    const wholeB = portion(args.balances[balanceKey(tokenB.contract, tokenB.symbol)] ?? 0n, choice.size);
    const capA = wholeA / BigInt(share.get(balanceKey(tokenA.contract, tokenA.symbol)) || 1);
    const capB = wholeB / BigInt(share.get(balanceKey(tokenB.contract, tokenB.symbol)) || 1);
    const lo = getSqrtPriceX64AtTick(ticks.tickLower);
    const hi = getSqrtPriceX64AtTick(ticks.tickUpper);
    if (sqrt > lo && sqrt < hi && (capA <= 0n || capB <= 0n)) {
      jobs.push(skipped(offer, `This account needs both ${tokenA.symbol} and ${tokenB.symbol}.`));
      continue;
    }
    if (sqrt <= lo && capA <= 0n) {
      jobs.push(skipped(offer, `This account has no ${tokenA.symbol}.`));
      continue;
    }
    if (sqrt >= hi && capB <= 0n) {
      jobs.push(skipped(offer, `This account has no ${tokenB.symbol}.`));
      continue;
    }
    const got = depositForRange({ sqrtPrice: sqrt, tickLower: ticks.tickLower, tickUpper: ticks.tickUpper, capA, capB });
    if (got.amountA <= 0n && got.amountB <= 0n) {
      jobs.push(skipped(offer, "That amount is too small for this band."));
      continue;
    }
    const actions: ChainAction[] = [];
    if (!(offer.poolId > 0)) {
      actions.push({
        account: SWAP_ALCOR,
        name: "createpool",
        data: {
          account: args.owner,
          tokenA: extendedAsset(zeroAsset(tokenA.precision, tokenA.symbol), tokenA.contract),
          tokenB: extendedAsset(zeroAsset(tokenB.precision, tokenB.symbol), tokenB.contract),
          sqrtPriceX64: offer.sqrtPriceX64,
          fee: offer.fee,
        },
      });
    }
    if (got.amountA > 0n) actions.push(depositAction(tokenA.contract, args.owner, formatRaw(got.amountA, tokenA.precision, tokenA.symbol)));
    if (got.amountB > 0n) actions.push(depositAction(tokenB.contract, args.owner, formatRaw(got.amountB, tokenB.precision, tokenB.symbol)));
    actions.push({
      account: SWAP_ALCOR,
      name: "addliquid",
      data: {
        poolId: offer.poolId > 0 ? offer.poolId : 0,
        owner: args.owner,
        tokenADesired: formatRaw(got.amountA, tokenA.precision, tokenA.symbol),
        tokenBDesired: formatRaw(got.amountB, tokenB.precision, tokenB.symbol),
        tickLower: ticks.tickLower,
        tickUpper: ticks.tickUpper,
        tokenAMin: formatRaw(slip(got.amountA), tokenA.precision, tokenA.symbol),
        tokenBMin: formatRaw(slip(got.amountB), tokenB.precision, tokenB.symbol),
        deadline: 0,
      },
    });
    const faces = [
      got.amountA > 0n ? formatRawFace(got.amountA, tokenA.precision, tokenA.symbol) : "",
      got.amountB > 0n ? formatRawFace(got.amountB, tokenB.precision, tokenB.symbol) : "",
    ].filter(Boolean);
    jobs.push({
      id: offer.id,
      title,
      status: "ready",
      reason: "",
      creates: !(offer.poolId > 0),
      actions,
      tickLower: ticks.tickLower,
      tickUpper: ticks.tickUpper,
      amountText: `${offer.poolId > 0 ? "" : "Opens the market, then "}${faces.join(" and ")} ${placeWord(choice)}`,
    });
  }
  return jobs;
}
