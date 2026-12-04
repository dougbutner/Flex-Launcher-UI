const MAX_BYTES = 1_048_576;
const MIN_PX = 256;
const MAX_PX = 1024;

function rasterSize(file: File): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read the image."));
    };
    img.src = url;
  });
}

export async function validateTokenLogo(file: File): Promise<string | null> {
  const type = file.type.toLowerCase();
  if (type !== "image/png" && type !== "image/svg+xml") return "Use a square PNG or SVG.";
  if (file.size > MAX_BYTES) return "Keep the image under 1 MB.";
  if (type === "image/svg+xml") return null;
  try {
    const { w, h } = await rasterSize(file);
    if (w !== h) return "Logo must be square.";
    if (w < MIN_PX || w > MAX_PX) return `PNG must be ${MIN_PX}-${MAX_PX}px.`;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid image.";
  }
  return null;
}

export function validImageUrl(value: string) {
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Keep a public image URL. A dev-machine `/tokens/` file stays on this site. Other loopback URLs are dropped. */
export function imageSrc(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  let path = "";
  if (raw.startsWith("/") && !raw.startsWith("//")) path = raw;
  else {
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      const host = u.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
        if (!u.pathname.startsWith("/tokens/")) return "";
        path = `${u.pathname}${u.search}`;
      } else return raw;
    } catch {
      return "";
    }
  }
  const file = path.slice(path.lastIndexOf("/") + 1);
  if (file === "XXRP.png" || file.startsWith("XXRP.png?")) return "/tokens/xtokenpng/512holoxtokens/XXRP.png";
  const big = "/tokens/holoxtokens/";
  if (path.startsWith(big)) return `/tokens/xtokens/${path.slice(big.length)}`;
  return path;
}
