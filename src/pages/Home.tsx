import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Amount } from "@/components/Amount";
import { ShareGauge } from "@/components/token/StatShapes";
import { Pulse } from "@/components/ui/Pulse";
import { FLEX_PROGRAMS, flexAccount } from "@/config/launch";
import { loadEasyDominance, loadHomeCounts, loadHomeVolumes, type HomeCounts, type VolumeRead } from "@/services/homeDash";
import { readLaunches } from "@/services/flexTables";
import { symbolCodeOf } from "@/services/preflight";
import { tokenIconPlaces } from "@/services/tokenIcons";
import { fmtHolders } from "@/services/winnerBoard";
import "./Home.css";

const GOLDS = ["#c4a035", "#d4af37", "#e0b84a", "#b8952a", "#c9a227"] as const;
const LIGHTS = ["#ffe566", "#fff1a8", "#fff8d0", "#ffef9a"] as const;
const TOUCHES = ["#22c55e", "#ffe566", "#d4af37"] as const;

function pickHex(list: readonly string[]) {
  return list[Math.floor(Math.random() * list.length)];
}

function pickWash() {
  return {
    gold: pickHex(GOLDS),
    light: pickHex(LIGHTS),
    touch: pickHex(TOUCHES),
    x: 10 + Math.floor(Math.random() * 72),
    y: 8 + Math.floor(Math.random() * 70),
  };
}

function plateStyle(wash: ReturnType<typeof pickWash>) {
  return {
    background: `radial-gradient(ellipse at ${wash.x}% ${wash.y}%, ${wash.gold} 0%, transparent 54%), radial-gradient(ellipse at ${100 - wash.x}% ${100 - wash.y}%, ${wash.light} 0%, transparent 46%), #0b0f0b`,
    boxShadow: `inset 0 0 90px ${wash.touch}22`,
  };
}

const BENEFITS = [
  {
    id: "economics",
    title: "Sane economics",
    body: "You go live on a real market with a price range, no unplanned curve snipers love to pump and dump. Tokens start on Alcor with a fee you earn 100% of, and a price range you choose.",
    image: "/home/pure-liquid-tokenomics.jpg",
    href: "https://flex.report",
    hrefLabel: "Dive deep",
  },
  {
    id: "mining",
    title: "Pure Liquid Mining",
    body: "Every token is bought out of the pool. Nobody keeps a stash on the side, no \"premine\" or sketchy allocations. Fair launch in the DNA.",
    image: "/home/pure-liquid-tokenomics.jpg",
  },
  {
    id: "lock",
    title: "Locked Pools",
    body: "The pool stays locked at least 91 days, and we hope you choose longer to show you community the liquidity they put in is here for them.",
    image: "/home/locked-pools.jpg",
  },
  {
    id: "holders",
    title: "Diamond Hands Get Rained On",
    body: "Making it rain is paying people who hold. This comes from a transfer fee you set. You also choose what % is burnt, goes to the project, or is given as special jackpots and Angel rewards. Anyone can call in the rain to drench your holders.",
    image: "/home/diamond-hands.jpg",
  },
  {
    id: "flex",
    title: "Rewards Flex",
    body: "Holder payout is flexible. Holders can choose your token, BTC, XRP, or another asset. You set up pools and add options.",
    image: "/home/rewards-flex.jpg",
  },
  {
    id: "identity",
    title: "Old tokens with a new face",
    body: "Link your token with BTC, DOGE, or many more. Launch tokens backed by EASY, XRP, SOL, and you can set the default reflection to be the backing-asset if you prefer (default is your token as the interest).",
    image: "/home/old-tokens.jpg",
  },
  {
    id: "skim",
    title: "House Cut",
    body: "We're generous, and you might never have to pay a fee. Tokens backed by EASY, WON, GRAMS or MEME launch at 0%. Others take a small 0.5% of the reflection pool each time it rains, and all take 0.5% when the lock expires (if you don't extend the lock).",
    image: "/home/house-cut.jpg",
  },
  {
    id: "rock",
    title: "Choose Your Tech",
    body: "Reflect on 3asy. Project fees and inheritance on fl3x. Jackpots and angel numbers on for3x. Choose your backing token to serve as your rock.",
    image: "/home/choose-your-tech.jpg",
  },
] as const;

