import { describe, expect, it } from "vitest";
import { CARD_DEFAULTS, IMAGE_SCHEMA, cardTemplate, logoSrcs, usesPrintedFace } from "@/config/holoCards";

describe("holo cards", () => {
  it("uses the token logo for a holo release", () => {
    expect(logoSrcs("HOLOXRP")[0]).toBe("/tokens/xtokenpng/512holoxtokens/XXRP.png");
    expect(logoSrcs("EASY")[0]).toBe("/tokens/xtokenpng/512holoxtokens/EASY.png");
  });

  it("copies the web4 image schema", () => {
    expect(IMAGE_SCHEMA.find((field) => field.name === "img")?.type).toBe("ipfs");
    expect(IMAGE_SCHEMA.find((field) => field.name === "timestamp")?.type).toBe("int64");
    expect(IMAGE_SCHEMA.find((field) => field.name === "geotag")?.type).toBe("string");
    expect(IMAGE_SCHEMA.find((field) => field.name === "rarity")?.type).toBe("string");
    expect(IMAGE_SCHEMA.map((field) => field.name)).toContain("nsfw");
  });

  it("copies a template object for this card", () => {
    const now = new Date("2026-12-05T13:10:00.000Z");
    const row = cardTemplate(CARD_DEFAULTS, "https://flex.example/cards", now);
    expect(row.name).toBe("EASY Ace");
    expect(row.img).toBe("");
    expect(row.rarity).toBe("Mythic");
    expect(row.generative).toBe(false);
    expect(row.nsfw).toBe(false);
    expect(row.format).toBe("Playing card");
    expect(row.timestamp).toBe(Math.floor(now.getTime() / 1000));
    expect(row.date).toBe("2026-12-05");
    expect(row.year).toBe(2026);
    expect(row.month).toBe("December");
    expect(row.day).toBe(5);
    expect(row.link).toBe("https://flex.example/cards");
  });

  it("keeps the printed face until a setting moves", () => {
    expect(usesPrintedFace(CARD_DEFAULTS)).toBe(true);
    expect(usesPrintedFace({ ...CARD_DEFAULTS, pattern: "hex" })).toBe(false);
    expect(usesPrintedFace({ ...CARD_DEFAULTS, layers: { ...CARD_DEFAULTS.layers, edition: false } })).toBe(false);
  });
});
