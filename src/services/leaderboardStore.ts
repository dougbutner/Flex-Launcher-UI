import { FLEX_PROGRAMS, PROJECT_CORE_TOKENS, alcorTokenId, coreLiquidOf, flexAccount, type FlexProgram } from "@/config/launch";
import { parseAsset } from "@/services/assets";
import { CACHE_KEYS } from "@/services/cacheKeys";
import { readFlexers, readLaunches, readPresale, readStat } from "@/services/flexTables";
import { symbolCodeOf } from "@/services/preflight";
import { liveOr } from "@/services/readThrough";
import { fetchAccountPositions, fetchSwapPool, fetchSwapPoolsForToken, fetchTopSwapPool, loadVolumeBook, poolCounterparty, tokenDayVolume } from "@/services/alcorMarket";
import { backingFromPositions } from "@/services/poolSanity";
import { fetchAlcorUsdPrice } from "@/services/xtokenCatalog";
import { loadSiteSandbox } from "@/services/siteSandbox";

const TTL_MS = 30_000;
const ALCOR_POOL = "https://proton.alcor.exchange/api/v2/swap/pools";
export const BOARD_SECTION_LIMIT = 12;

export type BoardToken = {
  id: string;
  program: FlexProgram;
  contract: string;
  symbol: string;
  quoteSymbol: string;
  quoteContract: string;
  poolId: number;
  firstSeenAt: number;
  mcapUsd: number;
  liqUsd: number;
  /** Quote sitting in the launch pool, in USD. Pure liquid backing. */
  backingUsd: number;
  volumeUsd: number;
  holders: number;
  /** Insider window: liftoff has not opened public transfers. */
  pre?: boolean;
};

type AlcorPool = {
  id?: number;
  tvlUSD?: number;
  volumeUSD24?: number;
  firstSeenAt?: string | number;
  tokenA?: { symbol?: string; contract?: string; quantity?: number };
  tokenB?: { symbol?: string; contract?: string; quantity?: number };
};

type Cache = { at: number; tokens: BoardToken[] };

let cache: Cache | null = null;
let inflight: Promise<BoardToken[]> | null = null;

function pick(row: Record<string, unknown> | null | undefined, ...keys: string[]): unknown {
  if (!row) return undefined;
  for (const k of keys) if (row[k] != null) return row[k];
  return undefined;
}

function quoteOf(row: Record<string, unknown>): { symbol: string; contract: string } {
  const q = pick(row, "quote") as { quantity?: string; contract?: string } | undefined;
  return { symbol: parseAsset(q?.quantity ?? "")?.symbol ?? "", contract: String(q?.contract ?? "") };
}

