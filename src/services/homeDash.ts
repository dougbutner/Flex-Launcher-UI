import { EASY_SYMBOL, FLEX_PROGRAMS, MON3Y, PROJECT_CORE_TOKENS, SWAP_ALCOR, alcorTokenId, flexAccount } from "@/config/launch";
import { loadVolumeBook } from "@/services/alcorMarket";
import { loadBoardTokens } from "@/services/leaderboardStore";
import { readLaunches } from "@/services/flexTables";
import { symbolCodeOf } from "@/services/preflight";
import { getActions } from "@/services/rpc";

const POOLS = "https://proton.alcor.exchange/api/v2/swap/pools";
const GLOBAL = "https://proton.alcor.exchange/api/v2/analytics/global";

export type HomeCounts = {
  launched: number | null;
  presale: number | null;
  holders: number | null;
  /** EASY transfers in the last 24h. */
  easy24: number | null;
  /** Flex transfers that enter the fee path in the last 24h. */
  flex24: number | null;
  /** Alcor swap plus spot trades in the last 24h. */
  tx24: number | null;
};

/** True when this transfer is not one the contract skips before taking a fee. */
export function flexTaxTransfer(from: string, memo: string, codes: ReadonlySet<string>): boolean {
  if (codes.has(from)) return false;
  if (from === SWAP_ALCOR && (memo.startsWith("Dec") || memo.startsWith("Col"))) return false;
  if (from === "alcor" && memo.startsWith("order c")) return false;
  return true;
}

/** `usd` stays empty until at least one real read is in. `partial` means some tokens are still missing. */
export type VolumeRead = { usd: number | null; partial: boolean };

export function volumeRead(usd: number, pending: number, failed: number, anyKnown: boolean): VolumeRead {
  if (!anyKnown || (pending > 0 && usd <= 0)) return { usd: null, partial: false };
  return { usd, partial: pending > 0 || failed > 0 };
}

type PoolSide = { id?: number; volumeUSD24?: number };

