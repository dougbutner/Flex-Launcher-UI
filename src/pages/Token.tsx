import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ClubFeed, WeekTopPost } from "@/components/insiders/ClubFeed";
import { DecimalText } from "@/components/Amount";
import { TxLink } from "@/components/launch/ui";
import { TokenIcon } from "@/components/TokenIcon";
import { BackingMarks } from "@/components/token/BackingMarks";
import { SanitySection } from "@/components/token/SanitySection";
import { IssuerTools } from "@/components/token/IssuerTools";
import { PresalePanel } from "@/components/token/PresalePanel";
import { ProgramDots } from "@/components/token/ProgramDots";
import { TokenListingCard } from "@/components/token/TokenListingCard";
import { TokenTitleStats } from "@/components/token/TokenMarket";
import { HolderPrefs } from "@/components/token/HolderPrefs";
import { RainTimes } from "@/components/rain/RainTimes";
import { TokenPageSkeleton } from "@/components/ui/PageSkeletons";
import { alcorTokenId, coreLiquidOf, coreTokenOf, explorerAccount, flexMeta, hasAngelChannels, isFlexContractActor, programFromAccount, WRAP_ALCOR } from "@/config/launch";
import { useWallet } from "@/hooks/useWallet";
import { assetAmountNumber, parseAsset } from "@/services/assets";
import { fetchTopSwapPool, poolCounterparty } from "@/services/alcorMarket";
import { readAccounts, readDraw, readFlexer, readFlexers, readInsiders } from "@/services/flexTables";
import { loadTokenPublic } from "@/services/tokenSnapshot";
import {
  checklockAction,
  finishdrawAction,
  pullangelAction,
  pulljackpotAction,
} from "@/services/launchActions";
import { listManagerTokens } from "@/services/managerApi";
import { signRain, storedPayoutAction } from "@/services/rainDefaults";
import { whenWalletClosed } from "@/components/rain/moneyRain";
import { rememberRemoteTokenIcon } from "@/services/tokenIcons";
import { draftFromSources } from "@/services/listingHelper";
import { findProtonTokenRow } from "@/services/tokenProton";
import type { BackingMark, SanityView } from "@/services/poolSanity";
import { getAccount } from "@/services/rpc";
import { hintForError, txErrorMessage, txIdFromResult } from "@/services/txParse";
import { fmtAge } from "@/services/winnerBoard";

function pick(row: Record<string, unknown> | null | undefined, ...keys: string[]): unknown {
  if (!row) return undefined;
  for (const k of keys) if (row[k] != null) return row[k];
  return undefined;
}

function fmt(n: number, precision = 4): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: precision });
}

