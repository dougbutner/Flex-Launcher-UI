import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Field, StatusIcon, TxLink } from "@/components/launch/ui";
import { AirdropPanel } from "@/components/manager/AirdropPanel";
import { HolderTaxPanel } from "@/components/manager/HolderTaxPanel";
import { ManagerPresale } from "@/components/manager/ManagerPresale";
import { PoolLauncher, type PoolToken } from "@/components/manager/PoolLauncher";
import { WinnerTextLink } from "@/components/winners/WinnerTextLink";
import { RainDefaultsFields } from "@/components/launch/RainDefaultsFields";
import { TaxBucketsForm } from "@/components/launch/TaxBucketsForm";
import { TokenIcon } from "@/components/TokenIcon";
import { TokenListingCard } from "@/components/token/TokenListingCard";
import { flexMeta, hasAngelChannels, isFlexContractActor } from "@/config/launch";
import { useWallet } from "@/hooks/useWallet";
import { MANAGER_RESUME_KEY, writeLaunchDraft } from "@/hooks/useLaunchDraft";
import { listIssuerTokens } from "@/services/issuerTokens";
import { pinLogoFile } from "@/services/ipfsPin";
import { listManagerTokens, upsertManagerToken } from "@/services/managerApi";
import { ipfsCid, storeLogoFile } from "@/services/tokenIcons";
import { validateTokenLogo } from "@/services/tokenLogo";
import { draftFromManager } from "@/services/managerDraft";
import {
  applyManagerMeta,
  LAUNCH_STEP_IDS,
  LAUNCH_STEPS,
  managerHasStarted,
  managerTokenKey,
  mergeManagerViews,
  sanitizeManagerMeta,
  type ManagerMetaPatch,
  type ManagerToken,
  type ManagerView,
} from "@/services/managerStore";
import { formatSupplyCommas, parseAsset } from "@/services/assets";
import { readSettings } from "@/services/flexTables";
import { payoutAction, ratiosAction, setdistAction, setfeesAction, setminAction, goliveAction, type ChainAction } from "@/services/launchActions";
import { rainFromRow, signRain, type RainDefaults } from "@/services/rainDefaults";
import { whenWalletClosed } from "@/components/rain/moneyRain";
import { hasProjectTax, taxAdjustValid, taxFromSettings, taxSavePlan, type TaxDraft } from "@/services/taxRates";
import { hintForError, txErrorMessage, txIdFromResult } from "@/services/txParse";
import { TOKEN_PROTON_TNAME_MAX } from "@/services/tokenProton";
import { FormPanelSkeleton, ManagerSkeleton } from "@/components/ui/PageSkeletons";
import { RainTimes } from "@/components/rain/RainTimes";

function formatManagerSupply(raw: string): string {
  const parsed = parseAsset(raw);
  if (parsed) return `${formatSupplyCommas(parsed.amount)} ${parsed.symbol}`;
  return formatSupplyCommas(raw);
}

