import { useEffect, useMemo, useState } from "react";
import { Field, TxLink } from "@/components/launch/ui";
import { FormPanelSkeleton } from "@/components/ui/PageSkeletons";
import { isFlexContractActor } from "@/config/launch";
import { assetAmountNumber, parseAsset } from "@/services/assets";
import { formatRawFace, readBalanceRaw } from "@/services/airdrop";
import { fetchSwapPoolsForToken } from "@/services/alcorMarket";
import type { ExtToken } from "@/services/eosioName";
import { readAlcorSystem, readLaunches, readPool, readStat } from "@/services/flexTables";
import { activepoolTransfer, type ChainAction } from "@/services/launchActions";
import { managerTokenKey } from "@/services/managerStore";
import {
  balanceKey,
  buildPoolJobs,
  offerAtPrice,
  offerFromSqrt,
  poolCatalog,
  resolveOffer,
  withNewPoolId,
  type PoolJob,
  type PoolOffer,
  type RangeChoice,
  type RangePlace,
} from "@/services/poolLaunch";
import { symbolCodeOf } from "@/services/preflight";
import { getTransaction } from "@/services/rpc";
import { hintForError, logpoolIdFromResult, txErrorMessage, txIdFromResult } from "@/services/txParse";
import { fetchAlcorUsdPrice } from "@/services/xtokenCatalog";

export type PoolToken = {
  contract: string;
  symbol: string;
  precision: number;
  issuer: string;
  launched: boolean;
};

type RangeDraft = {
  kind: "full" | "percent";
  percent: string;
  place: RangePlace;
  size: string;
};

const START_RANGE: RangeDraft = { kind: "percent", percent: "10", place: "under", size: "100" };

function decimalText(raw: string, places: number, max = 18): string {
  let s = raw.replace(/[^\d.]/g, "");
  const dot = s.indexOf(".");
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "").slice(0, places);
  return s.slice(0, max);
}

function draftToChoice(draft: RangeDraft): RangeChoice | null {
  const size = Number(draft.size);
  if (!Number.isFinite(size) || size <= 0 || size > 100) return null;
  if (draft.kind === "full") return { kind: "full", percent: 0, place: draft.place, size };
  const percent = Number(draft.percent);
  if (!Number.isFinite(percent) || percent <= 0) return null;
  return { kind: "percent", percent, place: draft.place, size };
}

function offerStatus(offer: PoolOffer): string {
  if (offer.poolId > 0) return "Open";
  return /^\d+$/.test(offer.sqrtPriceX64) ? "Can open" : "Needs a price";
}

