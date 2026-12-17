import { TOKEN_ICON_SRC } from "@/config/tokenIconManifest";
import { XTOKENS } from "@/config/launch";
import { flexApi } from "@/services/flexApi";
import { airdropsLogoRawUrl, alcorLogoRawUrl } from "@/services/listingRepos";
import { imageSrc } from "@/services/tokenLogo";

const remoteIconSrc: Record<string, string> = {};
const logoSaved = new Set<string>();
const listeners = new Set<() => void>();
let logoEpoch = 0;

const CID = /Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{20,80}/;

export function ipfsCid(value: string | undefined) {
  const m = CID.exec((value || "").trim());
  return m ? m[0] : "";
}

export function tokenIconKey(contract: string, symbol: string) {
  return `${contract.trim().toLowerCase()}:${symbol.trim().toUpperCase()}`;
}

/** Bundled `/tokens/...` path from the token.proton snapshot. */
export function localTokenIconSrc(contract: string | undefined, symbol: string): string | undefined {
  const code = symbol.trim().toUpperCase();
  if (!code) return undefined;
  const acct = (contract || "").trim().toLowerCase();
  if (acct) {
    const hit = TOKEN_ICON_SRC[tokenIconKey(acct, code)];
    if (hit) return hit;
  }
  if (!acct || acct === XTOKENS) return TOKEN_ICON_SRC[tokenIconKey(XTOKENS, code)];
  return undefined;
}

export function subscribeTokenIcons(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  return () => listeners.delete(onStoreChange);
}

export function tokenIconEpoch() {
  return logoEpoch;
}

export function rememberRemoteTokenIcon(contract: string, symbol: string, url: string) {
  const next = imageSrc(url);
  if (!next) return;
  const key = tokenIconKey(contract, symbol);
  if (remoteIconSrc[key] === next) return;
  remoteIconSrc[key] = next;
  logoEpoch += 1;
  for (const onStoreChange of listeners) onStoreChange();
}

export function remoteTokenIconSrc(contract: string | undefined, symbol: string): string | undefined {
  const acct = (contract || "").trim().toLowerCase();
  const code = symbol.trim().toUpperCase();
  if (!acct || !code) return undefined;
  return remoteIconSrc[tokenIconKey(acct, code)];
}

function httpIcon(url?: string) {
  const raw = imageSrc(url || "");
  return /^https?:\/\//i.test(raw) ? raw : undefined;
}

/** Remote icon URL for this token, when one is known. */
export function tokenIconRemote(contract: string | undefined, symbol: string, fallback?: string) {
  return httpIcon(fallback) || remoteTokenIconSrc(contract, symbol);
}

function logoAccount(contract: string | undefined, symbol: string) {
  const acct = (contract || "").trim().toLowerCase();
  const code = symbol.trim().toUpperCase();
  if (!/^[a-z1-5.]{1,12}$/.test(acct) || acct.startsWith(".") || acct.endsWith(".") || !/^[A-Z]{1,7}$/.test(code)) return null;
  return { acct, code };
}

/** One static file: `public/tokens/{contract}/{SYMBOL}-{cid}.png`, or the extension already on the link. */
export function localLogoSrc(contract: string | undefined, symbol: string, url?: string) {
  const cid = ipfsCid(url);
  const id = logoAccount(contract, symbol);
  if (!cid || !id) return undefined;
  const found = /\.(png|svg|jpe?g|webp|gif)(?:$|[?#])/i.exec(url || "");
  const ext = found ? (found[1].toLowerCase() === "jpeg" ? "jpg" : found[1].toLowerCase()) : "png";
  return `/tokens/${id.acct}/${id.code}-${cid}.${ext}`;
}

export function storeLogoQuiet(contract: string, symbol: string, url: string) {
  const id = logoAccount(contract, symbol);
  const raw = (url || "").trim();
  const cid = ipfsCid(raw);
  if (!id || !httpIcon(raw)) return;
  if (raw !== alcorLogoRawUrl(id.code, id.acct) && raw !== airdropsLogoRawUrl(id.code, id.acct) && !cid) return;
  const key = `${id.acct}:${id.code}:${raw}`;
  if (logoSaved.has(key)) return;
  logoSaved.add(key);
  void fetch(flexApi("/api/logo"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contract: id.acct, symbol: id.code, cid, url: raw }),
  }).catch(() => undefined);
}

export async function storeLogoFile(contract: string, symbol: string, cid: string, file: Blob) {
  const id = logoAccount(contract, symbol);
  if (!id || !ipfsCid(cid)) return;
  try {
    const form = new FormData();
    form.append("contract", id.acct);
    form.append("symbol", id.code);
    form.append("cid", cid);
    form.append("file", file, "logo.png");
    await fetch(flexApi("/api/logo"), { method: "POST", body: form });
  } catch {
    /* quiet */
  }
}

/** Hash file, then the saved copy of that hash, then Alcor, eos-airdrops, and the gateway. One at a time. */
export function tokenIconPlaces(contract: string | undefined, symbol: string, fallback?: string): string[] {
  const rawPick = (fallback || "").trim();
  if (rawPick.startsWith("data:") || rawPick.startsWith("blob:")) return [rawPick];
  const picked = imageSrc(rawPick);
  const id = logoAccount(contract, symbol);
  const remote = httpIcon(picked) || remoteTokenIconSrc(contract, symbol);
  const cid = ipfsCid(remote);
  const places: string[] = [];
  const add = (url?: string) => {
    if (url && !places.includes(url)) places.push(url);
  };
  if (symbol.trim().toUpperCase() === "XXRP") add("/tokens/xtokenpng/512holoxtokens/XXRP.png");
  add(localTokenIconSrc(contract, symbol));
  add(localLogoSrc(contract, symbol, remote));
  if (id && cid && remote) add(flexApi(`/api/logo/${id.acct}/${id.code}-${cid}`, `url=${encodeURIComponent(remote)}`));
  if (id) add(`/tokens/${id.acct}/${id.code}.png`);
  if (id) {
    add(alcorLogoRawUrl(id.code, id.acct));
    add(airdropsLogoRawUrl(id.code, id.acct));
  }
  add(remote);
  if (picked.startsWith("/") && !picked.startsWith("//")) add(picked);
  if (id && (picked === alcorLogoRawUrl(id.code, id.acct) || picked === airdropsLogoRawUrl(id.code, id.acct))) {
    const start = places.indexOf(picked);
    if (start > 0) return places.slice(start).concat(places.slice(0, start));
  }
  return places;
}

export function tokenIconSrc(contract: string | undefined, symbol: string, fallback?: string): string | undefined {
  return tokenIconPlaces(contract, symbol, fallback)[0];
}

const iconKnown = new Map<string, Promise<boolean>>();

/** True when one candidate file actually loads. Failures are not cached. */
export function tokenIconKnown(contract: string | undefined, symbol: string, fallback?: string): Promise<boolean> {
  const places = tokenIconPlaces(contract, symbol, fallback);
  const key = places.join("|");
  const hit = key ? iconKnown.get(key) : undefined;
  if (hit) return hit;
  const job = new Promise<boolean>((resolve) => {
    const step = (i: number) => {
      if (i >= places.length) {
        iconKnown.delete(key);
        resolve(false);
        return;
      }
      const img = new Image();
      let settled = false;
      let timer = 0;
      const next = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        if (ok) resolve(true);
        else step(i + 1);
      };
      timer = window.setTimeout(() => next(false), 5000);
      img.onload = () => next(true);
      img.onerror = () => next(false);
      img.src = places[i];
    };
    step(0);
  });
  if (key) iconKnown.set(key, job);
  return job;
}