function seenMs(raw: string | number | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw) {
    const t = Date.parse(raw);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

function sideQty(
  pool: AlcorPool | null,
  symbol: string,
  contract: string
): number {
  if (!pool || !symbol || !contract) return 0;
  const want = `${contract.toLowerCase()}:${symbol.toUpperCase()}`;
  for (const t of [pool.tokenA, pool.tokenB]) {
    if (!t?.symbol || !t.contract) continue;
    if (`${t.contract.toLowerCase()}:${t.symbol.toUpperCase()}` === want) return Number(t.quantity) || 0;
  }
  return 0;
}

async function fetchPool(id: number): Promise<AlcorPool | null> {
  if (!(id > 0)) return null;
  try {
    const res = await fetch(`${ALCOR_POOL}/${id}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return (await res.json()) as AlcorPool;
  } catch {
    return null;
  }
}

async function holdersOf(program: FlexProgram, contract: string, symbol: string, stat: Record<string, unknown> | null): Promise<number> {
  if (program === "flexforex") return Math.max(0, Number(pick(stat, "flexer_count")) || 0);
  const rows = await readFlexers(contract, symbol, 500).catch(() => []);
  return rows.length;
}

export async function loadFreshBoard(): Promise<BoardToken[]> {
  const bookPromise = loadVolumeBook().catch(() => null);
  const groups = await Promise.all(
    FLEX_PROGRAMS.map(async (p) => {
      const code = flexAccount(p.id);
      const rows = await readLaunches(code, 1000).catch(() => [] as Record<string, unknown>[]);
      return rows
        .map((row) => {
          const symbol = symbolCodeOf(pick(row, "token_symbol", "symbol"));
          const quote = quoteOf(row);
          const poolId = Number(pick(row, "pure_liquid_alcor_pool_id", "pool_id", "poolId") ?? 0);
          return { program: p.id, contract: code, symbol, quote, poolId, launched: Boolean(pick(row, "launched")) };
        })
        .filter((item) => item.symbol);
    })
  );
  const cores = await Promise.all(
    PROJECT_CORE_TOKENS.map(async (t) => {
      const pool = await fetchTopSwapPool(t.symbol, t.contract).catch(() => null);
      const other = pool ? poolCounterparty(pool, t.symbol, t.contract) : undefined;
      return {
        program: t.program,
        contract: t.contract,
        symbol: t.symbol,
        quote: {
          symbol: String(other?.symbol ?? "").toUpperCase(),
          contract: String(other?.contract ?? ""),
        },
        poolId: Number(pool?.id ?? 0),
        pre: false,
      };
    })
  );
  const book = await bookPromise;
  const live = (
    await Promise.all(
      groups.flat().map(async (item) => {
        const onAlcor = book?.get(alcorTokenId(item.symbol, item.contract))?.pools ?? 0;
        if (item.launched) return { ...item, pre: false };
        if (!(item.poolId > 0) && !(onAlcor > 0) && !(await readPresale(item.contract, item.symbol).catch(() => null))) return null;
        return { ...item, pre: true };
      })
    )
  ).filter((item): item is NonNullable<typeof item> => item != null);
  const launched = [...live, ...cores];
  const overlay = await loadSiteSandbox();
  const skip = overlay?.mockKeys() ?? new Set();
  const chain = launched.filter((item) => !skip.has(`${item.contract}:${item.symbol}`));
  const tokens = await mapLimit(chain, 2, async (item) => {
      const [stat, listed, usdPrice, quoteUsd] = await Promise.all([
        readStat(item.contract, item.symbol).catch(() => null),
        fetchSwapPoolsForToken(item.symbol, item.contract).catch(() => []),
        fetchAlcorUsdPrice(item.contract, item.symbol).catch(() => 0),
        item.quote.contract
          ? fetchAlcorUsdPrice(item.quote.contract, item.quote.symbol).catch(() => 0)
          : Promise.resolve(0),
      ]);
      const pool = listed.find((row) => Number(row.id) === item.poolId) ?? (await fetchPool(item.poolId));
      const supply = parseAsset(String(pick(stat, "supply") ?? ""));
      const mcapUsd = supply && usdPrice > 0 ? Number(supply.amount) * usdPrice : 0;
      const tvl = listed.reduce((sum, row) => sum + (Number(row.tvlUSD) || 0), 0) || Number(pool?.tvlUSD || 0);
      const quoteQty = sideQty(pool, item.quote.symbol, item.quote.contract);
      const liqUsd = tvl > 0 ? tvl : quoteUsd > 0 ? quoteQty * quoteUsd : 0;
      const liquid = coreLiquidOf(item.contract, item.symbol);
      let backingUsd = quoteUsd > 0 && quoteQty > 0 ? quoteQty * quoteUsd : 0;
      if (liquid && !liquid.bare) {
        const positions = (await Promise.all(liquid.owners.map((owner) => fetchAccountPositions(owner)))).flat();
        const have = new Set(listed.map((row) => Number(row.id)));
        const extra = (
          await Promise.all(
            [...new Set(positions.map((pos) => Number(pos.pool) || 0))]
              .filter((id) => id > 0 && !have.has(id))
              .map((id) => fetchSwapPool(id).catch(() => null))
          )
        ).filter((row) => row != null);
        const prices = new Map<string, number>();
        await Promise.all(
          liquid.quotes.map(async (q) => {
            const px =
              q.symbol === item.quote.symbol && q.contract === item.quote.contract && quoteUsd > 0
                ? quoteUsd
                : await fetchAlcorUsdPrice(q.contract, q.symbol).catch(() => 0);
            prices.set(`${q.contract}:${q.symbol}`, px);
          })
        );
        const summed = backingFromPositions({
          tokenSymbol: item.symbol,
          quotes: liquid.quotes.map((q) => ({ symbol: q.symbol, contract: q.contract })),
          positions,
          pools: [...listed, ...extra],
          price: (contract, symbol) => prices.get(`${contract}:${symbol}`) ?? 0,
        });
        if (summed.usd > 0) backingUsd = summed.usd;
      }
      const key = alcorTokenId(item.symbol, item.contract);
      const volumeUsd = book
        ? (book.get(key)?.swap ?? 0)
        : tokenDayVolume(listed.length ? listed : pool ? [pool] : [], item.symbol, item.contract, usdPrice);
      const holders = await holdersOf(item.program, item.contract, item.symbol, stat);
      return {
        id: `${item.contract}:${item.symbol}`,
        program: item.program,
        contract: item.contract,
        symbol: item.symbol,
        quoteSymbol: item.quote.symbol,
        quoteContract: item.quote.contract,
        poolId: item.poolId,
        firstSeenAt: seenMs(pool?.firstSeenAt) || item.poolId,
        mcapUsd,
        liqUsd,
        backingUsd,
        volumeUsd,
        holders,
        pre: "pre" in item ? item.pre : false,
      } satisfies BoardToken;
    });
  return overlay ? overlay.mergeBoard(tokens) : tokens;
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function loadBoardMemory(force?: boolean): Promise<BoardToken[]> {
  const now = Date.now();
  if (!force && cache && now - cache.at < TTL_MS) return Promise.resolve(cache.tokens);
  if (!force && inflight) return inflight;
  inflight = loadFreshBoard()
    .then((tokens) => {
      cache = { at: Date.now(), tokens };
      return tokens;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function loadBoardTokens(opts?: { force?: boolean }): Promise<BoardToken[]> {
  return liveOr(CACHE_KEYS.board, () => loadBoardMemory(opts?.force), opts);
}

export function sortNewcomers(tokens: BoardToken[]): BoardToken[] {
  return [...tokens].sort((a, b) => b.firstSeenAt - a.firstSeenAt || b.poolId - a.poolId || a.symbol.localeCompare(b.symbol));
}

export function sortLoudest(tokens: BoardToken[]): BoardToken[] {
  return [...tokens].sort((a, b) => b.volumeUsd - a.volumeUsd || b.mcapUsd - a.mcapUsd || a.symbol.localeCompare(b.symbol));
}

export function sortLargeCap(tokens: BoardToken[]): BoardToken[] {
  return [...tokens].sort((a, b) => b.mcapUsd - a.mcapUsd || b.liqUsd - a.liqUsd || a.symbol.localeCompare(b.symbol));
}

export function sortPopular(tokens: BoardToken[]): BoardToken[] {
  return [...tokens].sort((a, b) => b.holders - a.holders || b.mcapUsd - a.mcapUsd || a.symbol.localeCompare(b.symbol));
}