export function PoolLauncher(props: {
  actor: string;
  tokens: PoolToken[];
  focus: string;
  transact: (actions: ChainAction[]) => Promise<unknown>;
}) {
  const [picked, setPicked] = useState("");
  const [symbols, setSymbols] = useState<string[]>([]);
  const [more, setMore] = useState<PoolToken[]>([]);
  const [statNote, setStatNote] = useState("");
  const [board, setBoard] = useState<{ offers: PoolOffer[]; balances: Record<string, bigint> } | null>(null);
  const [boardError, setBoardError] = useState("");
  const [gen, setGen] = useState(0);
  const [menu, setMenu] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [same, setSame] = useState(true);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [shared, setShared] = useState<RangeDraft>(START_RANGE);
  const [ranges, setRanges] = useState<Record<string, RangeDraft>>({});
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ title: string; id: string }[]>([]);

  useEffect(() => {
    if (!isFlexContractActor(props.actor)) {
      setSymbols([]);
      return;
    }
    let live = true;
    void readLaunches(props.actor, 400)
      .then((rows) => {
        if (!live) return;
        const list: string[] = [];
        for (const row of rows) {
          const on = row.launched === true || row.launched === 1 || row.launched === "1";
          if (!on) continue;
          const symbol = symbolCodeOf(row.token_symbol ?? row.symbol);
          if (symbol && !list.includes(symbol)) list.push(symbol);
        }
        setSymbols(list);
      })
      .catch(() => {
        if (live) setSymbols([]);
      });
    return () => {
      live = false;
    };
  }, [props.actor]);

  const choices = useMemo(() => {
    const map = new Map<string, PoolToken>();
    for (const row of props.tokens) map.set(managerTokenKey(row.contract, row.symbol), row);
    for (const row of more) map.set(managerTokenKey(row.contract, row.symbol), row);
    if (isFlexContractActor(props.actor)) {
      for (const symbol of symbols) {
        const key = managerTokenKey(props.actor, symbol);
        if (!map.has(key)) map.set(key, { contract: props.actor, symbol, precision: 0, issuer: "", launched: true });
      }
    }
    return [...map.values()];
  }, [props.tokens, more, symbols, props.actor]);

  useEffect(() => {
    if (picked && choices.some((row) => managerTokenKey(row.contract, row.symbol) === picked)) return;
    const focus = choices.find((row) => managerTokenKey(row.contract, row.symbol) === props.focus && row.launched && row.precision > 0);
    const live = choices.find((row) => row.launched && row.precision > 0);
    const first = focus || live || choices[0];
    setPicked(first ? managerTokenKey(first.contract, first.symbol) : "");
  }, [choices, picked, props.focus]);

  const active = choices.find((row) => managerTokenKey(row.contract, row.symbol) === picked) ?? null;

  useEffect(() => {
    if (!active || active.precision > 0 || !isFlexContractActor(props.actor)) return;
    let live = true;
    setStatNote("");
    void readStat(props.actor, active.symbol)
      .then((stat) => {
        if (!live) return;
        const max = parseAsset(String(stat?.max_supply ?? stat?.supply ?? ""));
        if (!max) {
          setStatNote("That token is not on this contract.");
          return;
        }
        const row: PoolToken = {
          contract: props.actor,
          symbol: active.symbol,
          precision: max.precision,
          issuer: String(stat?.issuer ?? ""),
          launched: true,
        };
        setMore((prev) => [...prev.filter((item) => item.symbol !== row.symbol), row]);
      })
      .catch(() => {
        if (live) setStatNote("That token could not be read.");
      });
    return () => {
      live = false;
    };
  }, [active, props.actor]);

  useEffect(() => {
    setSelected([]);
    setPrices({});
    setRanges({});
    setDone([]);
    setError("");
  }, [active?.contract, active?.symbol]);

  useEffect(() => {
    if (!active || !active.launched || active.precision <= 0) {
      setBoard(null);
      return;
    }
    let live = true;
    setBoard(null);
    setBoardError("");
    const token: ExtToken = { symbol: active.symbol, contract: active.contract, precision: active.precision };
    void (async () => {
      const catalog = poolCatalog(token);
      const [listed, tokenUsd] = await Promise.all([
        fetchSwapPoolsForToken(token.symbol, token.contract),
        fetchAlcorUsdPrice(token.contract, token.symbol).catch(() => 0),
      ]);
      const quotes: ExtToken[] = [];
      for (const row of catalog) {
        if (!quotes.some((quote) => quote.contract === row.quote.contract && quote.symbol === row.quote.symbol)) quotes.push(row.quote);
      }
      const usd = new Map<string, number>();
      await Promise.all(
        quotes.map(async (quote) => {
          usd.set(balanceKey(quote.contract, quote.symbol), await fetchAlcorUsdPrice(quote.contract, quote.symbol).catch(() => 0));
        })
      );
      const offers = await Promise.all(
        catalog.map(async (row) => {
          const offer = resolveOffer(token, row, listed, tokenUsd, usd.get(balanceKey(row.quote.contract, row.quote.symbol)) ?? 0);
          if (offer.poolId > 0 && !/^\d+$/.test(offer.sqrtPriceX64)) {
            const chain = await readPool(offer.poolId);
            const slot = chain?.currSlot as { sqrtPriceX64?: string | number } | undefined;
            const sqrt = String(slot?.sqrtPriceX64 ?? "");
            if (/^\d+$/.test(sqrt)) return offerFromSqrt(token, row, offer.poolId, sqrt);
          }
          return offer;
        })
      );
      const balances: Record<string, bigint> = {};
      await Promise.all(
        [token, ...quotes].map(async (row) => {
          balances[balanceKey(row.contract, row.symbol)] = await readBalanceRaw(row.contract, props.actor, row.symbol, row.precision).catch(() => 0n);
        })
      );
      if (live) setBoard({ offers, balances });
    })().catch(() => {
      if (live) setBoardError("Markets could not be loaded.");
    });
    return () => {
      live = false;
    };
  }, [active, props.actor, gen]);

  const jobs = useMemo(() => {
    if (!active || active.precision <= 0 || !board) return [] as PoolJob[];
    const token: ExtToken = { symbol: active.symbol, contract: active.contract, precision: active.precision };
    const sharedChoice = draftToChoice(shared) ?? { kind: "percent" as const, percent: 0, place: "under" as const, size: 0 };
    const oneRange = same || selected.length <= 1;
    const per: Record<string, RangeChoice> = {};
    if (!oneRange) {
      for (const id of selected) {
        per[id] = draftToChoice(ranges[id] ?? shared) ?? { kind: "percent", percent: 0, place: "under", size: 0 };
      }
    }
    return buildPoolJobs({
      token,
      owner: props.actor,
      offers: board.offers.map((offer) => {
        if (offer.poolId > 0 || prices[offer.id] == null) return offer;
        return offerAtPrice(token, offer, Number(prices[offer.id].replace(/,/g, "")));
      }),
      selected,
      balances: board.balances,
      same: oneRange,
      shared: sharedChoice,
      ranges: per,
      onlyOpen,
    });
  }, [active, board, shared, ranges, same, selected, prices, onlyOpen, props.actor]);

  const ready = jobs.filter((job) => job.status === "ready");
  const ids = board?.offers.map((offer) => offer.id) ?? [];
  const allOn = ids.length > 0 && ids.every((id) => selected.includes(id));

  const holdings = useMemo(() => {
    if (!active || !board) return "";
    const bits = [formatRawFace(board.balances[balanceKey(active.contract, active.symbol)] ?? 0n, active.precision, active.symbol)];
    const seen = new Set<string>();
    for (const offer of board.offers) {
      if (!selected.includes(offer.id)) continue;
      const key = balanceKey(offer.quote.contract, offer.quote.symbol);
      if (seen.has(key)) continue;
      seen.add(key);
      bits.push(formatRawFace(board.balances[key] ?? 0n, offer.quote.precision, offer.quote.symbol));
    }
    return `This account holds ${bits.join(", ")}.`;
  }, [active, board, selected]);

  const turnOn = async (result: unknown) => {
    let poolId = logpoolIdFromResult(result);
    if (poolId == null) {
      const tx = txIdFromResult(result);
      if (tx && tx !== "ok") poolId = logpoolIdFromResult(await getTransaction(tx));
    }
    if (!(poolId && poolId > 0)) return;
    const [sys, pool] = await Promise.all([readAlcorSystem(), readPool(poolId)]);
    const fee = sys?.activeFee;
    if (!fee || assetAmountNumber(fee.quantity) <= 0 || Boolean(pool?.active)) return;
    await props.transact([activepoolTransfer(props.actor, fee.quantity, fee.contract, poolId)]);
  };

  const sign = async () => {
    if (!ready.length || busy) return;
    setBusy(true);
    setError("");
    setDone([]);
    const landed: { title: string; id: string }[] = [];
    try {
      for (const job of ready) {
        setSigning(job.title);
        let actions = job.actions;
        if (job.creates && actions.some((action) => action.name === "addliquid")) {
          const sys = await readAlcorSystem();
          const poolId = Number(sys?.poolIdCounter ?? 0);
          if (!(poolId > 0)) throw new Error("The next market number was not available. Try again.");
          actions = withNewPoolId(actions, poolId);
        }
        const result = await props.transact(actions);
        const tx = txIdFromResult(result);
        if (tx) landed.push({ title: job.title, id: tx });
        if (job.creates) {
          try {
            await turnOn(result);
          } catch (err) {
            const text = txErrorMessage(err);
            const hint = hintForError(text);
            throw new Error(hint ? `The market is open. Turning it on did not finish. ${text} - ${hint}` : `The market is open. Turning it on did not finish. ${text}`);
          }
        }
      }
    } catch (err) {
      const text = err instanceof Error && err.message.startsWith("The market is open") ? err.message : txErrorMessage(err);
      if (text.startsWith("The market is open")) setError(text);
      else {
        const hint = hintForError(text);
        setError(hint ? `${text} - ${hint}` : text);
      }
    } finally {
      setDone(landed);
      setSigning("");
      setBusy(false);
      if (landed.length) setGen((n) => n + 1);
    }
  };

  const setRange = (id: string, next: RangeDraft) => setRanges({ ...ranges, [id]: next });
  const selectedOffers = board?.offers.filter((offer) => selected.includes(offer.id)) ?? [];
  const openCount = board?.offers.filter((offer) => offer.poolId > 0).length ?? 0;

  return (
    <section className="card mt-2 space-y-5 p-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Markets</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Add liquidity on Alcor for this token. Pick every market, or only the ones you want.
        </p>
      </div>

      {choices.length > 1 ? (
        <Field label="Token" sentence>
          <select
            className="input"
            aria-label="Token"
            value={picked}
            disabled={busy}
            onChange={(e) => setPicked(e.target.value)}
          >
            {choices.map((row) => (
              <option key={managerTokenKey(row.contract, row.symbol)} value={managerTokenKey(row.contract, row.symbol)}>
                {row.symbol} @ {row.contract}
                {row.launched ? "" : " (not live)"}
              </option>
            ))}
          </select>
        </Field>
      ) : active ? (
        <div>
          <p className="font-mono text-lg font-bold">${active.symbol}</p>
          <p className="text-xs text-muted-foreground">{active.contract}</p>
        </div>
      ) : isFlexContractActor(props.actor) && symbols.length === 0 && props.tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">No live token on this contract yet.</p>
      ) : (
        <FormPanelSkeleton />
      )}

      {statNote ? <p className="text-sm text-muted-foreground">{statNote}</p> : null}

      {active && !active.launched ? <p className="text-sm text-muted-foreground">Finish the launch before adding markets.</p> : null}

      {active?.launched && active.precision <= 0 ? <FormPanelSkeleton /> : null}

      {active?.launched && active.precision > 0 ? (
        boardError ? (
          <p className="text-sm text-destructive">{boardError}</p>
        ) : !board ? (
          <FormPanelSkeleton />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{holdings}</p>
            <Field
              label="Markets"
              sentence
              hint={
                openCount === 1
                  ? "1 of these markets is already open."
                  : openCount
                    ? `${openCount} of these markets are already open.`
                    : "None of these markets are open yet."
              }
            >
              <button
                type="button"
                className="btn btn-outline btn-sm w-full justify-between"
                aria-expanded={menu}
                disabled={busy}
                onClick={() => setMenu((open) => !open)}
              >
                <span>
                  {selected.length === 0 ? "Choose markets" : allOn ? "All markets" : selected.length === 1 ? "1 market" : `${selected.length} markets`}
                </span>
                <span aria-hidden>{menu ? "▴" : "▾"}</span>
              </button>
              {menu ? (
                <div className="mt-1 max-h-72 overflow-auto rounded-xl border bg-popover p-2">
                  <label className="flex items-center gap-2 border-b border-border/70 px-2 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5"
                      checked={allOn}
                      disabled={busy || ids.length === 0}
                      aria-label="All markets"
                      onChange={() => setSelected(allOn ? [] : ids)}
                    />
                    All
                  </label>
                  <ul>
                    {board.offers.map((offer) => (
                      <li key={offer.id}>
                        <label className="flex items-center gap-2 px-2 py-1.5 text-sm">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 shrink-0"
                            checked={selected.includes(offer.id)}
                            disabled={busy}
                            aria-label={`${offer.quote.symbol} ${offer.feeLabel}`}
                            onChange={() =>
                              setSelected(
                                selected.includes(offer.id) ? selected.filter((id) => id !== offer.id) : [...selected, offer.id]
                              )
                            }
                          />
                          <span className="min-w-0 flex-1 font-mono">
                            {offer.quote.symbol} · {offer.feeLabel}
                          </span>
                          <span className="text-xs text-muted-foreground">{offerStatus(offer)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Field>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-3.5 w-3.5"
                checked={onlyOpen}
                disabled={busy}
                aria-label="Only open the market"
                onChange={(e) => setOnlyOpen(e.target.checked)}
              />
              <span>
                Only open the market
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Creates a market that is not open yet. Skips one that is already open, or that still needs a price.
                </span>
              </span>
            </label>

            {selected.length > 1 ? (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={same}
                  disabled={busy || onlyOpen}
                  aria-label="Same range on every market"
                  onChange={(e) => setSame(e.target.checked)}
                />
                Same range on every market
              </label>
            ) : null}

            {!onlyOpen ? (
              <p className="text-xs text-muted-foreground">
                Under the price uses the quote token. Over the price uses {active.symbol}. Across the price, and a full range, use both.
              </p>
            ) : null}

            {!onlyOpen && (same || selected.length <= 1) ? <RangeEditor value={shared} disabled={busy} onChange={setShared} /> : null}

            {!onlyOpen && !same && selected.length > 1
              ? selectedOffers.map((offer) => (
                  <div key={offer.id} className="space-y-3 rounded-xl border border-border p-3">
                    <p className="font-mono text-sm font-bold">
                      {offer.quote.symbol} · {offer.feeLabel}
                    </p>
                    <RangeEditor
                      value={ranges[offer.id] ?? shared}
                      disabled={busy}
                      onChange={(next) => setRange(offer.id, next)}
                    />
                  </div>
                ))
              : null}

            {selectedOffers.some((offer) => offer.poolId <= 0) ? (
              <Field label="Opening price" sentence hint="Quote per token. Open markets keep their own price.">
                <ul className="space-y-2">
                  {selectedOffers
                    .filter((offer) => offer.poolId <= 0)
                    .map((offer) => (
                      <li key={offer.id} className="flex items-center gap-2">
                        <span className="w-28 shrink-0 font-mono text-xs">
                          {offer.quote.symbol} · {offer.feeLabel}
                        </span>
                        <input
                          className="input font-mono"
                          inputMode="decimal"
                          aria-label={`${offer.quote.symbol} per ${active.symbol}`}
                          disabled={busy}
                          placeholder="Price"
                          value={prices[offer.id] ?? plainPrice(offer.quotePerToken)}
                          onChange={(e) => setPrices({ ...prices, [offer.id]: priceText(e.target.value) })}
                        />
                      </li>
                    ))}
                </ul>
              </Field>
            ) : null}

            {jobs.length ? (
              <ul className="space-y-2">
                {jobs.map((job) => (
                  <li key={job.id} className="text-sm">
                    <span className="font-mono font-semibold">{job.title}</span>
                    <span className="text-muted-foreground"> · {job.status === "ready" ? job.amountText : job.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || ready.length === 0} onClick={() => void sign()}>
                {busy
                  ? "Signing…"
                  : ready.length === 0
                    ? onlyOpen
                      ? "Open market"
                      : "Add liquidity"
                    : onlyOpen
                      ? ready.length === 1
                        ? "Open market"
                        : `Open ${ready.length} markets`
                      : ready.length === 1
                        ? "Add liquidity"
                        : `Add ${ready.length} markets`}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setGen((n) => n + 1)}>
                Refresh
              </button>
            </div>
            {signing ? <p className="text-xs text-muted-foreground">Signing {signing}</p> : null}
          </>
        )
      ) : null}

      {done.map((row) => (
        <p key={row.id} className="text-xs text-muted-foreground">
          {row.title} · <TxLink tx={row.id} />
        </p>
      ))}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}

function plainPrice(n: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return "";
  const fixed = n.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  return fixed !== "0" ? fixed : n.toExponential(4).replace("+", "");
}

function priceText(raw: string): string {
  return raw.replace(/[^\d.eE+-]/g, "").slice(0, 24);
}

function RangeEditor(props: { value: RangeDraft; disabled?: boolean; onChange: (next: RangeDraft) => void }) {
  const set = (patch: Partial<RangeDraft>) => props.onChange({ ...props.value, ...patch });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`btn btn-sm ${props.value.kind === "full" ? "btn-primary" : "btn-outline"}`}
          disabled={props.disabled}
          aria-pressed={props.value.kind === "full"}
          onClick={() => set({ kind: "full" })}
        >
          Full range
        </button>
        <button
          type="button"
          className={`btn btn-sm ${props.value.kind === "percent" ? "btn-primary" : "btn-outline"}`}
          disabled={props.disabled}
          aria-pressed={props.value.kind === "percent"}
          onClick={() => set({ kind: "percent" })}
        >
          Percent
        </button>
      </div>
      {props.value.kind === "percent" ? (
        <>
          <Field label="Band" sentence hint="How far the position runs from the price.">
            <div className="flex items-center gap-2">
              <input
                className="input font-mono"
                inputMode="decimal"
                aria-label="Band percent"
                disabled={props.disabled}
                value={props.value.percent}
                onChange={(e) => set({ percent: decimalText(e.target.value, 4, 12) })}
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </Field>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["under", "Under the price"],
                ["across", "Across the price"],
                ["over", "Over the price"],
              ] as const
            ).map(([place, label]) => (
              <button
                key={place}
                type="button"
                className={`btn btn-sm ${props.value.place === place ? "btn-primary" : "btn-outline"}`}
                disabled={props.disabled}
                aria-pressed={props.value.place === place}
                onClick={() => set({ place })}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      ) : null}
      <Field label="Share of the balance" sentence hint="100% uses as much as this band can take. Markets you pick share that amount.">
        <div className="flex items-center gap-2">
          <input
            className="input font-mono"
            inputMode="decimal"
            aria-label="Share of the balance"
            disabled={props.disabled}
            value={props.value.size}
            onChange={(e) => {
              const next = decimalText(e.target.value, 2, 6);
              const n = Number(next);
              set({ size: Number.isFinite(n) && n > 100 ? "100" : next });
            }}
          />
          <span className="text-sm text-muted-foreground">%</span>
        </div>
      </Field>
    </div>
  );
}
