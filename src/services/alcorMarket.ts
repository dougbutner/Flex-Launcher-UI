import { alcorTokenId } from "@/config/launch";
import { assetAmountNumber, parseAsset } from "@/services/assets";
import { marketCacheKey } from "@/services/cacheKeys";
import { readLaunch, readStat } from "@/services/flexTables";
import { formatNiceNumber } from "@/services/money";
import { liveOr } from "@/services/readThrough";
import { fetchAlcorUsdPrice } from "@/services/xtokenCatalog";
import { loadSiteSandbox, siteSandboxFlag } from "@/services/siteSandbox";

const ALCOR_POOL = "https://proton.alcor.exchange/api/v2/swap/pools";

export type ChartRange = "1d" | "7d" | "all";

export type ChartPoint = { t: number; price: number };

export type MarketTrade = {
  t: number;
  price: number;
  usd: number;
  side: "buy" | "sell";
  sender: string;
};

export type AlcorPoolRow = {
  id?: number;
  fee?: number;
  change24?: number;
  changeWeek?: number;
  priceA?: number;
  priceB?: number;
  sqrtPriceX64?: string | number;
  tick?: number;
  tvlUSD?: number;
  /** Token A amount traded in the window. Alcor prices this by the token's USD price. */
  volumeA24?: number;
  volumeB24?: number;
  volumeUSD24?: number;
  volumeUSDWeek?: number;
  firstSeenAt?: string | number;
  tokenA?: { symbol?: string; contract?: string; quantity?: number; id?: string };
  tokenB?: { symbol?: string; contract?: string; quantity?: number; id?: string };
};

export type AlcorSwapRow = {
  time?: string;
  tokenA?: number;
  tokenB?: number;
  totalUSDVolume?: number;
  sender?: string;
};

export type AlcorMarketView = {
  poolId: number;
  priceQuote: number;
  priceUsd: number;
  change24: number;
  changeWeek: number;
  volumeUsd24: number;
  volumeUsdWeek: number;
  tvlUsd: number;
  mcapUsd: number;
  fee: number;
  tokenQty: number;
  quoteQty: number;
  firstSeenAt: number;
  tokenIsA: boolean;
  points: ChartPoint[];
  trades: MarketTrade[];
};

function sameToken(
  side: { symbol?: string; contract?: string } | undefined,
  symbol: string,
  contract: string
): boolean {
  if (!side?.symbol || !side.contract) return false;
  return side.symbol.toUpperCase() === symbol.toUpperCase() && side.contract.toLowerCase() === contract.toLowerCase();
}

export function poolTokenIsA(pool: AlcorPoolRow, symbol: string, contract: string): boolean {
  return sameToken(pool.tokenA, symbol, contract);
}

/**
 * 24h swap volume the way Alcor's token page does it: this token's side of each
 * pool (`volumeA24` or `volumeB24`) times the token's USD price. `volumeUSD24`
 * is the pool's own mark and is only used when the token has no price.
 */
export function tokenDayVolume(pools: AlcorPoolRow[], symbol: string, contract: string, usd: number): number {
  if (!(usd > 0)) return pools.reduce((sum, row) => sum + (Number(row.volumeUSD24) || 0), 0);
  let usdVol = 0;
  for (const row of pools) {
    const qty = sameToken(row.tokenA, symbol, contract)
      ? Number(row.volumeA24) || 0
      : sameToken(row.tokenB, symbol, contract)
        ? Number(row.volumeB24) || 0
        : 0;
    usdVol += qty * usd;
  }
  return usdVol;
}

/** Quote per 1 token from a pool swap delta. */
export function quotePerToken(swap: AlcorSwapRow, tokenIsA: boolean): number | null {
  const a = Math.abs(Number(swap.tokenA) || 0);
  const b = Math.abs(Number(swap.tokenB) || 0);
  if (!(a > 0 && b > 0)) return null;
  const price = tokenIsA ? b / a : a / b;
  return Number.isFinite(price) && price > 0 ? price : null;
}

/** Pool lost the token (negative delta) means the trader bought it. */
export function tradeSide(tokenDelta: number): "buy" | "sell" {
  return tokenDelta < 0 ? "buy" : "sell";
}