type LaunchedIcon = { key: string; src: string };

function firstLoaded(urls: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const step = (i: number) => {
      if (i >= urls.length) {
        resolve(null);
        return;
      }
      const img = new Image();
      const timer = window.setTimeout(() => {
        img.onload = null;
        img.onerror = null;
        step(i + 1);
      }, 2500);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(urls[i]);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        step(i + 1);
      };
      img.src = urls[i];
    };
    step(0);
  });
}

async function loadLaunchedIcons(): Promise<LaunchedIcon[]> {
  const groups = await Promise.all(
    FLEX_PROGRAMS.map(async (program) => {
      const code = flexAccount(program.id);
      const rows = await readLaunches(code, 400).catch(() => [] as Record<string, unknown>[]);
      return rows
        .filter((row) => row.launched === true || row.launched === 1)
        .map((row) => ({
          contract: code,
          symbol: symbolCodeOf(row.token_symbol ?? row.symbol),
        }))
        .filter((row) => row.symbol);
    }),
  );
  const uniq = new Map<string, { contract: string; symbol: string }>();
  for (const row of groups.flat()) uniq.set(`${row.contract}:${row.symbol}`, row);
  const found = await Promise.all(
    [...uniq.values()].map(async (row) => {
      const local = tokenIconPlaces(row.contract, row.symbol).filter((url) => url.startsWith("/"));
      const src = await firstLoaded(local);
      return src ? { key: `${row.contract}:${row.symbol}`, src } : null;
    }),
  );
  return found.filter((row): row is LaunchedIcon => row != null);
}

const APPEAR = 480;
const DROP = 640;
const SPLASH = 980;
const GAP = 240;
const CYCLE = APPEAR + DROP + SPLASH + GAP;
const BITS = 16;

type Spray = { angle: number; reach: number; lift: number; size: number };

function place(el: HTMLElement, x: number, y: number, scale = 1) {
  el.style.transform = `translate3d(calc(-50% + ${x}px), calc(-50% + ${y}px), 0) scale(${scale})`;
}