/** Both sides must answer. A miss is unknown, not zero. */
async function tokenPools(symbol: string, contract: string): Promise<Map<number, number> | null> {
  const id = alcorTokenId(symbol, contract);
  try {
    const sides = await Promise.all(
      (["tokenA", "tokenB"] as const).map(async (side) => {
        const res = await fetch(`${POOLS}?${side}=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as PoolSide[];
        if (!Array.isArray(data)) throw new Error("pools");
        return data;
      }),
    );
    const out = new Map<number, number>();
    for (const row of sides.flat()) {
      const poolId = Number(row.id);
      if (poolId > 0) out.set(poolId, Number(row.volumeUSD24) || 0);
    }
    return out;
  } catch {
    return null;
  }
}

/** EASY on its own, and every other flex token. One missed token does not wipe the rest. */
export async function loadHomeVolumes(paint: (kind: "easy" | "flex", row: VolumeRead) => void): Promise<void> {
  try {
    await paintVolumesFromBook(paint);
    return;
  } catch {
    await paintVolumesFromPools(paint);
  }
}

/** Alcor's published 24h swap volume. Includes both sides of every pool, so XPR 4512 and METAL 5926 are in EASY. */
async function paintVolumesFromBook(paint: (kind: "easy" | "flex", row: VolumeRead) => void): Promise<void> {
  const [book, groups] = await Promise.all([
    loadVolumeBook(),
    Promise.all(
      FLEX_PROGRAMS.map(async (p) => {
        const code = flexAccount(p.id);
        try {
          return { code, rows: await readLaunches(code, 1000) };
        } catch {
          return { code, rows: null as Record<string, unknown>[] | null };
        }
      })
    ),
  ]);
  paint("easy", { usd: book.get(alcorTokenId(EASY_SYMBOL, MON3Y))?.swap ?? 0, partial: false });
  const queued = new Set<string>([`${MON3Y}:${EASY_SYMBOL}`]);
  let usd = 0;
  let failed = 0;
  const take = (symbol: string, contract: string, launched: boolean, poolId: number) => {
    const key = `${contract}:${symbol}`;
    if (queued.has(key)) return;
    queued.add(key);
    const hit = book.get(alcorTokenId(symbol, contract));
    if (!launched && !(poolId > 0) && !(hit?.pools ?? 0)) return;
    usd += hit?.swap ?? 0;
  };
  for (const t of PROJECT_CORE_TOKENS) take(t.symbol, t.contract, true, 1);
  for (const group of groups) {
    if (!group.rows) {
      failed += 1;
      continue;
    }
    for (const row of group.rows) {
      const symbol = symbolCodeOf(row.token_symbol ?? row.symbol);
      if (!symbol) continue;
      take(symbol, group.code, Boolean(row.launched), Number(row.pure_liquid_alcor_pool_id ?? 0));
    }
  }
  paint("flex", { usd, partial: failed > 0 });
}

async function paintVolumesFromPools(paint: (kind: "easy" | "flex", row: VolumeRead) => void): Promise<void> {
  const easy = tokenPools(EASY_SYMBOL, MON3Y).then((pools) => {
    if (!pools) {
      paint("easy", { usd: null, partial: false });
      return;
    }
    let usd = 0;
    for (const v of pools.values()) usd += v;
    paint("easy", { usd, partial: false });
  });

  const flex = (async () => {
    const seen = new Map<number, number>();
    const queued = new Set<string>([`${MON3Y}:${EASY_SYMBOL}`]);
    let usd = 0;
    let pending = 0;
    let failed = 0;
    let anyKnown = false;
    let listOpen = true;
    const paintFlex = () => paint("flex", volumeRead(usd, pending + (listOpen ? 1 : 0), failed, anyKnown));
    const take = async (list: Array<{ symbol: string; contract: string }>) => {
      let next = 0;
      const workers = Array.from({ length: Math.min(4, list.length) }, async () => {
        while (next < list.length) {
          const item = list[next++];
          const pools = await tokenPools(item.symbol, item.contract);
          if (pools) {
            anyKnown = true;
            for (const [poolId, v] of pools) {
              if (!seen.has(poolId)) usd += v;
              seen.set(poolId, v);
            }
          } else failed += 1;
          pending -= 1;
          paintFlex();
        }
      });
      await Promise.all(workers);
    };
    const cores: Array<{ symbol: string; contract: string }> = [];
    for (const t of PROJECT_CORE_TOKENS) {
      const key = `${t.contract}:${t.symbol}`;
      if (queued.has(key)) continue;
      queued.add(key);
      cores.push({ symbol: t.symbol, contract: t.contract });
    }
    pending = cores.length;
    const listed = Promise.all(
      FLEX_PROGRAMS.map(async (p) => {
        const code = flexAccount(p.id);
        try {
          return { code, rows: await readLaunches(code, 200) };
        } catch {
          return { code, rows: null as Record<string, unknown>[] | null };
        }
      }),
    );
    await take(cores);
    const groups = await listed;
    const more: Array<{ symbol: string; contract: string }> = [];
    for (const group of groups) {
      if (!group.rows) {
        failed += 1;
        continue;
      }
      for (const row of group.rows) {
        const symbol = symbolCodeOf(row.token_symbol ?? row.symbol);
        if (!symbol) continue;
        const launched = Boolean(row.launched);
        const poolId = Number(row.pure_liquid_alcor_pool_id ?? 0);
        if (!launched && !(poolId > 0)) continue;
        const key = `${group.code}:${symbol}`;
        if (queued.has(key)) continue;
        queued.add(key);
        more.push({ symbol, contract: group.code });
      }
    }
    listOpen = false;
    pending += more.length;
    paintFlex();
    await take(more);
  })();

  await Promise.all([easy, flex]);
}

/** Board totals, EASY sends, flex fee transfers, and Alcor's published 24h trade count. */
export async function loadHomeCounts(): Promise<HomeCounts> {
  const after = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const codes = new Set(FLEX_PROGRAMS.map((p) => flexAccount(p.id)));
  const [tokens, global, easy, flex24] = await Promise.all([
    loadBoardTokens().catch(() => null),
    fetch(GLOBAL, { signal: AbortSignal.timeout(12000) })
      .then((res) => (res.ok ? (res.json() as Promise<{ swapTransactions?: number; spotTransactions?: number }>) : null))
      .catch(() => null),
    getActions({ account: MON3Y, filter: `${MON3Y}:transfer`, after, limit: 1 }).catch(() => null),
    (async () => {
      let n = 0;
      for (const code of codes) {
        let skip = 0;
        for (;;) {
          const page = await getActions({
            account: code,
            filter: `${code}:transfer`,
            after,
            limit: 100,
            skip,
          }).catch(() => null);
          if (!page) return null;
          for (const row of page.actions) {
            const data = row.act?.data ?? {};
            if (flexTaxTransfer(String(data.from ?? ""), String(data.memo ?? ""), codes)) n += 1;
          }
          if (page.actions.length < 100) break;
          skip += page.actions.length;
          if ((!page.exact && skip >= page.total) || skip >= 20000) return null;
        }
      }
      return n;
    })(),
  ]);
  const tx24 =
    global && Number.isFinite(Number(global.swapTransactions))
      ? Number(global.swapTransactions) + (Number(global.spotTransactions) || 0)
      : null;
  const easy24 = easy?.exact ? easy.total : null;
  if (!tokens) return { launched: null, presale: null, holders: null, easy24, flex24, tx24 };
  return {
    launched: tokens.filter((t) => !t.pre).length,
    presale: tokens.filter((t) => t.pre).length,
    holders: tokens.reduce((sum, t) => sum + (t.holders || 0), 0),
    easy24,
    flex24,
    tx24,
  };
}

/** EASY share of all XPR swap volume on Alcor. Null when the pool list does not load. */
export async function loadEasyDominance(): Promise<number | null> {
  try {
    const res = await fetch(POOLS, { signal: AbortSignal.timeout(50000) });
    if (!res.ok) return null;
    const pools = (await res.json()) as Array<{
      volumeUSD24?: number;
      tokenA?: { symbol?: string; contract?: string };
      tokenB?: { symbol?: string; contract?: string };
    }>;
    let easy = 0;
    let all = 0;
    for (const pool of pools) {
      const v = Number(pool.volumeUSD24) || 0;
      all += v;
      const side = [pool.tokenA, pool.tokenB].some(
        (s) => s?.symbol?.toUpperCase() === EASY_SYMBOL && s?.contract?.toLowerCase() === MON3Y,
      );
      if (side) easy += v;
    }
    return all > 0 ? easy / all : null;
  } catch {
    return null;
  }
}