export default function Manager() {
  const { actor, isLoggedIn, addWebAuthWallet, transact } = useWallet();
  const navigate = useNavigate();
  const [views, setViews] = useState<ManagerView[] | null>(null);
  const [selected, setSelected] = useState("");
  const [meta, setMeta] = useState<ManagerMetaPatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saveMsg, setSaveMsg] = useState("");
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [tax, setTax] = useState<TaxDraft | null>(null);
  const [taxBusy, setTaxBusy] = useState(false);
  const [taxMsg, setTaxMsg] = useState("");
  const [taxTx, setTaxTx] = useState<{ label: string; id: string } | null>(null);
  const [raining, setRaining] = useState(false);
  const rainLock = useRef(false);
  const [rainN, setRainN] = useState(1);
  const [rainMsg, setRainMsg] = useState("");
  const [rainTx, setRainTx] = useState("");
  const [rain, setRain] = useState<RainDefaults>({ rainMinHold: 0, rainMinPool: 0 });
  const [rainSaving, setRainSaving] = useState(false);
  const [rainSaveMsg, setRainSaveMsg] = useState("");
  const [dist, setDist] = useState({ winners: "0", minHold: "0", cooldown: "0", keeperMin: "0", reflectMin: "0" });
  const [tool, setTool] = useState<"meta" | "tax" | "airdrop" | "presale" | "pools">("meta");

  const load = useCallback(async () => {
    if (!actor) return;
    setBusy(true);
    setError("");
    try {
      let stored: ManagerToken[] = [];
      try {
        stored = await listManagerTokens({ issuer: actor });
      } catch {
        stored = [];
      }
      const chain = await listIssuerTokens(actor).catch(() => []);
      const next = mergeManagerViews(chain, stored);
      setViews(next);
      setSelected((cur) => {
        if (cur && next.some((v) => managerTokenKey(v.token.contract, v.token.symbol) === cur)) return cur;
        return next[0] ? managerTokenKey(next[0].token.contract, next[0].token.symbol) : "";
      });
    } catch (err) {
      setError(txErrorMessage(err));
      setViews([]);
    } finally {
      setBusy(false);
    }
  }, [actor]);

  useEffect(() => {
    if (isLoggedIn && actor) void load();
    else {
      setViews(null);
      setSelected("");
      setMeta(null);
    }
  }, [isLoggedIn, actor, load]);

  const view = views?.find((v) => managerTokenKey(v.token.contract, v.token.symbol) === selected) ?? null;
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const early = (view?.chain?.launchTime ?? 0) > now;

  useEffect(() => {
    if (!view) {
      setMeta(null);
      setSettings(null);
      setTax(null);
      setTaxMsg("");
      return;
    }
    setMeta({
      name: view.token.name || view.token.symbol,
      description: view.token.description,
      website: view.token.website,
      twitter: view.token.twitter,
      telegram: view.token.telegram,
      farcaster: view.token.farcaster,
      imageUrl: view.token.imageUrl,
    });
    setSaveMsg("");
    setTaxMsg("");
    setTaxTx(null);
    setRainMsg("");
    setRainTx("");
    setRain(rainFromRow(view.token));
    setRainSaveMsg("");
    let cancelled = false;
    void readSettings(view.token.contract, view.token.symbol)
      .then((row) => {
        if (cancelled) return;
        setSettings(row);
        setTax(taxFromSettings(view.token.program, row));
        const raw = (k: string) => String(Math.max(0, Math.floor(Number(row?.[k]) || 0)));
        setDist({
          winners: raw("jackpot_winners"),
          minHold: raw("jackpot_min_hold"),
          cooldown: raw("angel_numbers_cooldown"),
          keeperMin: raw("keeper_min"),
          reflectMin: raw("reflect_min"),
        });
      })
      .catch(() => {
        if (cancelled) return;
        setSettings(null);
        setTax(null);
      });
    return () => {
      cancelled = true;
    };
  }, [view?.token.contract, view?.token.symbol, view?.token.updatedAt, view?.token.program]);

  const saveFees = async () => {
    if (!view || !tax || !settings || !actor) return;
    const chain = taxFromSettings(view.token.program, settings);
    const err = taxAdjustValid(tax, view.token.program, chain);
    if (err) {
      setTaxTx(null);
      setTaxMsg(err);
      return;
    }
    const plan = taxSavePlan(tax, view.token.program, chain, actor);
    if (!plan.fees && !plan.channels) {
      setTaxTx(null);
      setTaxMsg("No tax changes to sign.");
      return;
    }
    const actions: ChainAction[] = [];
    if (plan.fees) {
      actions.push(
        setfeesAction(
          view.token.contract,
          view.token.precision,
          view.token.symbol,
          {
            reflectionRate: tax.reflectionRate,
            burnRate: tax.burnRate,
            projectRate: tax.projectRate,
            projectAccount: tax.projectAccount,
          },
          hasProjectTax(view.token.program),
          actor
        )
      );
    }
    if (plan.channels) {
      actions.push(ratiosAction(view.token.contract, view.token.symbol, tax.angelNumbersBps, tax.jackpotBps));
    }
    setTaxBusy(true);
    setTaxMsg("");
    setTaxTx(null);
    try {
      const res = await transact(actions);
      const tx = txIdFromResult(res) || "ok";
      setTaxMsg("");
      setTaxTx({ label: plan.channels && plan.fees ? "Saved tax and channels" : plan.channels ? "Saved channels" : "Saved tax", id: tx });
      const row = await readSettings(view.token.contract, view.token.symbol);
      setSettings(row);
      setTax(taxFromSettings(view.token.program, row));
      const saved = await upsertManagerToken({
        ...view.token,
        reflectionRate: tax.reflectionRate,
        burnRate: tax.burnRate,
        projectRate: tax.projectRate,
        projectAccount: tax.projectAccount,
        feesTx: tx,
        updatedAt: Date.now(),
      }).catch(() => null);
      if (saved) {
        setViews((prev) =>
          (prev ?? []).map((v) =>
            managerTokenKey(v.token.contract, v.token.symbol) === managerTokenKey(saved.contract, saved.symbol)
              ? { ...v, token: { ...v.token, ...saved } }
              : v
          )
        );
      }
    } catch (err) {
      const text = txErrorMessage(err);
      const hint = hintForError(text);
      setTaxMsg(hint ? `${text} - ${hint}` : text);
    } finally {
      setTaxBusy(false);
    }
  };

  const saveDist = async () => {
    if (!view || !tax || !settings || !actor) return;
    const winners = Number(dist.winners) || 0;
    const cooldown = Number(dist.cooldown) || 0;
    if (tax.jackpotBps > 0 && !(winners > 0)) {
      setTaxTx(null);
      setTaxMsg("⟁ jackpot needs winners > 0");
      return;
    }
    if (tax.angelNumbersBps > 0 && !(cooldown > 0)) {
      setTaxTx(null);
      setTaxMsg("⟁ angel numbers needs cooldown");
      return;
    }
    setTaxBusy(true);
    setTaxMsg("");
    setTaxTx(null);
    try {
      const res = await transact([
        setdistAction(view.token.contract, view.token.symbol, {
          angelNumbersBps: tax.angelNumbersBps,
          jackpotBps: tax.jackpotBps,
          jackpotWinners: winners,
          jackpotMinHold: Number(dist.minHold) || 0,
          angelNumbersCooldown: cooldown,
          keeperMin: Number(dist.keeperMin) || 0,
          reflectMin: Number(dist.reflectMin) || 0,
        }),
      ]);
      const tx = txIdFromResult(res) || "ok";
      setTaxTx({ label: "Saved distribution setup", id: tx });
      const row = await readSettings(view.token.contract, view.token.symbol);
      setSettings(row);
    } catch (err) {
      const text = txErrorMessage(err);
      const hint = hintForError(text);
      setTaxMsg(hint ? `${text} - ${hint}` : text);
    } finally {
      setTaxBusy(false);
    }
  };

  const saveMin = async () => {
    if (!view || !actor) return;
    setTaxBusy(true);
    setTaxMsg("");
    setTaxTx(null);
    try {
      const res = await transact([setminAction(view.token.contract, view.token.symbol, Number(dist.reflectMin) || 0)]);
      const tx = txIdFromResult(res) || "ok";
      setTaxTx({ label: "Saved reflection floor", id: tx });
      const row = await readSettings(view.token.contract, view.token.symbol);
      setSettings(row);
    } catch (err) {
      const text = txErrorMessage(err);
      const hint = hintForError(text);
      setTaxMsg(hint ? `${text} - ${hint}` : text);
    } finally {
      setTaxBusy(false);
    }
  };

  const onLogo = async (file?: File) => {
    if (!file || !view || !meta || !actor || ipfsCid(meta.imageUrl)) return;
    const problem = await validateTokenLogo(file);
    if (problem) {
      setSaveMsg(problem);
      return;
    }
    try {
      const pinned = await pinLogoFile(file);
      const next = { ...meta, imageUrl: pinned.url };
      setMeta(next);
      void storeLogoFile(view.token.contract, view.token.symbol, pinned.cid, file);
      const clean = sanitizeManagerMeta(next);
      if (typeof clean === "string") return;
      const saved = await upsertManagerToken(applyManagerMeta(view.token, clean));
      setViews((prev) =>
        (prev ?? []).map((v) =>
          managerTokenKey(v.token.contract, v.token.symbol) === managerTokenKey(saved.contract, saved.symbol)
            ? { ...v, token: { ...v.token, ...saved } }
            : v
        )
      );
    } catch {
      /* quiet */
    }
  };

  const save = async () => {
    if (!view || !meta || !actor) return;
    const clean = sanitizeManagerMeta(meta);
    if (typeof clean === "string") {
      setSaveMsg(clean);
      return;
    }
    setSaving(true);
    setSaveMsg("");
    try {
      const saved = await upsertManagerToken(applyManagerMeta(view.token, clean));
      setViews((prev) =>
        (prev ?? []).map((v) =>
          managerTokenKey(v.token.contract, v.token.symbol) === managerTokenKey(saved.contract, saved.symbol)
            ? { ...v, token: { ...v.token, ...saved } }
            : v
        )
      );
      setSaveMsg("Saved in this app. Use Wallet and Alcor listing below to request the logo and copy the Alcor prompt.");
    } catch (err) {
      setSaveMsg(txErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const saveRainDefaults = async () => {
    if (!view) return;
    setRainSaving(true);
    setRainSaveMsg("");
    try {
      const saved = await upsertManagerToken({
        ...view.token,
        rainMinHold: rain.rainMinHold,
        rainMinPool: rain.rainMinPool,
        updatedAt: Date.now(),
      });
      setViews((prev) =>
        (prev ?? []).map((v) =>
          managerTokenKey(v.token.contract, v.token.symbol) === managerTokenKey(saved.contract, saved.symbol)
            ? { ...v, token: { ...v.token, ...saved } }
            : v
        )
      );
      setRainSaveMsg("Saved. Make it rain in this app uses these floors.");
    } catch (err) {
      setRainSaveMsg(txErrorMessage(err));
    } finally {
      setRainSaving(false);
    }
  };

  const makeItRain = async () => {
    if (!view || !actor || view.inProgress || rainLock.current) return;
    rainLock.current = true;
    setRaining(true);
    setRainMsg("");
    setRainTx("");
    try {
      const res = await signRain(
        transact,
        payoutAction(
          view.token.contract,
          view.token.symbol,
          actor,
          flexMeta(view.token.program).payoutSigner,
          rain
        ),
        rainN
      );
      setRainTx(txIdFromResult(res) || "ok");
      await whenWalletClosed();
    } catch (err) {
      const text = txErrorMessage(err);
      const hint = hintForError(text);
      setRainMsg(hint ? `${text} - ${hint}` : text);
    } finally {
      await whenWalletClosed();
      rainLock.current = false;
      setRaining(false);
    }
  };

  const continueLaunch = () => {
    if (!view) return;
    writeLaunchDraft(draftFromManager(view.token));
    try {
      sessionStorage.setItem(MANAGER_RESUME_KEY, "1");
    } catch {
      /* ignore */
    }
    navigate("/launch");
  };

  const issued = useMemo(
    () => (views ?? []).map((v) => ({ contract: v.token.contract, symbol: v.token.symbol, precision: v.token.precision })),
    [views]
  );
  const poolTokens = useMemo(() => {
    if (!actor) return [] as PoolToken[];
    return (views ?? []).flatMap((v) => {
      const issuer = (v.chain?.issuer || v.token.issuer || "").toLowerCase();
      if (issuer !== actor && v.token.contract !== actor) return [];
      if (!v.token.symbol || !v.token.precision) return [];
      const row: PoolToken = {
        contract: v.token.contract,
        symbol: v.token.symbol,
        precision: v.token.precision,
        issuer: issuer || actor,
        launched: Boolean(v.chain?.launched),
      };
      return [row];
    });
  }, [views, actor]);
  const poolsOn = Boolean(actor && (isFlexContractActor(actor) || poolTokens.length > 0));
  const poolsTitle = poolsOn
    ? undefined
    : !actor
      ? "Connect the token issuer or the token contract."
      : views == null
        ? "Checking this account."
        : "Opens for the token issuer or the token contract.";

  const checking = Boolean(isLoggedIn && actor && views == null);
  const started = Boolean(isLoggedIn && actor && views != null && managerHasStarted(views));
  const toolTitle = started ? undefined : checking ? "Checking this account." : "Opens after this account creates a token.";

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <h1 className="text-3xl font-black tracking-tight">Dev Tools</h1>
        <WinnerTextLink label="Metadata" active={started && tool === "meta"} disabled={!started} title={toolTitle} onClick={() => setTool("meta")} />
        <WinnerTextLink label="Adjust Tax" active={started && tool === "tax"} disabled={!started} title={toolTitle} onClick={() => setTool("tax")} />
        <WinnerTextLink label="Airdrop" active={tool === "airdrop"} onClick={() => setTool("airdrop")} />
        <WinnerTextLink label="Presale" active={started && tool === "presale"} disabled={!started} title={toolTitle} onClick={() => setTool("presale")} />
        <WinnerTextLink label="Pools" active={poolsOn && tool === "pools"} disabled={!poolsOn} title={poolsTitle} onClick={() => setTool("pools")} />
      </div>

      {tool === "airdrop" ? (
        <>
          {isLoggedIn && actor ? (
            <button
              type="button"
              className="mt-3 text-left text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
              disabled={busy}
              onClick={() => void load()}
            >
              {busy ? "Loading…" : "Refresh"}
            </button>
          ) : null}
          {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
          <AirdropPanel actor={actor || ""} issued={issued} transact={transact} onConnect={() => void addWebAuthWallet()} />
        </>
      ) : !isLoggedIn || !actor ? (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            Connect the issuer account that already signed create. Metadata, tax, and presale stay inactive until that account has a token. Pools opens for that issuer, or for the token contract.
          </p>
          <button type="button" className="btn btn-primary mt-6" onClick={() => void addWebAuthWallet()}>
            Connect Wallet
          </button>
        </>
      ) : (
      <>
      <button
        type="button"
        className="mt-3 text-left text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        disabled={busy}
        onClick={() => void load()}
      >
        {busy ? "Loading…" : "Refresh"}
      </button>

      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}

      {tool === "pools" ? (
        poolsOn ? (
          <PoolLauncher actor={actor} tokens={poolTokens} focus={selected} transact={transact} />
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Opens for the token issuer or the token contract.</p>
        )
      ) : views == null ? (
        <ManagerSkeleton />
      ) : !started ? (
        <div className="card mt-2 p-6">
          <p className="text-sm text-muted-foreground">
            Token links turn on after your first on-chain create. Start on the Launch page, then come back from any device
            with this account.
          </p>
          <Link to="/launch" className="btn btn-primary mt-4 inline-flex">
            Go to Launch
          </Link>
        </div>
      ) : tool === "presale" && view ? (
        <section className="card mt-2 space-y-5 p-6">
          <div>
            <p className="font-mono text-lg font-bold">${view.token.symbol}</p>
            <p className="text-xs text-muted-foreground">
              {view.token.contract}
            </p>
          </div>
          {views.length > 1 ? (
            <ul className="space-y-2">
              {views.map((v) => {
                const key = managerTokenKey(v.token.contract, v.token.symbol);
                const on = key === selected;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => setSelected(key)}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left ${
                        on ? "border-primary bg-primary/10" : "border-border bg-background/40 hover:border-primary/40"
                      }`}
                    >
                      <TokenIcon contract={v.token.contract} symbol={v.token.symbol} src={v.token.imageUrl} size={36} rounded="xl" />
                      <span className="min-w-0 flex-1 font-mono text-sm font-bold">
                        {v.token.symbol} <span className="text-muted-foreground">@ {v.token.contract}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <ManagerPresale contract={view.token.contract} symbol={view.token.symbol} actor={actor} transact={transact} />
        </section>
      ) : (
        <>
          {views.length > 1 ? (
            <ul className="mt-2 space-y-2">
              {views.map((v) => {
                const key = managerTokenKey(v.token.contract, v.token.symbol);
                const on = key === selected;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => setSelected(key)}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left ${
                        on ? "border-primary bg-primary/10" : "border-border bg-background/40 hover:border-primary/40"
                      }`}
                    >
                      <TokenIcon contract={v.token.contract} symbol={v.token.symbol} src={v.token.imageUrl} size={36} rounded="xl" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-mono text-sm font-bold">
                          {v.token.name || v.token.symbol}{" "}
                          <span className="text-muted-foreground">${v.token.symbol}</span>
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {v.token.contract} ·{" "}
                          {v.chain && !v.chain.launched && v.chain.poolId
                            ? "insiders"
                            : v.inProgress
                              ? v.next.label
                              : "live"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {view && meta ? (
            <section className={`card space-y-5 p-6 ${views.length > 1 ? "mt-6" : "mt-2"}`}>
              <div className="flex items-start gap-4">
                <TokenIcon contract={view.token.contract} symbol={view.token.symbol} src={meta.imageUrl} size={64} rounded="xl" />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-lg font-bold">${view.token.symbol}</p>
                    {!view.inProgress ? (
                      <>
                        <button
                          type="button"
                          className="btn-rain btn-sm"
                          disabled={raining || busy}
                          onClick={() => void makeItRain()}
                        >
                          {raining ? "Signing…" : "Make it rain"}
                        </button>
                        <RainTimes n={rainN} disabled={raining || busy} onBump={() => setRainN((n) => (n % 10) + 1)} />
                      </>
                    ) : null}
                  </div>
                  {rainTx ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Make it rain · <TxLink tx={rainTx} />
                    </p>
                  ) : rainMsg ? (
                    <p className="mt-1 text-xs text-muted-foreground">{rainMsg}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {view.token.precision} decimals · {view.token.contract}
                    {view.token.maxSupply ? ` · max ${formatManagerSupply(view.token.maxSupply)}` : ""}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">Ticker, precision, and contract stay as they were created.</p>
                </div>
              </div>

              {tool === "meta" ? (
              <>
              <Field label="Display name" hint={`Max ${TOKEN_PROTON_TNAME_MAX} characters (token.proton).`}>
                <input
                  className="input"
                  maxLength={TOKEN_PROTON_TNAME_MAX}
                  value={meta.name}
                  onChange={(e) => setMeta({ ...meta, name: e.target.value.slice(0, TOKEN_PROTON_TNAME_MAX) })}
                />
              </Field>
              <Field label="Description">
                <textarea
                  className="input min-h-[88px] resize-y"
                  value={meta.description}
                  onChange={(e) => setMeta({ ...meta, description: e.target.value })}
                />
              </Field>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Website">
                  <input
                    className="input"
                    placeholder="https://"
                    value={meta.website}
                    onChange={(e) => setMeta({ ...meta, website: e.target.value })}
                  />
                </Field>
                <Field label="X / Twitter">
                  <input className="input" value={meta.twitter} onChange={(e) => setMeta({ ...meta, twitter: e.target.value })} />
                </Field>
                <Field label="Telegram">
                  <input
                    className="input"
                    placeholder="t.me/channel"
                    value={meta.telegram}
                    onChange={(e) => setMeta({ ...meta, telegram: e.target.value })}
                  />
                </Field>
                <Field label="Farcaster">
                  <input className="input" value={meta.farcaster} onChange={(e) => setMeta({ ...meta, farcaster: e.target.value })} />
                </Field>
              </div>
              <Field label="Logo" hint="Square PNG or SVG, or paste an image link.">
                {ipfsCid(meta.imageUrl) ? null : (
                  <label className="btn btn-outline btn-sm mb-2 inline-flex cursor-pointer">
                    Upload logo
                    <input
                      type="file"
                      accept="image/png,image/svg+xml"
                      className="sr-only"
                      onChange={(e) => void onLogo(e.target.files?.[0])}
                    />
                  </label>
                )}
                <input
                  className="input font-mono text-xs"
                  placeholder="https://"
                  value={meta.imageUrl}
                  onChange={(e) => setMeta({ ...meta, imageUrl: e.target.value })}
                />
              </Field>

              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void save()}>
                  {saving ? "Saving…" : "Save metadata"}
                </button>
                {view.inProgress ? (
                  <button type="button" className="btn btn-outline btn-sm" onClick={continueLaunch}>
                    Continue launch
                  </button>
                ) : (
                  <Link to={`/token/${view.token.contract}/${view.token.symbol}`} className="btn btn-outline btn-sm">
                    Open token
                  </Link>
                )}
              </div>
              {saveMsg ? <p className="text-xs text-muted-foreground">{saveMsg}</p> : null}

              <TokenListingCard
                key={`${managerTokenKey(view.token.contract, view.token.symbol)}:${view.token.updatedAt}`}
                contract={view.token.contract}
                symbol={view.token.symbol}
                precision={view.token.precision}
                actor={actor}
                transact={transact}
              />

              <div className="space-y-3 border-t border-border pt-5">
                <RainDefaultsFields
                  key={managerTokenKey(view.token.contract, view.token.symbol)}
                  value={rain}
                  precision={view.token.precision}
                  symbol={view.token.symbol}
                  onChange={setRain}
                  disabled={rainSaving || busy}
                />
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={rainSaving || busy || !view.token.createTx}
                  onClick={() => void saveRainDefaults()}
                >
                  {rainSaving ? "Saving…" : "Save reflection minimums"}
                </button>
                {rainSaveMsg ? <p className="text-xs text-muted-foreground">{rainSaveMsg}</p> : null}
              </div>
              </>
              ) : null}

              {tool === "tax" ? (
              tax && settings ? (
                <div className="space-y-3 border-t border-border pt-5">
                  {(() => {
                    const chainTax = taxFromSettings(view.token.program, settings);
                    const plan = taxSavePlan(tax, view.token.program, chainTax, actor ?? "");
                    const label = plan.fees && plan.channels ? "Save tax and channels" : plan.channels ? "Save reflection channels" : "Save tax";
                    return (
                      <>
                  <TaxBucketsForm
                    program={view.token.program}
                    value={tax}
                    chain={chainTax}
                    actor={actor ?? ""}
                    disabled={taxBusy || busy}
                    onChange={setTax}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={taxBusy || busy || Boolean(taxAdjustValid(tax, view.token.program, chainTax)) || (!plan.fees && !plan.channels)}
                      onClick={() => void saveFees()}
                    >
                      {taxBusy ? "Signing…" : label}
                    </button>
                  </div>
                      </>
                    );
                  })()}
                  {taxTx ? (
                    <p className="text-xs text-muted-foreground">
                      {taxTx.label} · <TxLink tx={taxTx.id} />
                    </p>
                  ) : taxMsg ? (
                    <p className="text-xs text-muted-foreground">{taxMsg}</p>
                  ) : null}
                  {hasAngelChannels(view.token.program) ? (
                    <DistOps
                      value={dist}
                      locked={settings.dist_locked === true || Number(settings.dist_locked) === 1}
                      disabled={busy}
                      signing={taxBusy}
                      onChange={setDist}
                      onSave={() => void saveDist()}
                    />
                  ) : (
                    <div className="space-y-3 border-t border-border pt-5">
                      <Field
                        label="Reflection floor"
                        sentence
                        hint="Raw amount. 0 means one whole token. makeitrain waits until the reflection pool meets this floor. Rain min hold and min pool are under Metadata."
                      >
                        <input
                          className="input"
                          inputMode="numeric"
                          aria-label="reflect min"
                          placeholder="reflect floor (raw)"
                          disabled={busy || taxBusy}
                          value={dist.reflectMin}
                          onChange={(e) => setDist({ ...dist, reflectMin: e.target.value.replace(/\D/g, "") })}
                        />
                      </Field>
                      <button type="button" className="btn btn-outline btn-sm" disabled={busy || taxBusy} onClick={() => void saveMin()}>
                        {taxBusy ? "Signing…" : "Save reflection floor"}
                      </button>
                    </div>
                  )}
                  <HolderTaxPanel
                    contract={view.token.contract}
                    symbol={view.token.symbol}
                    precision={view.token.precision}
                    issuer={actor ?? ""}
                    disabled={busy || taxBusy}
                    transact={transact}
                  />
                </div>
              ) : view.progress.create ? (
                <FormPanelSkeleton />
              ) : (
                <p className="text-sm text-muted-foreground">Set fees after create.</p>
              )
              ) : null}

              {tool === "meta" ? (
              <>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Launch steps</p>
                <ol className="mt-2 space-y-1.5">
                  {LAUNCH_STEP_IDS.map((id) => {
                    const done = view.progress[id];
                    const current = view.next.id === id;
                    return (
                      <li key={id} className="flex items-center gap-2 text-xs">
                        <StatusIcon state={done ? "done" : current ? "active" : "todo"} />
                        <span className={done ? "text-muted-foreground" : current ? "text-foreground font-medium" : "text-muted-foreground"}>
                          {LAUNCH_STEPS[id].label}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>

              <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-primary">Next step</p>
                <p className="mt-1 text-sm font-semibold">{view.next.label}</p>
                <p className="mt-1 text-sm text-muted-foreground">{view.next.prompt}</p>
                {view.chain && !view.chain.launched && view.chain.poolId ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link
                      to={`/token/${view.token.contract}/${view.token.symbol}`}
                      className="btn btn-outline btn-sm"
                    >
                      Open token page
                    </Link>
                    <button
                      type="button"
                      className="btn btn-accent btn-sm"
                      disabled={busy || !actor || early}
                      onClick={() => {
                        if (!actor || early) return;
                        setBusy(true);
                        setError("");
                        void transact([goliveAction(view.token.contract, view.token.symbol)])
                          .then(() => load())
                          .catch((err) => {
                            const text = txErrorMessage(err);
                            const hint = hintForError(text);
                            setError(hint ? `${text} - ${hint}` : text);
                          })
                          .finally(() => setBusy(false));
                      }}
                    >
                      Launch
                    </button>
                    {early ? (
                      <p className="w-full text-xs text-muted-foreground">
                        Public trading opens {new Date((view?.chain?.launchTime ?? 0) * 1000).toLocaleString()}.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
              </>
              ) : null}
            </section>
          ) : null}
        </>
      )}
      </>
      )}
    </div>
  );
}

function DistOps(props: {
  value: { winners: string; minHold: string; cooldown: string; keeperMin: string; reflectMin: string };
  locked: boolean;
  disabled: boolean;
  signing: boolean;
  onChange: (next: { winners: string; minHold: string; cooldown: string; keeperMin: string; reflectMin: string }) => void;
  onSave: () => void;
}) {
  const digits = (s: string) => s.replace(/\D/g, "");
  const set = (key: keyof typeof props.value, raw: string) => props.onChange({ ...props.value, [key]: digits(raw) });
  return (
    <div className="space-y-3 border-t border-border pt-5">
      <Field
        label="Distribution setup"
        sentence
        hint={
          props.locked
            ? "setdist is locked. Channel percents still save with ratios. Cooldown, winners, and floors stay as stored."
            : "Shown as stored. 0 is live: cooldown 0 is no wait, winners 0 pays 1, min hold 0 and reflect floor 0 mean one whole token, keeper 0 pays no tip. This save calls setdist once and locks. With angel or jackpot above 0, cooldown and winners must both be above 0. Rain min hold and min pool are under Metadata."
        }
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <input className="input" inputMode="numeric" aria-label="jackpot winners" placeholder="jackpot winners" disabled={props.disabled || props.signing || props.locked} value={props.value.winners} onChange={(e) => set("winners", e.target.value)} />
          <input className="input" inputMode="numeric" aria-label="jackpot min hold" placeholder="jackpot min hold (raw)" disabled={props.disabled || props.signing || props.locked} value={props.value.minHold} onChange={(e) => set("minHold", e.target.value)} />
          <input className="input" inputMode="numeric" aria-label="angel cooldown seconds" placeholder="angel cooldown (sec)" disabled={props.disabled || props.signing || props.locked} value={props.value.cooldown} onChange={(e) => set("cooldown", e.target.value)} />
          <input className="input" inputMode="numeric" aria-label="keeper min" placeholder="keeper tip (raw)" disabled={props.disabled || props.signing || props.locked} value={props.value.keeperMin} onChange={(e) => set("keeperMin", e.target.value)} />
          <input className="input" inputMode="numeric" aria-label="reflect min" placeholder="reflect floor (raw)" disabled={props.disabled || props.signing || props.locked} value={props.value.reflectMin} onChange={(e) => set("reflectMin", e.target.value)} />
        </div>
      </Field>
      <button type="button" className="btn btn-outline btn-sm" disabled={props.disabled || props.signing || props.locked} onClick={props.onSave}>
        {props.locked ? "setdist locked" : props.signing ? "Signing…" : "Save distribution setup"}
      </button>
    </div>
  );
}
