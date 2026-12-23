import { useState } from "react";
import { Link } from "react-router-dom";
import { TokenIcon } from "@/components/TokenIcon";
import { TxLink } from "@/components/launch/ui";
import { optOutAction, type ChainAction } from "@/services/launchActions";
import { hintForError, txErrorMessage, txIdFromResult } from "@/services/txParse";

export type TaxBag = {
  key: string;
  contract: string;
  symbol: string;
  optedOut: boolean;
};

export function TaxEvasion({
  bags,
  actor,
  busy,
  iconsReady,
  transact,
  onDone,
}: {
  bags: TaxBag[];
  actor: string;
  busy: boolean;
  iconsReady: number;
  transact: (actions: ChainAction[]) => Promise<unknown>;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [signing, setSigning] = useState(false);
  const [msg, setMsg] = useState<{ tx?: string; err?: string }>({});

  const open = bags.filter((b) => !b.optedOut);
  const chosen = open.filter((b) => picked[b.key]);
  const sign = async () => {
    if (!chosen.length) return;
    setSigning(true);
    setMsg({});
    try {
      const res = await transact(chosen.map((b) => optOutAction(b.contract, actor, b.symbol)));
      setMsg({ tx: txIdFromResult(res) || "ok" });
      setPicked({});
      onDone();
    } catch (err) {
      const text = txErrorMessage(err);
      const hint = hintForError(text);
      setMsg({ err: hint ? `${text} - ${hint}` : text });
    } finally {
      setSigning(false);
    }
  };

  if (!bags.length) return null;

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold tracking-tight">Tax Evasion</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Skip tax on the tokens you turn on. You give up rain on those tokens, and you cannot turn tax back on yourself.
          </p>
        </div>
        <p className="text-xs">
          <button
            type="button"
            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-40"
            disabled={busy || signing || !open.length}
            onClick={() =>
              setPicked(Object.fromEntries(open.map((b) => [b.key, true])))
            }
          >
            all
          </button>
          <span className="text-muted-foreground"> / </span>
          <button
            type="button"
            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-40"
            disabled={busy || signing || !chosen.length}
            onClick={() => setPicked({})}
          >
            none
          </button>
        </p>
      </div>
      <ul className="mt-3 space-y-2">
        {bags.map((b) => {
          const on = b.optedOut || Boolean(picked[b.key]);
          return (
            <li key={b.key} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex min-w-0 items-center gap-3">
                <TokenIcon key={`${iconsReady}:${b.key}`} contract={b.contract} symbol={b.symbol} size={36} rounded="xl" />
                <div>
                  <Link to={`/token/${b.contract}/${b.symbol}`} className="font-mono font-bold hover:underline">
                    ${b.symbol}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    {b.contract}
                    {b.optedOut ? " · opted out" : on ? " · skip tax" : " · tax on"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={b.optedOut ? `${b.symbol} opted out` : `Skip tax on ${b.symbol}`}
                disabled={busy || signing || b.optedOut}
                className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${
                  on ? "border-primary bg-primary" : "border-input bg-muted"
                } disabled:opacity-60`}
                onClick={() => setPicked((cur) => ({ ...cur, [b.key]: !cur[b.key] }))}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-background transition-[left] ${
                    on ? "left-5" : "left-0.5"
                  }`}
                />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy || signing || !chosen.length}
          onClick={() => void sign()}
        >
          {signing ? "Signing…" : chosen.length > 1 ? `Skip tax on ${chosen.length}` : "Skip tax"}
        </button>
        {msg.tx ? <TxLink tx={msg.tx} prefix="tx " /> : null}
        {msg.err ? <span className="text-xs text-destructive">{msg.err}</span> : null}
      </div>
    </section>
  );
}