function DropPool() {
  const wellRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<LaunchedIcon[]>([]);

  useEffect(() => {
    let on = true;
    void loadLaunchedIcons().then(async (rows) => {
      await Promise.all(rows.map((row) => {
        const img = new Image();
        img.src = row.src;
        return img.decode().catch(() => undefined);
      }));
      if (on) setLive(rows);
    });
    return () => {
      on = false;
    };
  }, []);

  useEffect(() => {
    const well = wellRef.current;
    if (!well || live.length === 0) return;
    const coin = well.querySelector<HTMLImageElement>(".home-drop__fall");
    const bits = [...well.querySelectorAll<HTMLImageElement>(".home-drop__bit")];
    const rips = [...well.querySelectorAll<HTMLElement>(".home-drop__ripple")];
    if (!coin) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      coin.src = live[0].src;
      coin.style.opacity = "1";
      place(coin, 0, -well.clientHeight * 0.62);
      return;
    }

    let raf = 0;
    let index = 0;
    let start = performance.now();
    let spray: Spray[] = [];
    let above = -well.clientHeight * 0.62;
    let shown = "";
    let mode = "";
    let seen = true;
    let held = 0;
    const io = new IntersectionObserver(([entry]) => {
      seen = Boolean(entry?.isIntersecting);
    });
    io.observe(well);

    const useSrc = (src: string) => {
      if (shown === src) return;
      shown = src;
      coin.src = src;
      for (const bit of bits) bit.src = src;
    };

    const hideSplash = () => {
      for (const bit of bits) bit.style.opacity = "0";
      for (let i = 3; i < rips.length; i++) rips[i].style.opacity = "0";
    };

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (!seen) {
        if (!held) held = now;
        return;
      }
      if (held) {
        start += now - held;
        held = 0;
      }
      let t = now - start;
      if (t >= CYCLE) {
        index = (index + 1) % live.length;
        start = now;
        t = 0;
        spray = [];
        above = -well.clientHeight * 0.62;
        hideSplash();
        for (let r = 0; r < 3; r++) rips[r].style.opacity = "0";
      }
      useSrc(live[index].src);

      if (t < APPEAR) {
        if (mode !== "appear") {
          mode = "appear";
          hideSplash();
        }
        const p = t / APPEAR;
        coin.style.opacity = String(p);
        place(coin, 0, above, 0.86 + p * 0.14);
        return;
      }

      if (t < APPEAR + DROP) {
        mode = "drop";
        const p = (t - APPEAR) / DROP;
        const e = p * p;
        const fade = p > 0.78 ? Math.max(0, 1 - (p - 0.78) / 0.22) : 1;
        coin.style.opacity = String(fade);
        place(coin, 0, above + (0 - above) * e);
        const age = t - (APPEAR + DROP * 0.78);
        for (let r = 0; r < 3; r++) {
          const rip = rips[r];
          if (!rip) continue;
          const local = age - r * 110;
          if (local < 0) continue;
          const u = Math.min(1, local / 720);
          rip.style.opacity = String((1 - u) * 0.8);
          place(rip, 0, 0, 0.12 + u * 2.6);
        }
        return;
      }

      if (mode !== "splash") {
        mode = "splash";
        coin.style.opacity = "0";
        const n = 6 + Math.floor(Math.random() * 11);
        spray = Array.from({ length: n }, () => ({
          angle: Math.random() * Math.PI * 2,
          reach: 78 + Math.random() * 110,
          lift: 54 + Math.random() * 78,
          size: 11 + Math.random() * 11,
        }));
        for (let i = 0; i < BITS; i++) {
          const bit = bits[i];
          const drop = spray[i];
          if (!bit) continue;
          if (!drop) {
            bit.style.opacity = "0";
            continue;
          }
          bit.style.width = `${drop.size}px`;
          bit.style.height = `${drop.size}px`;
        }
      }

      const p = (t - APPEAR - DROP) / SPLASH;
      const lift = Math.sin(Math.PI * p);
      const fade = p > 0.8 ? Math.max(0, 1 - (p - 0.8) / 0.2) : 1;
      for (let i = 0; i < spray.length; i++) {
        const drop = spray[i];
        const bit = bits[i];
        if (!bit || !drop) continue;
        const out = Math.sin(p * Math.PI * 0.5);
        const x = Math.cos(drop.angle) * drop.reach * out;
        const y = Math.sin(drop.angle) * drop.reach * out / 1.85 - lift * drop.lift;
        bit.style.opacity = String(fade);
        place(bit, x, y);
        const rip = rips[i + 3];
        if (!rip || p < 0.78) continue;
        const u = Math.min(1, (p - 0.78) / 0.22);
        const lx = Math.cos(drop.angle) * drop.reach;
        const ly = Math.sin(drop.angle) * drop.reach / 1.85;
        rip.style.opacity = String((1 - u) * 0.65);
        place(rip, lx, ly, 0.2 + u * 1.1);
      }
      const age = t - (APPEAR + DROP * 0.78);
      for (let r = 0; r < 3; r++) {
        const rip = rips[r];
        if (!rip) continue;
        const local = age - r * 110;
        if (local >= 720) {
          rip.style.opacity = "0";
          continue;
        }
        const u = Math.min(1, local / 720);
        rip.style.opacity = String((1 - u) * 0.55);
        place(rip, 0, 0, 0.12 + u * 2.6);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
    };
  }, [live]);

  return (
    <div className="home-drop" ref={wellRef} aria-hidden>
      <div className="home-drop__disc" />
      <img className="home-drop__fall" alt="" decoding="async" />
      {Array.from({ length: BITS }, (_, i) => (
        <img key={i} className="home-drop__bit" alt="" decoding="async" />
      ))}
      {Array.from({ length: 3 + BITS }, (_, i) => (
        <span key={i} className="home-drop__ripple" />
      ))}
    </div>
  );
}

