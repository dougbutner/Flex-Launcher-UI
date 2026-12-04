import { useState } from "react";
import { TxLink } from "@/components/launch/ui";
import { FLEXFOREX_CONTRACT } from "@/config/launch";
import type { HoloToken } from "@/config/holoLaunch";
import { HOLO_PRECISION } from "@/config/holoLaunch";
import { alcorListingPrompt, type ListingDraft } from "@/services/listingHelper";
import { png64FromImageUrl } from "@/services/listingLogo";
import { openListingPr } from "@/services/listingPrApi";
import { checkAirdropsListing, checkAlcorListing, type ListingPlaceCheck } from "@/services/listingRepos";
import { findProtonTokenRow, buildTokenProtonLogoAction } from "@/services/tokenProton";
import { useWallet } from "@/hooks/useWallet";
import { hintForError, txErrorMessage, txIdFromResult } from "@/services/txParse";

function placeLine(check: ListingPlaceCheck | undefined, ready: string, missing: string) {
  if (!check) return "Not checked yet.";
  if (check.listed) return ready;
  if (check.prState === "open") return "A pull request is open.";
  return missing;
}

export function HoloListing(props: {
  token: HoloToken;
  draft: ListingDraft;
  onDraft: (next: ListingDraft) => void;
}) {
  const { actor, isLoggedIn, transact } = useWallet();
  const [alcor, setAlcor] = useState<ListingPlaceCheck>();
  const [drops, setDrops] = useState<ListingPlaceCheck>();
  const [proton, setProton] = useState<"yes" | "no" | "">("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const args = {
    name: props.draft.tname,
    url: props.draft.url,
    desc: props.draft.desc,
    iconurl: props.draft.iconurl,
    symbol: props.token.symbol,
    contract: FLEXFOREX_CONTRACT,
    precision: HOLO_PRECISION,
    twitter: props.draft.twitter,
    telegram: props.draft.telegram,
    farcaster: props.draft.farcaster,
  };

  const patch = (p: Partial<ListingDraft>) => props.onDraft({ ...props.draft, ...p });

  const check = async () => {
    setBusy("check");
    setErr("");
    setNote("");
    try {
      const [nextAlcor, nextDrops, row] = await Promise.all([
        checkAlcorListing(props.token.symbol, FLEXFOREX_CONTRACT),
        checkAirdropsListing(props.token.symbol, FLEXFOREX_CONTRACT),
        findProtonTokenRow(FLEXFOREX_CONTRACT, HOLO_PRECISION, props.token.symbol, true),
      ]);
      setAlcor(nextAlcor);
      setDrops(nextDrops);
      setProton(row ? "yes" : "no");
    } catch (error) {
      setErr(txErrorMessage(error));
    } finally {
      setBusy("");
    }
  };

  const signProton = async () => {
    if (!actor) return;
    if (!props.draft.iconurl.trim()) {
      setErr("Paste the public logo link.");
      return;
    }
    setBusy("proton");
    setErr("");
    setNote("");
    try {
      const action = await buildTokenProtonLogoAction({
        tname: props.draft.tname,
        url: props.draft.url,
        desc: props.draft.desc,
        iconurl: props.draft.iconurl,
        precision: HOLO_PRECISION,
        symbol: props.token.symbol,
        tcontract: FLEXFOREX_CONTRACT,
      });
      action.authorization = [{ actor, permission: "active" }];
      const result = await transact([action]);
      const id = txIdFromResult(result) || "ok";
      setNote(id);
      setProton("yes");
    } catch (error) {
      const msg = txErrorMessage(error);
      const hint = hintForError(msg);
      setErr(hint ? `${msg} - ${hint}` : msg);
    } finally {
      setBusy("");
    }
  };

  const send = async (target: "alcor-ui" | "eos-airdrops") => {
    setBusy(target);
    setErr("");
    setNote("");
    try {
      const pngBase64 = await png64FromImageUrl(props.draft.iconurl.trim() || props.token.logo);
      const result = await openListingPr({
        target,
        symbol: props.token.symbol,
        contract: FLEXFOREX_CONTRACT,
        precision: HOLO_PRECISION,
        name: props.draft.tname.trim() || props.token.symbol,
        website: props.draft.url.trim(),
        desc: props.draft.desc.trim(),
        socials: [],
        iconurl: props.draft.iconurl.trim(),
        pngBase64,
      });
      setNote(result.url || (result.already ? "That pull request is already open." : "Sent."));
    } catch (error) {
      setErr(txErrorMessage(error));
    } finally {
      setBusy("");
    }
  };

  const copyPrompt = async () => {
    await navigator.clipboard.writeText(alcorListingPrompt(args));
    setNote("Prompt copied.");
    setErr("");
  };

  return (
    <section className="card mt-6 space-y-4 p-4 sm:p-6">
      <div>
        <h2 className="text-sm font-semibold">Logo and name</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Check Alcor, the airdrop list, and token.proton. Save the name and logo, or send the picture.
        </p>
      </div>
      <label className="block text-sm">
        <span className="font-semibold">Name</span>
        <input className="input mt-1" value={props.draft.tname} maxLength={16} onChange={(e) => patch({ tname: e.target.value })} />
      </label>
      <label className="block text-sm">
        <span className="font-semibold">Website</span>
        <input className="input mt-1" value={props.draft.url} onChange={(e) => patch({ url: e.target.value })} />
      </label>
      <label className="block text-sm">
        <span className="font-semibold">Description</span>
        <textarea className="input mt-1 min-h-20" value={props.draft.desc} onChange={(e) => patch({ desc: e.target.value })} />
      </label>
      <label className="block text-sm">
        <span className="font-semibold">Public logo link</span>
        <input className="input mt-1" value={props.draft.iconurl} onChange={(e) => patch({ iconurl: e.target.value })} />
      </label>
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>Alcor: {placeLine(alcor, "Logo and details are there.", "Logo or details are missing.")}</p>
        <p>Airdrop list: {placeLine(drops, "This token is listed.", "This token is not listed yet.")}</p>
        <p>token.proton: {proton === "yes" ? "This token is listed." : proton === "no" ? "This token is not listed yet." : "Not checked yet."}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline btn-sm" disabled={Boolean(busy)} onClick={() => void check()}>
          {busy === "check" ? "Checking…" : "Check listings"}
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!isLoggedIn || Boolean(busy)} onClick={() => void signProton()}>
          {busy === "proton" ? "Signing…" : "Save on token.proton"}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={Boolean(busy)} onClick={() => void send("alcor-ui")}>
          {busy === "alcor-ui" ? "Sending…" : "Send logo to Alcor"}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={Boolean(busy)} onClick={() => void send("eos-airdrops")}>
          {busy === "eos-airdrops" ? "Sending…" : "Send logo to the airdrop list"}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={Boolean(busy)} onClick={() => void copyPrompt()}>
          Copy Alcor prompt
        </button>
      </div>
      {err ? <p className="text-xs font-medium text-destructive">{err}</p> : null}
      {note && note !== "ok" ? (
        <p className="text-xs text-muted-foreground">{/^[0-9a-f]{64}$/i.test(note) ? <TxLink tx={note} /> : note}</p>
      ) : null}
    </section>
  );
}