export default function Token() {
  const { contract = "", symbol = "" } = useParams<{ contract: string; symbol: string }>();
  const code = contract.trim().toLowerCase();
  const sym = symbol.trim().toUpperCase();
  const core = coreTokenOf(code, sym);
  const program = programFromAccount(code) ?? core?.program ?? null;
  const { actor, isLoggedIn, addWebAuthWallet, transact } = useWallet();

  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [launch, setLaunch] = useState<Record<string, unknown> | null>(null);
  const [stat, setStat] = useState<Record<string, unknown> | null>(null);
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [pools, setPools] = useState<Record<string, unknown>[]>([]);
  const [flexer, setFlexer] = useState<Record<string, unknown> | null>(null);
  const [presale, setPresale] = useState<Record<string, unknown> | null>(null);
  const [drawKind, setDrawKind] = useState(0);
  const [insider, setInsider] = useState<Record<string, unknown> | null>(null);
  const [holderBalRaw, setHolderBalRaw] = useState(0);
  const [poking, setPoking] = useState<string | null>(null);
  const pokeLock = useRef(false);
  const [rainN, setRainN] = useState(1);
  const [pokeMsg, setPokeMsg] = useState<{
    tx?: string;
    err?: string;
    kind?: "rain" | "pullangel" | "pulljackpot";
  }>({});
  const [iconSrc, setIconSrc] = useState("");
  const [about, setAbout] = useState("");
  const [sanityEpoch, setSanityEpoch] = useState(0);
  const [marks, setMarks] = useState<BackingMark[]>([]);
  const [pair, setPair] = useState({ poolId: 0, quoteSymbol: "", quoteContract: "" });
  const [issuerBorn, setIssuerBorn] = useState(0);
  const chatRef = useRef<HTMLDivElement>(null);
  const onMarks = useCallback((next: SanityView | null) => {
    setMarks(next?.marks ?? []);
  }, []);

  const load = useCallback(async (force = false) => {
    if (!code || !sym || !program) return;
    setBusy(true);
    setError("");
    try {
      const [shared, flexers, ins, top] = await Promise.all([
        loadTokenPublic(code, sym, { force }),
        actor && !core
          ? readFlexers(code, sym, 500).catch(() => [] as Record<string, unknown>[])
          : Promise.resolve([] as Record<string, unknown>[]),
        actor && !core
          ? readInsiders(code, sym, 500).catch(() => [] as Record<string, unknown>[])
          : Promise.resolve([] as Record<string, unknown>[]),
        core ? fetchTopSwapPool(sym, code).catch(() => null) : Promise.resolve(null),
      ]);
      const l = shared.launch;
      const s = shared.stat;
      setLaunch(l);
      setStat(s);
      setIssuerBorn(
        Date.parse(String((await getAccount(String(pick(s, "issuer") ?? "")).catch(() => null))?.created ?? "")),
      );
      setSettings(shared.settings);
      setDrawKind(program === "flexforex" ? (await readDraw(code, sym).catch(() => null))?.kind ?? 0 : 0);
      setPools(shared.pools);
      setPresale(shared.presale);
      const other = top ? poolCounterparty(top, sym, code) : undefined;
      setPair({
        poolId: Number(top?.id ?? 0),
        quoteSymbol: String(other?.symbol ?? "").toUpperCase(),
        quoteContract: String(other?.contract ?? ""),
      });
      const owned = actor && core ? await readFlexer(code, sym, actor).catch(() => null) : null;
      setFlexer(owned ?? (actor ? (flexers.find((f) => String(pick(f, "owner")) === actor) ?? null) : null));
      setInsider(actor ? (ins.find((r) => String(pick(r, "account")) === actor) ?? null) : null);
      if (actor) {
        try {
          const { rows } = await readAccounts(code, actor, sym);
          const bal = parseAsset(String(pick(rows[0], "balance") ?? ""));
          if (bal) {
            const [i = "0", f = ""] = bal.amount.replace("-", "").split(".");
            const frac = (f + "0".repeat(bal.precision)).slice(0, bal.precision);
            setHolderBalRaw(Number(bal.precision <= 0 ? i : `${i}${frac}`) || 0);
          } else setHolderBalRaw(0);
        } catch {
          setHolderBalRaw(0);
        }
      } else setHolderBalRaw(0);
      const prec = parseAsset(String(pick(s, "supply") ?? s?.max_supply ?? ""))?.precision ?? 4;
      const [proton, stored] = await Promise.all([
        findProtonTokenRow(code, prec, sym),
        listManagerTokens({ contract: code }).catch(() => []),
      ]);
      const sq = stored.find((row) => row.symbol === sym && row.contract === code);
      const url = proton?.iconurl || sq?.imageUrl || "";
      if (url) rememberRemoteTokenIcon(code, sym, url);
      setIconSrc(url);
      setAbout(draftFromSources({ symbol: sym, proton, stored: sq ?? null }).desc);
    } catch (err) {
      setError(txErrorMessage(err));
    } finally {
      setBusy(false);
      if (force) setSanityEpoch((n) => n + 1);
    }
  }, [actor, code, core, program, sym]);

  useEffect(() => {
    const box = chatRef.current;
    if (!box) return;
    const fit = () => {
      let h = 0;
      box.querySelectorAll<HTMLElement>(".insiders-gif-pop, .insiders-post-gif").forEach((gif) => {
        h = Math.max(h, gif.getBoundingClientRect().height);
      });
      const next = h > 0 ? `${Math.ceil(h + 2)}px` : "";
      if (box.style.minHeight !== next) box.style.minHeight = next;
    };
    fit();
    const watch = new ResizeObserver(fit);
    const added = new MutationObserver(fit);
    watch.observe(box);
    added.observe(box, { childList: true, subtree: true });
    return () => {
      watch.disconnect();
      added.disconnect();
    };
  }, [busy, launch]);

  useEffect(() => {
    setMarks([]);
    setAbout("");
  }, [code, sym]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!program || !sym) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center sm:px-6">
        <h1 className="text-2xl font-black tracking-tight">Unknown token</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Need a flex contract account and symbol code (e.g. /token/for3x/FOO).
        </p>
        <Link to="/leaderboard" className="btn btn-outline btn-sm mt-6">
          Tokens
        </Link>
      </div>
    );
  }

  const meta = flexMeta(program);
  const liquid = coreLiquidOf(code, sym);
  const issuer = String(pick(stat, "issuer") ?? "");
  const isIssuer = Boolean(actor && issuer && actor === issuer);
  const isContractAdmin = Boolean(actor && isFlexContractActor(actor) && actor === code);
  const precision = parseAsset(String(pick(stat, "supply") ?? ""))?.precision ?? 4;
  const quote = pick(launch, "quote") as { quantity?: string; contract?: string } | undefined;
  const quoteSymbol = parseAsset(quote?.quantity ?? "")?.symbol || pair.quoteSymbol;
  const quoteContract = quote?.contract || pair.quoteContract;
  const reflectionPool = assetAmountNumber(String(pick(stat, "reflection_pool") ?? "0"));
  const angelPool = assetAmountNumber(String(pick(stat, "angel_numbers_pool") ?? "0"));
  const jackpotPool = assetAmountNumber(String(pick(stat, "jackpot_pool") ?? "0"));
  const launched = Boolean(core) || Boolean(pick(launch, "launched"));
  const inPresale = Boolean(presale) && !launched && Number(pick(launch, "pure_liquid_alcor_pool_id", "pool_id") ?? 0) > 0;
  const supplyAmt = assetAmountNumber(String(pick(stat, "supply") ?? "0"));
  const maxSupplyAmt = assetAmountNumber(String(pick(stat, "max_supply") ?? "")) || supplyAmt;
  const launchPoolId = Number(pick(launch, "pure_liquid_alcor_pool_id", "pool_id") ?? 0) || pair.poolId;
  const positionId = Number(pick(launch, "position_id") ?? 0);

  const poke = async (kind: "rain" | "checklock" | "pullangel" | "pulljackpot") => {
    if (!actor || pokeLock.current) return;
    pokeLock.current = true;
    setPoking(kind);
    setPokeMsg({});
    try {
      const action =
        kind === "rain"
          ? core
            ? { account: code, name: core.rainAction, data: {} }
            : await storedPayoutAction(code, sym, actor, meta.payoutSigner)
          : kind === "checklock"
            ? checklockAction(code, sym)
            : kind === "pullangel"
              ? drawKind === 1
                ? finishdrawAction(code, sym)
                : pullangelAction(code, sym)
              : drawKind === 2
                ? finishdrawAction(code, sym)
                : pulljackpotAction(code, sym);
      const res = await signRain(transact, action, kind === "rain" ? rainN : 1);
      setPokeMsg({
        tx: txIdFromResult(res) || "ok",
        ...(kind === "checklock" ? {} : { kind }),
      });
      await whenWalletClosed();
      void load(true);
    } catch (err) {
      const msg = txErrorMessage(err);
      const hint = hintForError(msg);
      setPokeMsg({ err: hint ? `${msg} - ${hint}` : msg });
    } finally {
      await whenWalletClosed();
      pokeLock.current = false;
      setPoking(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            <Link to="/portfolio" className="link">
              My Bags
            </Link>
            {" · "}
            <Link to="/leaderboard" className="link">
              Tokens
            </Link>
            {" · "}
            <Link to="/events" className="link">
              Events
            </Link>
          </p>
          <div className="[&:has(details[open])>p]:block">
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <TokenIcon contract={code} symbol={sym} src={iconSrc} size={48} />
            <h1 className="font-mono text-3xl font-black tracking-tight">${sym}</h1>
            <span className="inline-flex items-center gap-0.5">
              <ProgramDots program={program} />
              <span className="inline-flex items-center gap-1" style={{ height: 28 }}>
                {liquid?.bare ? (
                  <TokenIcon contract={code} symbol={sym} size={28} />
                ) : liquid && liquid.quotes.length ? (
                  <BackingMarks
                    size={28}
                    marks={(marks.length
                      ? marks.map((mark) => ({
                          symbol: mark.symbol,
                          contract: mark.contract,
                          href:
                            mark.positionId > 0
                              ? `https://alcor.exchange/v/xpr/swap/positions/${mark.positionId}`
                              : undefined,
                          title: mark.symbol,
                        }))
                      : liquid.quotes.map((row) => ({ symbol: row.symbol, contract: row.contract, title: row.symbol }))
                    ).filter((mark) => sym !== "EASY" || mark.contract !== WRAP_ALCOR)}
                  />
                ) : quoteSymbol ? (
                  <TokenIcon contract={quoteContract} symbol={quoteSymbol} size={28} />
                ) : null}
                <span className="inline-flex items-center gap-1" style={{ height: 28 * 0.62 }}>
                  {hasAngelChannels(program) ? (
                    <span
                      key={pokeMsg.kind === "pullangel" ? pokeMsg.tx : "angel"}
                      className="payout"
                      data-kind="angel"
                      data-paid={pokeMsg.tx && pokeMsg.kind === "pullangel" ? "1" : undefined}
                      tabIndex={0}
                      role="img"
                      aria-label="Angel"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6.4 3.8c1-.8 2.5-.8 3.5 0" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                        <circle cx="8.2" cy="6.7" r="2" fill="currentColor" />
                        <path d="M8.2 8.9 4.8 17.8h6.8L8.2 8.9z" fill="currentColor" />
                        <path d="M5.8 11c-2.2.1-2.8 2.4-1.2 3.3.7-1.1 1.4-2 1.2-3.3z" fill="currentColor" />
                        <path className="horn" d="M11.2 11.6c2.4-.2 4.6-.9 6.1-1.8.55 1.05.55 2.15 0 3.2-1.5-.9-3.7-1.6-6.1-1.8z" fill="currentColor" />
                      </svg>
                    </span>
                  ) : null}
                  {hasAngelChannels(program) ? (
                    <span
                      key={pokeMsg.kind === "pulljackpot" ? pokeMsg.tx : "jackpot"}
                      className="payout"
                      data-kind="jackpot"
                      data-paid={pokeMsg.tx && pokeMsg.kind === "pulljackpot" ? "1" : undefined}
                      tabIndex={0}
                      role="img"
                      aria-label="Jackpot"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path className="spark" fill="currentColor" d="m12 2.8 2.1 6.2 6.5.5-5 4.1 1.6 6.4L12 16.6 6.8 20l1.6-6.4-5-4.1 6.5-.5z" />
                      </svg>
                    </span>
                  ) : null}
                  <span
                    key={pokeMsg.kind === "rain" ? pokeMsg.tx : "rain"}
                    className="payout"
                    data-kind="rain"
                    data-paid={pokeMsg.tx && pokeMsg.kind === "rain" ? "1" : undefined}
                    tabIndex={0}
                    role="img"
                    aria-label={`Pending rain ${fmt(reflectionPool, precision)}`}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path className="extra" fill="currentColor" d="M6.2 5.2c0 1.7-1.15 2.6-1.15 3.8a1.15 1.15 0 0 0 2.3 0C7.35 7.8 6.2 6.9 6.2 5.2z" />
                      <path fill="currentColor" d="M12 3.2c0 4.6-3.7 6.6-3.7 10.1a3.7 3.7 0 0 0 7.4 0C15.7 9.8 12 7.8 12 3.2z" />
                      <path className="extra" fill="currentColor" d="M18.4 6c0 1.6-1.05 2.4-1.05 3.5a1.05 1.05 0 0 0 2.1 0c0-1.1-1.05-1.9-1.05-3.5z" />
                    </svg>
                    <span className="rain-amt">
                      <DecimalText text={fmt(reflectionPool, precision)} />
                    </span>
                  </span>
                </span>
              </span>
            </span>
            <span className="inline-flex items-center gap-2">
            {isLoggedIn && actor ? (
              <button
                type="button"
                className="btn-rain btn-sm relative"
                disabled={poking != null || !launched}
                onClick={() => void poke("rain")}
              >
                {poking === "rain" ? "Signing…" : "Make it rain"}
                <span className="rain-amt">
                  <DecimalText text={fmt(reflectionPool, precision)} />
                </span>
              </button>
            ) : (
              <button type="button" className="btn-rain btn-sm relative" onClick={() => void addWebAuthWallet()}>
                Make it rain
                <span className="rain-amt">
                  <DecimalText text={fmt(reflectionPool, precision)} />
                </span>
              </button>
            )}
            <RainTimes n={rainN} disabled={poking != null} onBump={() => setRainN((n) => (n % 10) + 1)} />
            <details className="inline-flex">
              <summary className="btn btn-outline btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden [&::marker]:content-none">
                Info
              </summary>
            </details>
            </span>
            {pokeMsg.tx ? <TxLink tx={pokeMsg.tx} prefix="tx " /> : null}
          </div>
          <p className="mt-2 hidden max-w-xl whitespace-pre-wrap break-words text-sm text-muted-foreground">
            {about.trim() || (busy ? "Loading…" : "No description yet.")}
          </p>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {"@ "}
            <a href={explorerAccount(code)} target="_blank" rel="noopener noreferrer" className="link font-mono">
              {code}
            </a>
            {issuer ? (
              <>
                {" · issuer "}
                <a href={explorerAccount(issuer)} target="_blank" rel="noopener noreferrer" className="link font-mono">
                  {issuer}
                </a>
                {issuerBorn > 0 ? (
                  <span
                    className="ml-1 align-baseline font-mono leading-none"
                    style={{ fontSize: "0.62em", color: "rgb(255 255 255 / 0.38)" }}
                  >
                    {fmtAge(issuerBorn)}
                  </span>
                ) : null}
              </>
            ) : null}
          </p>
          <TokenTitleStats
            poolId={launchPoolId}
            contract={code}
            symbol={sym}
            quoteContract={quoteContract}
            quoteSymbol={quoteSymbol}
            supply={supplyAmt}
          />
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void load(true)}>
          {busy ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {error ? <p className="mt-6 rounded-lg bg-destructive/10 p-4 text-sm text-destructive">{error}</p> : null}

      {busy && !stat ? (
        <TokenPageSkeleton />
      ) : (
        <>
      <div className="mt-6 flex flex-wrap gap-2">
        <span className={launched ? "chip-success" : inPresale ? "chip-primary" : "chip-muted"}>
          {launched ? "launched" : inPresale ? "insiders" : "wizard in progress"}
        </span>
        {!liquid && quoteSymbol ? <span className="chip-muted">quote {quoteSymbol}</span> : null}
        {liquid && !liquid.bare && liquid.quotes.length === 1 ? (
          <span className="chip-muted">backing {liquid.quotes[0].symbol}</span>
        ) : null}
        {Boolean(pick(launch, "swap_underlying_default")) && quoteSymbol ? (
          <span className="chip-muted">→ {quoteSymbol} default</span>
        ) : null}
        <span className="chip-muted">pool <DecimalText text={fmt(reflectionPool, precision)} /></span>
        {hasAngelChannels(program) ? (
          <>
            <span className={angelPool > 0 ? "chip-primary" : "chip-muted"}>
              angel <DecimalText text={fmt(angelPool, precision)} />
            </span>
            <span className={jackpotPool > 0 ? "chip-primary" : "chip-muted"}>
              jackpot <DecimalText text={fmt(jackpotPool, precision)} />
            </span>
          </>
        ) : null}
        {Boolean(pick(settings, "dist_locked")) ? <span className="chip-muted">dist locked</span> : null}
      </div>

      {!launch && !core && !busy ? (
        <p className="mt-6 text-sm text-muted-foreground">No launches row for this symbol on {code}.</p>
      ) : (
        <div className="mt-6 grid items-start gap-4 md:grid-cols-3">
          <div className="min-w-0 md:col-span-2">
            <iframe
              title={`${sym} Alcor analytics`}
              src={`https://alcor.exchange/embed/token/xpr/${encodeURIComponent(alcorTokenId(sym, code))}`}
              className="h-[100dvh] max-h-[100dvh] w-full border border-border bg-background"
              allow="clipboard-write"
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {isLoggedIn && actor ? (
                <>
                  {core ? null : (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={poking != null}
                    onClick={() => void poke("checklock")}
                  >
                    {poking === "checklock" ? "Signing…" : "Check lock"}
                  </button>
                  )}
                  {hasAngelChannels(program) ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={poking != null || (angelPool <= 0 && drawKind !== 1)}
                        onClick={() => void poke("pullangel")}
                      >
                        {poking === "pullangel" ? "Signing…" : drawKind === 1 ? "Pay angels" : "Pull angel"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={poking != null || (jackpotPool <= 0 && drawKind !== 2)}
                        onClick={() => void poke("pulljackpot")}
                      >
                        {poking === "pulljackpot" ? "Signing…" : drawKind === 2 ? "Pay jackpot" : "Pull jackpot"}
                      </button>
                    </>
                  ) : null}
                </>
              ) : (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void addWebAuthWallet()}>
                  Connect to manage your bags
                </button>
              )}
              {pokeMsg.tx ? <TxLink tx={pokeMsg.tx} prefix="tx " /> : null}
              {pokeMsg.err ? <span className="text-xs text-destructive">{pokeMsg.err}</span> : null}
            </div>
          </div>
          <div ref={chatRef} className="token-chat max-h-[100dvh] overflow-y-auto border border-border bg-background/40 p-3 md:col-span-1">
            <ClubFeed contract={code} symbol={sym} poolId={launchPoolId} initialRange="all" />
            <WeekTopPost />
          </div>
        </div>
      )}

      {presale && !launched ? (
        <PresalePanel
          contract={code}
          symbol={sym}
          precision={precision}
          actor={actor}
          isIssuer={isIssuer || isContractAdmin}
          isLoggedIn={isLoggedIn}
          busy={busy || poking != null}
          launch={launch}
          stat={stat}
          presale={presale}
          insider={insider}
          quoteSymbol={quoteSymbol}
          quoteContract={quoteContract}
          holderBalanceRaw={holderBalRaw}
          onConnect={() => void addWebAuthWallet()}
          transact={transact}
          onDone={() => void load(true)}
        />
      ) : null}

      {presale && !launched && launch ? (
        <SanitySection
          contract={code}
          symbol={sym}
          quoteContract={quoteContract}
          quoteSymbol={quoteSymbol}
          poolId={launchPoolId}
          positionId={positionId}
          tickLower={Number(pick(launch, "tick_lower") ?? 0)}
          tickUpper={Number(pick(launch, "tick_upper") ?? 0)}
          sqrtStart={String(pick(launch, "sqrt_price_x64") ?? "0")}
          maxSupply={maxSupplyAmt}
          tokenPrecision={precision}
          reloadKey={sanityEpoch}
          part="roster"
        />
      ) : null}

      {launch || core ? (
        <SanitySection
          contract={code}
          symbol={sym}
          quoteContract={quoteContract}
          quoteSymbol={quoteSymbol}
          poolId={launchPoolId}
          positionId={positionId}
          tickLower={Number(pick(launch, "tick_lower") ?? 0)}
          tickUpper={Number(pick(launch, "tick_upper") ?? 0)}
          sqrtStart={String(pick(launch, "sqrt_price_x64") ?? "0")}
          maxSupply={maxSupplyAmt}
          tokenPrecision={precision}
          reloadKey={sanityEpoch}
          part={presale && !launched ? "stats" : "all"}
          onReady={core ? onMarks : undefined}
        />
      ) : null}

      {isLoggedIn && actor && (isIssuer || isContractAdmin) ? (
        <div className="mt-6">
          <TokenListingCard
            contract={code}
            symbol={sym}
            precision={precision}
            actor={actor}
            transact={transact}
          />
        </div>
      ) : null}

      {isLoggedIn && actor && !core ? (
        <div className="mt-6">
          <HolderPrefs
            program={program}
            contract={code}
            symbol={sym}
            precision={precision}
            actor={actor}
            flexer={flexer}
            settings={settings}
            pools={pools}
            swapUnderlyingDefault={Boolean(pick(launch, "swap_underlying_default"))}
            quoteSymbol={quoteSymbol}
            busy={busy || poking != null}
            transact={transact}
            onDone={() => void load(true)}
          />
        </div>
      ) : null}

      {isLoggedIn && actor && isIssuer && !core ? (
        <div className="mt-6 max-w-3xl">
          <IssuerTools
            program={program}
            contract={code}
            symbol={sym}
            precision={precision}
            actor={actor ?? ""}
            settings={settings}
            launch={launch}
            pools={pools}
            busy={busy || poking != null}
            transact={transact}
            onDone={() => void load(true)}
          />
        </div>
      ) : null}
        </>
      )}
    </div>
  );
}