const HOLO_MARKS: Record<string, readonly string[]> = {
  EASY: ["chevron", "classic", "diamond", "hex-spark", "pentagon", "rings-spark", "shards-spark", "square", "star", "triangle-spark"],
  MEME: ["chevron-spark", "classic", "diamond-spark", "hex-spark", "pentagon-spark", "rings", "shards-spark", "square", "star-spark", "triangle"],
  WON: ["chevron-spark", "classic", "diamond", "hex", "pentagon-spark", "rings-spark", "shards", "square", "star-spark", "triangle"],
  GRAMS: ["chevron-spark", "classic", "diamond", "hex", "pentagon", "rings", "shards-spark", "square-spark", "star-spark", "triangle-spark"],
  XBTC: ["chevron-spark", "classic", "diamond", "hex", "pentagon", "rings-spark", "shards", "square", "star-spark", "triangle-spark"],
  XETH: ["chevron", "classic", "diamond-spark", "hex", "pentagon-spark", "rings", "shards", "square-spark", "star", "triangle"],
  XSOL: ["chevron", "classic", "diamond", "hex", "pentagon", "rings", "shards-spark", "square", "star-spark", "triangle-spark"],
  XDOGE: ["chevron-spark", "classic", "diamond-spark", "hex-spark", "pentagon-spark", "rings-spark", "shards", "square", "star", "triangle-spark"],
  XXRP: ["chevron-spark", "classic", "diamond-spark", "hex", "pentagon-spark", "rings-spark", "shards", "square", "star-spark", "triangle-spark"],
};

const HOLO_CARDS = [
  ["EASY", "diamond", "A"],
  ["EASY", "gold", "K"],
  ["MEME", "rose-gold", "Q"],
  ["WON", "rose-silver", "J"],
  ["BTC", "diamond", "A"],
  ["BTC", "gold", "10"],
] as const;

type HoloSlide = { src: string; label: string; card: boolean };

function holoCatalog(): HoloSlide[] {
  const rows: HoloSlide[] = [];
  for (const [symbol, marks] of Object.entries(HOLO_MARKS)) {
    rows.push({ src: `/tokens/xtokenpng/512holoxtokens/${symbol}.png`, label: symbol, card: false });
    for (const mark of marks) {
      rows.push({ src: `/tokens/xtokenpng/256geomshimmer/${symbol}-${mark}.png`, label: symbol, card: false });
    }
  }
  for (const [symbol, foil, rank] of HOLO_CARDS) {
    rows.push({ src: `/holo-cards/${symbol}/${foil}/${rank}.png`, label: `${symbol} ${rank}`, card: true });
  }
  return rows;
}

const HOLO_POOL = holoCatalog();

function shuffle<T>(rows: T[], rand: () => number) {
  const copy = rows.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const swap = copy[i];
    copy[i] = copy[j];
    copy[j] = swap;
  }
  return copy;
}

function pickHoloSlides(rand: () => number = Math.random): HoloSlide[] {
  const cards = shuffle(HOLO_POOL.filter((row) => row.card), rand).slice(0, 4);
  const marks = shuffle(HOLO_POOL.filter((row) => !row.card), rand).slice(0, 8);
  return shuffle([...cards, ...marks], rand);
}