export function swapTimeMs(raw: string | undefined): number {
  if (!raw) return 0;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? 0 : t;
}

export function downsamplePoints(points: ChartPoint[], max = 160): ChartPoint[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out: ChartPoint[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

export function filterPoints(points: ChartPoint[], range: ChartRange, now = Date.now()): ChartPoint[] {
  if (range === "all" || points.length < 2) return points;
  const ms = range === "1d" ? 86_400_000 : 7 * 86_400_000;
  const cut = now - ms;
  const sliced = points.filter((p) => p.t >= cut);
  return sliced.length >= 2 ? sliced : points.slice(-Math.min(points.length, 8));
}

export function fmtQuotePrice(n: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return "-";
  return formatNiceNumber(n);
}

export function fmtPctChange(n: number): string {
  if (!Number.isFinite(n)) return "-";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

export function fmtPoolFee(fee: number): string {
  if (!(fee > 0)) return "-";
  return `${(fee / 10_000).toFixed(2)}%`;
}

export function seenMs(raw: string | number | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw) {
    const t = Date.parse(raw);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

function qtyOf(
  pool: AlcorPoolRow,
  symbol: string,
  contract: string
): number {
  for (const t of [pool.tokenA, pool.tokenB]) {
    if (sameToken(t, symbol, contract)) return Number(t?.quantity) || 0;
  }
  return 0;
}

function buildPoints(swaps: AlcorSwapRow[], tokenIsA: boolean): ChartPoint[] {
  const pts: ChartPoint[] = [];
  for (let i = swaps.length - 1; i >= 0; i--) {
    const s = swaps[i];
    const price = quotePerToken(s, tokenIsA);
    const t = swapTimeMs(s.time);
    if (price && t > 0) pts.push({ t, price });
  }
  return downsamplePoints(pts);
}

function buildTrades(swaps: AlcorSwapRow[], tokenIsA: boolean, limit = 12): MarketTrade[] {
  const out: MarketTrade[] = [];
  for (const s of swaps) {
    const price = quotePerToken(s, tokenIsA);
    const t = swapTimeMs(s.time);
    const tokenDelta = tokenIsA ? Number(s.tokenA) || 0 : Number(s.tokenB) || 0;
    if (!price || !(t > 0)) continue;
    out.push({
      t,
      price,
      usd: Number(s.totalUSDVolume) || 0,
      side: tradeSide(tokenDelta),
      sender: String(s.sender || ""),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export type AlcorLpPosition = {
  id?: number;
  pool?: number;
  closed?: boolean;
  amountA?: string;
  amountB?: string;
};

/** Open AMM positions for an account. Amounts are "1.0000 SYM" strings. */
export async function fetchAccountPositions(account: string): Promise<AlcorLpPosition[]> {
  const name = account.trim().toLowerCase();
  if (!name) return [];
  try {
    const res = await fetch(`https://proton.alcor.exchange/api/v2/account/${encodeURIComponent(name)}/positions`, {
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as AlcorLpPosition[];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function fetchSwapPool(poolId: number): Promise<AlcorPoolRow | null> {
  if (!(poolId > 0)) return null;
  const res = await fetch(`${ALCOR_POOL}/${poolId}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  return (await res.json()) as AlcorPoolRow;
}

/** Every Alcor AMM pool that lists this token on either side. */
export async function fetchSwapPoolsForToken(symbol: string, contract: string): Promise<AlcorPoolRow[]> {
  const id = alcorTokenId(symbol, contract);
  const load = async (side: "tokenA" | "tokenB") => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${ALCOR_POOL}?${side}=${encodeURIComponent(id)}`, {
          signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 429 || res.status === 503) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        if (!res.ok) return [] as AlcorPoolRow[];
        const data = (await res.json()) as AlcorPoolRow[];
        return Array.isArray(data) ? data : [];
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        return [] as AlcorPoolRow[];
      }
    }
    return [] as AlcorPoolRow[];
  };
  const [asA, asB] = await Promise.all([load("tokenA"), load("tokenB")]);
  const byId = new Map<number, AlcorPoolRow>();
  for (const row of [...asA, ...asB]) {
    const poolId = Number(row.id);
    if (poolId > 0) byId.set(poolId, row);
  }
  return [...byId.values()];
}

const VOLUME_BOOK = "https://proton.alcor.exchange/api/v3/analytics/tokens";
const VOLUME_TTL_MS = 30_000;

export type DayVolume = { swap: number; pools: number };

let volumeBook: { at: number; rows: Map<string, DayVolume> } | null = null;
let volumeInflight: Promise<Map<string, DayVolume>> | null = null;

type VolumeItem = { id?: string; volume?: { swap?: number }; pairs?: { pools?: number } };

async function volumePage(page: number): Promise<{ items: VolumeItem[]; total: number }> {
  let last = "volume";
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${VOLUME_BOOK}?window=24h&limit=500&page=${page}&sort=volume`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429 || res.status === 503) {
      last = String(res.status);
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { items?: VolumeItem[]; total?: number };
    if (!Array.isArray(data.items)) throw new Error("volume");
    return { items: data.items, total: Number(data.total) || data.items.length };
  }
  throw new Error(last);
}

function storeVolume(items: VolumeItem[], into: Map<string, DayVolume>) {
  for (const item of items) {
    const id = String(item.id || "").toLowerCase();
    if (!id) continue;
    into.set(id, { swap: Number(item.volume?.swap) || 0, pools: Number(item.pairs?.pools) || 0 });
  }
}

/**
 * Every Alcor token's 24h swap volume, keyed by `symbol-contract`.
 * One paged read, so a token is not dropped when a per-pool query fails.
 * This is the figure on the Alcor token page (`volume.swap`).
 */
export async function loadVolumeBook(): Promise<Map<string, DayVolume>> {
  if (volumeBook && Date.now() - volumeBook.at < VOLUME_TTL_MS) return volumeBook.rows;
  if (volumeInflight) return volumeInflight;
  volumeInflight = (async () => {
    const first = await volumePage(1);
    const rows = new Map<string, DayVolume>();
    if (!(first.total > 0)) throw new Error("volume");
    storeVolume(first.items, rows);
    const pages = Math.ceil(first.total / 500);
    if (pages > 1) {
      const rest = await Promise.all(
        Array.from({ length: pages - 1 }, (_, i) => volumePage(i + 2))
      );
      for (const page of rest) storeVolume(page.items, rows);
    }
    volumeBook = { at: Date.now(), rows };
    return rows;
  })().finally(() => {
    volumeInflight = null;
  });
  return volumeInflight;
}

/** Deepest AMM pool for this token, either side. */
export async function fetchTopSwapPool(symbol: string, contract: string): Promise<AlcorPoolRow | null> {
  const rows = await fetchSwapPoolsForToken(symbol, contract).catch(() => [] as AlcorPoolRow[]);
  let best: AlcorPoolRow | null = null;
  for (const row of rows) {
    if (!best || Number(row.tvlUSD || 0) > Number(best.tvlUSD || 0)) best = row;
  }
  return best;
}

export function poolCounterparty(
  pool: AlcorPoolRow,
  symbol: string,
  contract: string
): { symbol?: string; contract?: string; quantity?: number } | undefined {
  return poolTokenIsA(pool, symbol, contract) ? pool.tokenB : pool.tokenA;
}

export async function loadAlcorMarketFresh(args: {
  poolId: number;
  tokenContract: string;
  tokenSymbol: string;
  quoteContract: string;
  quoteSymbol: string;
  supply: number;
}): Promise<AlcorMarketView | null> {
  if (!(args.poolId > 0)) return null;
  const [poolRes, swapsRes, usdPrice, quoteUsd, listed] = await Promise.all([
    fetch(`${ALCOR_POOL}/${args.poolId}`, { signal: AbortSignal.timeout(10_000) }),
    fetch(`${ALCOR_POOL}/${args.poolId}/swaps?limit=500`, { signal: AbortSignal.timeout(12_000) }),
    fetchAlcorUsdPrice(args.tokenContract, args.tokenSymbol).catch(() => 0),
    args.quoteContract
      ? fetchAlcorUsdPrice(args.quoteContract, args.quoteSymbol).catch(() => 0)
      : Promise.resolve(0),
    fetchSwapPoolsForToken(args.tokenSymbol, args.tokenContract).catch(() => [] as AlcorPoolRow[]),
  ]);
  if (!poolRes.ok) return null;
  const pool = (await poolRes.json()) as AlcorPoolRow;
  const swaps = swapsRes.ok ? ((await swapsRes.json()) as AlcorSwapRow[]) : [];
  const tokenIsA = poolTokenIsA(pool, args.tokenSymbol, args.tokenContract);
  const priceQuote = Number(tokenIsA ? pool.priceA : pool.priceB) || 0;
  const tokenQty = qtyOf(pool, args.tokenSymbol, args.tokenContract);
  const quoteQty = qtyOf(pool, args.quoteSymbol, args.quoteContract);
  const tvlUsd =
    Number(pool.tvlUSD) || (quoteUsd > 0 ? quoteQty * quoteUsd : usdPrice > 0 ? tokenQty * usdPrice : 0);
  const pools = listed.some((row) => Number(row.id) === (Number(pool.id) || args.poolId)) ? listed : [pool, ...listed];
  let volumeUsd24 = pools.reduce((sum, row) => sum + (Number(row.volumeUSD24) || 0), 0);
  try {
    const book = await loadVolumeBook();
    const key = alcorTokenId(args.tokenSymbol, args.tokenContract);
    if (book.has(key)) volumeUsd24 = book.get(key)?.swap ?? volumeUsd24;
  } catch {
    /* the pool sum above is the same figure */
  }
  return {
    poolId: Number(pool.id) || args.poolId,
    priceQuote,
    priceUsd: usdPrice,
    change24: Number(pool.change24) || 0,
    changeWeek: Number(pool.changeWeek) || 0,
    volumeUsd24,
    volumeUsdWeek: Number(pool.volumeUSDWeek) || 0,
    tvlUsd,
    mcapUsd: args.supply > 0 && usdPrice > 0 ? args.supply * usdPrice : 0,
    fee: Number(pool.fee) || 0,
    tokenQty,
    quoteQty,
    firstSeenAt: seenMs(pool.firstSeenAt),
    tokenIsA,
    points: buildPoints(Array.isArray(swaps) ? swaps : [], tokenIsA),
    trades: buildTrades(Array.isArray(swaps) ? swaps : [], tokenIsA),
  };
}

export async function loadAlcorMarket(
  args: {
    poolId: number;
    tokenContract: string;
    tokenSymbol: string;
    quoteContract: string;
    quoteSymbol: string;
    supply: number;
  },
  opts?: { force?: boolean }
): Promise<AlcorMarketView | null> {
  if (!(args.poolId > 0)) return null;
  if (siteSandboxFlag()) {
    const overlay = await loadSiteSandbox();
    const mock = overlay?.mergeMarket(args, null);
    if (mock) return mock;
  }
  return liveOr(marketCacheKey(args.tokenContract, args.tokenSymbol, args.poolId), () => loadAlcorMarketFresh(args), opts);
}

/** Snapshot loader: quote and supply come from the launch and stat rows. */
export async function loadMarketForCache(key: string): Promise<AlcorMarketView | null> {
  const m = /^market:([a-z1-5.]{1,12}):([A-Z]{1,7}):(\d+)$/.exec(key);
  if (!m) return null;
  const contract = m[1];
  const symbol = m[2];
  const poolId = Number(m[3]);
  const [launch, stat] = await Promise.all([
    readLaunch(contract, symbol).catch(() => null),
    readStat(contract, symbol).catch(() => null),
  ]);
  const quote = (launch?.quote ?? null) as { quantity?: string; contract?: string } | null;
  const parsed = parseAsset(String(quote?.quantity ?? ""));
  const supply = assetAmountNumber(String(stat?.supply ?? "0"));
  return loadAlcorMarketFresh({
    poolId,
    tokenContract: contract,
    tokenSymbol: symbol,
    quoteContract: String(quote?.contract ?? ""),
    quoteSymbol: parsed?.symbol ?? "",
    supply,
  });
}