function HoloStrip() {
  const railRef = useRef<HTMLDivElement>(null);
  const [slides, setSlides] = useState<HoloSlide[] | null>(null);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let live = true;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || !live) return;
        setSlides((cur) => cur ?? pickHoloSlides());
        io.disconnect();
      },
      { rootMargin: "240px" },
    );
    io.observe(rail);
    return () => {
      live = false;
      io.disconnect();
    };
  }, []);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !slides?.length) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let hold = 0;
    const pause = () => {
      hold = performance.now() + 2800;
    };
    const step = () => {
      if (performance.now() > hold && rail.scrollWidth > rail.clientWidth) {
        rail.scrollLeft += 0.55;
        if (rail.scrollLeft >= rail.scrollWidth / 2) rail.scrollLeft = 0;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    rail.addEventListener("pointerdown", pause);
    rail.addEventListener("wheel", pause, { passive: true });
    rail.addEventListener("touchstart", pause, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      rail.removeEventListener("pointerdown", pause);
      rail.removeEventListener("wheel", pause);
      rail.removeEventListener("touchstart", pause);
    };
  }, [slides]);

  const row = slides ? [...slides, ...slides] : [];

  return (
    <section className="home-holo" aria-label="Holographic tokens">
      <div className="home-holo__head">
        <h2 className="home-holo__title">Holographic tokens</h2>
        <p className="home-holo__blurb">
          Every Holo starts at one dollar, ends 10K per token. Design a deck of cards with them, NFT ready.
        </p>
      </div>
      <div className="home-holo__rail" ref={railRef}>
        {row.length === 0
          ? Array.from({ length: 6 }, (_, i) => <Pulse key={i} className="home-holo__ghost" />)
          : row.map((slide, i) => (
              <figure key={`${slide.src}-${i}`} className={`home-holo__card${slide.card ? " is-card" : ""}`} aria-hidden={i >= 12 ? true : undefined}>
                <img
                  src={slide.src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (img.dataset.fallback === "1") {
                      img.closest("figure")?.remove();
                      return;
                    }
                    img.dataset.fallback = "1";
                    img.src = `/tokens/xtokenpng/512holoxtokens/${slide.label.split(" ")[0]}.png`;
                  }}
                />
              </figure>
            ))}
      </div>
    </section>
  );
}

function countText(n: number | null) {
  if (n == null) return "-";
  if (n <= 0) return "0";
  return fmtHolders(n);
}

const LINES = [
  "is Pure Liquid",
  "has Superpowers",
  "Pays Holders",
  "Makes it Rain",
  "Locks Liquidity",
  "Has Zero Premine",
  "Pays in BTC, XPR, SOL, more",
  "Can flex Reward tokens",
  "Launches Fair",
  "Curates the Curve",
  "Starves Snipers",
  "Rewards Diamond Hands",
  "Burns on Transfer",
  "Drops Jackpots",
  "Pays Angel Numbers",
  "Gives ur fam an Inheritance",
  "Pays your Heir",
  "Starts on Alcor",
  "Creator takes 100% LP Fees",
  "Vaults the Supply",
  "Locks 91+ Days",
  "Has No Side Stash",
  "Has No Insiders",
  "Launches at 0%",
  "is Unruggable",
  "is Fair by DNA",
  "is Built to Last",
  "is Ready for Liftoff",
  "is Sane Economics",
  "is Pure Liquid Mining",
  "is New Earth Finance",
  "is Community-Backed",
  "is Sniper-Proof",
  "is Liquidity-First",
  "is Rain-Powered",
  "is Holder-First",
  "is Yield-Native",
  "is Always Liquid",
  "has Locked Pools",
  "has Flexible Rain",
  "has Real Backing",
  "has Real Volume",
  "has Built-in Burns",
  "has Angel Rewards",
  "has Living Liquidity",
  "has Zero Gas",
  "has Instant Finality",
  "has No Gatekeepers",
  "has Custom Splits",
  "has Native Yield",
  "has Deep Roots",
  "has an On-Chain Floor",
  "has Pure DNA",
  "has Keeper Tips",
  "has Swappable Yield",
  "has Opt-Out Freedom",
  "Drenches Holders",
  "Funds Your Project",
  "Grows While Held",
  "Swaps Its Own Rain",
  "Protects the Pool",
  "Prices the Supply",
  "Rewards Patience",
  "Beats Bonding Curves",
  "Skips the Pump & Dump",
  "Turns Volume to Rain",
  "Turns Transfers to Yield",
  "Pays Every Holder",
  "Pays in (almost) any token",
  "Pays You Back",
  "Works While You Sleep",
  "Locks on Day One",
  "Scales with Volume",
  "has Rebates",
  "Feeds the Rewards Pool",
  "Fuels Your Community",
  "Gives Old Coins New Life",
  "Lets Anyone Call Rain",
  "Lets Holders Choose",
  "Keeps Liquidity Home",
  "Stays Locked",
  "Plays Fair",
  "Flexes Hard",
  "Rains Daily",
  "Breaks the Ceiling",
] as const;

const EMPTY_VOLUME: VolumeRead = { usd: null, partial: false };

function VolumeFigure({ row }: { row: VolumeRead }) {
  return (
    <span className="home-stat__figure">
      {row.usd == null ? null : <Amount value={row.usd} kind="usd" />}
      {row.usd == null || row.partial ? <Pulse className="home-stat__tick" /> : null}
    </span>
  );
}

export default function Home() {
  const wash = useMemo(() => pickWash(), []);
  const plates = useMemo(() => BENEFITS.map(() => pickWash()), []);
  const [counts, setCounts] = useState<HomeCounts | null>(null);
  const [easyVolume, setEasyVolume] = useState<VolumeRead>(EMPTY_VOLUME);
  const [flexVolume, setFlexVolume] = useState<VolumeRead>(EMPTY_VOLUME);
  const [dominance, setDominance] = useState<number | null | undefined>(undefined);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>(".home-hero, .home-holo, .home-spread, .home-close")
    );
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) entry.target.classList.add("is-in");
        }
      },
      { threshold: 0.16 }
    );
    for (const section of sections) io.observe(section);

    if (reduce) {
      for (const section of sections) section.classList.add("is-in");
      return () => io.disconnect();
    }

    const layers = Array.from(document.querySelectorAll<HTMLElement>("[data-parallax]"));
    let raf = 0;
    const tick = () => {
      const vh = window.innerHeight;
      for (const el of layers) {
        const speed = Number(el.dataset.parallax) || 0.12;
        const box = el.getBoundingClientRect();
        const mid = box.top + box.height / 2 - vh / 2;
        el.style.transform = `translate3d(0, ${(-mid * speed).toFixed(2)}px, 0)`;
      }
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    tick();
    return () => {
      io.disconnect();
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => setTurn((n) => (n + 1) % LINES.length), 3200);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let live = true;
    void loadHomeCounts().then((row) => {
      if (live) setCounts(row);
    });
    void loadHomeVolumes((kind, row) => {
      if (!live) return;
      if (kind === "easy") setEasyVolume(row);
      else setFlexVolume(row);
    });
    void loadEasyDominance().then((ratio) => {
      if (live) setDominance(ratio);
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div
      className="home"
      style={{
        ["--home-gold" as string]: wash.gold,
        ["--home-light" as string]: wash.light,
        ["--home-touch" as string]: wash.touch,
        ["--home-gx" as string]: `${wash.x}%`,
        ["--home-gy" as string]: `${wash.y}%`,
      }}
    >
      <div className="home-glow" aria-hidden />
      <div className="home-field" data-parallax="0.08" aria-hidden />

      <section className="home-hero" aria-label="Flex dashboard">
        <div className="home-hero__mesh" aria-hidden />
        <div className="home-hero__wash" aria-hidden />
        <div className="home-hero__top">
          <h1 className="home-hero__title">
            <span className="home-hero__name">Your Token</span>
            <span className="home-hero__line" key={turn}>
              {LINES[turn]}
            </span>
          </h1>
          <DropPool />
        </div>
        <div className="home-dash">
          <div className="home-dash__lead">
            <Link className="btn btn-primary home-trade" to="/leaderboard">
              Trade now
              <ArrowUpRight aria-hidden size={18} strokeWidth={2.25} />
            </Link>
            <p className="home-dash__blurb">
              Locked by EASY, XPR, and XBTC. The full supply is priced and protected on Alcor. Trade day 1.
            </p>
          </div>
          <div className="home-dash__stats">
            <div className="home-stat">
              <div className="home-stat__label">24h EASY volume</div>
              <div className="home-stat__value">
                <VolumeFigure row={easyVolume} />
              </div>
            </div>
            <div className="home-stat">
              <div className="home-stat__label">24h Flex volume</div>
              <div className="home-stat__value">
                <VolumeFigure row={flexVolume} />
              </div>
            </div>
            <div className="home-stat home-stat--gauge">
              <div className="home-stat__label">EASY volume on Alcor vs all other tokens combined</div>
              <div className="home-stat__value">
                {dominance == null ? (
                  <span className="home-stat__figure">
                    <Pulse className="home-stat__tick" />
                  </span>
                ) : (
                  <ShareGauge ratio={dominance} label="EASY volume on Alcor vs all other tokens combined" />
                )}
              </div>
            </div>
            <div className="home-stat">
              <div className="home-stat__label">Tokens launched</div>
              <div className="home-stat__value home-stat__pair">
                {counts ? (
                  <>
                    <span>{countText(counts.launched)}</span>
                    <span className="home-stat__side">
                      <span className="home-stat__side-n">{countText(counts.presale)}</span>
                      <span className="home-pre">PRE</span>
                    </span>
                  </>
                ) : (
                  <Pulse className="mt-1 h-7 w-16" />
                )}
              </div>
            </div>
            <div className="home-stat">
              <div className="home-stat__label">Holders</div>
              <div className="home-stat__value">
                {counts ? countText(counts.holders) : <Pulse className="mt-1 h-7 w-12" />}
              </div>
            </div>
            <div className="home-stat">
              <div className="home-stat__label">24h EASY / Flex tax / Alcor</div>
              <div className="home-stat__value">
                {counts ? (
                  <span className="home-stat__trio">
                    <span className="home-stat__bit" tabIndex={0} data-tip="EASY">
                      {countText(counts.easy24)}
                    </span>
                    <span className="home-stat__slash">/</span>
                    <span className="home-stat__bit" tabIndex={0} data-tip="Flex tax">
                      {countText(counts.flex24)}
                    </span>
                    <span className="home-stat__slash">/</span>
                    <span className="home-stat__bit" tabIndex={0} data-tip="Alcor">
                      {countText(counts.tx24)}
                    </span>
                  </span>
                ) : (
                  <Pulse className="mt-1 h-7 w-24" />
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <HoloStrip />

      {BENEFITS.map((item, i) => {
        const side = i % 2 === 0 ? "a" : "b";
        return (
          <article
            key={item.id}
            id={item.id}
            className={`home-spread home-spread--${side}`}
          >
            <div className="home-spread__plate" style={plateStyle(plates[i])}>
              <img className="home-art" src={item.image} alt="" />
            </div>
            <h2 className="home-spread__title">{item.title}</h2>
            <div className="home-spread__body">
              <p>{item.body}</p>
              {"href" in item && item.href ? (
                <a className="home-cta home-spread__cta" href={item.href} target="_blank" rel="noreferrer">
                  {item.hrefLabel}
                </a>
              ) : null}
            </div>
          </article>
        );
      })}

      <section className="home-close">
        <div className="home-close__plate">
          <img className="home-art" src="/home/prepare-for-liftoff.jpg" alt="Prepare for liftoff" />
        </div>
        <h2 className="home-close__title">Prepare for Liftoff</h2>
        <p className="home-close__body">Create the token, fill the pool, lock it, and liftoff.</p>
        <Link className="home-cta" to="/launch">
          Launch your token
        </Link>
      </section>
    </div>
  );
}
