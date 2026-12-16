// The next shipment: what an amount of crowns takes of each material, what
// is in stock, and what to order, in the packs it comes in (barrels,
// pallets). Used by the Calculator (/ops/calculator). Pure: shared by the
// page and the unit tests.
import { CROWNS_PER_BOX, CROWNS_PER_SHEET, PASSES_PER_STILLAGE, type Plant } from "./calculator.ts";

export type PlanMaterial = { id: string; name: string; unit: string; onHand: number; basis: string | null; rate: number | null };

export type PlanRow = {
  id: string;
  name: string;
  unit: string;
  /** Which sheets it goes on: all, or only those with that base coat. */
  scope: "all" | "white" | "transparent";
  /** What the crowns take at the usage rate. */
  need: number;
  /** The wastage held on top of it. */
  wastage: number;
  onHand: number;
  /** Needed plus wastage, less what is in stock (0 or more); all of it when stock isn't counted. */
  toOrder: number;
  /** What to order in its packs, rounded up: e.g. 41 barrels of 200 kg. */
  packs: { count: number; size: number; label: string } | null;
};

/** How a material comes, by its usual name: tinplate on pallets, coatings in barrels, PVC-free in units of about 600 kg. */
export function packOf(name: string): { size: number; label: string } | null {
  const k = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (k.startsWith("tinplate") || k.includes("tinfreesteel")) return { size: 1390, label: "pallets of about 1,390 sheets" };
  if (k.includes("whitebasecoat") || k.includes("basecoatwhite")) return { size: 250, label: "barrels of 250 kg" };
  if (k.includes("transparentbasecoat") || k.includes("basecoattransparent")) return { size: 250, label: "barrels of 250 kg" };
  if (k.includes("varnish") || k.includes("lacquer")) return { size: 200, label: "barrels of 200 kg" };
  if (k.includes("pvcfree") || k.includes("linercompound")) return { size: 600, label: "units of about 600 kg" };
  return null;
}

/** Sheets a material is used on, as the share of all the sheets: base coats only on their own brands' sheets. */
const scopeOf = (basis: string): PlanRow["scope"] => (basis === "white_base_coat_sheet" ? "white" : basis === "transparent_base_coat_sheet" ? "transparent" : "all");

const SHEET_BASES = new Set(["sheet_in", "sheet_printed", "base_coat_sheet", "white_base_coat_sheet", "transparent_base_coat_sheet", "varnish_sheet", "lacquer_sheet"]);

/**
 * What `crowns` good crowns take of each material with a usage rate, and
 * what to order: that plus `wastagePct` (the wastage expected, on every
 * material), less what is in stock when `countStock`. `whiteShare` (0 to 1)
 * is the part of the sheets that get the white base coat; the rest get the
 * transparent (one coat a sheet).
 */
export function orderPlan(
  materials: PlanMaterial[],
  plant: Plant,
  opts: { crowns: number; wastagePct: number; whiteShare: number; countStock: boolean },
): PlanRow[] {
  const crowns = Math.max(0, opts.crowns || 0);
  const sheets = crowns / CROWNS_PER_SHEET;
  const stillages = plant.stillage_sheets > 0 ? sheets / plant.stillage_sheets : 0;
  const white = Math.min(1, Math.max(0, opts.whiteShare));
  const waste = Math.min(100, Math.max(0, opts.wastagePct || 0)) / 100;
  const rows: PlanRow[] = [];
  for (const m of materials) {
    const rate = Number(m.rate ?? 0);
    if (!m.basis || !(rate > 0)) continue;
    const scope = scopeOf(m.basis);
    const share = scope === "white" ? white : scope === "transparent" ? 1 - white : 1;
    let need: number;
    if (SHEET_BASES.has(m.basis)) need = sheets * share * rate;
    else if (m.basis === "oven_pass") need = stillages * PASSES_PER_STILLAGE * rate;
    else if (m.basis === "thousand_crowns") need = (crowns / 1000) * rate;
    else if (m.basis === "box") need = (crowns / CROWNS_PER_BOX) * rate;
    else continue;
    const wastage = need * waste;
    const onHand = Math.max(0, Number(m.onHand) || 0);
    const toOrder = Math.max(0, opts.countStock ? need + wastage - onHand : need + wastage);
    const pack = packOf(m.name);
    rows.push({
      id: m.id,
      name: m.name,
      unit: m.unit,
      scope,
      need,
      wastage,
      onHand,
      toOrder,
      packs: pack && toOrder > 0 ? { count: Math.ceil(toOrder / pack.size - 1e-9), size: pack.size, label: pack.label } : null,
    });
  }
  return rows;
}

export type InkUseRecord = { sheets: number; inks: Record<string, number> | null };

/**
 * Grams of each ink a sheet took on average, from what printing used (sheets
 * through the printer, good and spoiled): ink id → grams per sheet.
 */
export function inkPerSheet(records: InkUseRecord[]): Map<string, number> {
  let sheets = 0;
  const grams = new Map<string, number>();
  for (const r of records) {
    sheets += Math.max(0, Number(r.sheets) || 0);
    for (const [id, g] of Object.entries(r.inks ?? {})) grams.set(id, (grams.get(id) ?? 0) + Math.max(0, Number(g) || 0));
  }
  const out = new Map<string, number>();
  if (sheets <= 0) return out;
  for (const [id, g] of grams) if (g > 0) out.set(id, g / sheets);
  return out;
}

/**
 * Without printing history: an average brand. For each ink, its grams per
 * sheet summed over the brands that have ink rates, over the number of
 * those brands.
 */
export function inkPerSheetFromRates(rates: { brand_id: string; material_id: string; g_per_sheet: number | string }[]): Map<string, number> {
  const brands = new Set(rates.filter((r) => Number(r.g_per_sheet) > 0).map((r) => r.brand_id));
  const out = new Map<string, number>();
  if (brands.size === 0) return out;
  for (const r of rates) {
    const g = Number(r.g_per_sheet);
    if (g > 0) out.set(r.material_id, (out.get(r.material_id) ?? 0) + g / brands.size);
  }
  return out;
}

/**
 * The inks on the UV ink order request to Pengkuo (IOR-2026-001, 16 Dec
 * 2026), in its order. The Next shipment lists these first, always, in this
 * order, so the plan reads line for line against the order request.
 * `num` is the number in the item code; `colour` a word the ink's name has.
 */
export const ORDER_REQUEST_INKS = [
  { code: "UV-H4003", label: "Opaque White", num: "4003", colour: "white" },
  { code: "UV-4105", label: "White", num: "4105", colour: "white" },
  { code: "UV-H1022", label: "Transparent Yellow", num: "1022", colour: "yellow" },
  { code: "UV-H9208", label: "Bright Red", num: "9208", colour: "red" },
  { code: "UV-H5001", label: "Four-Colour Black", num: "5001", colour: "black" },
  { code: "UV-60", label: "Green", num: "60", colour: "green" },
  { code: "UV-H3401", label: "Four-Colour Blue", num: "3401", colour: "blue" },
  { code: "UV-28 (H-28)", label: "Orange", num: "28", colour: "orange" },
  { code: "UV-H7001", label: "Purple", num: "7001", colour: "purple" },
] as const;

export type InkMaterial = { id: string; ink_name: string | null; part_no: string | null; on_hand: number | string };

/** The words and numbers of a name or part number: "Four-colour Black UV-H5001" → four, colour, black, uv, h, 5001. */
const tokens = (s: string | null): string[] => (s ?? "").toLowerCase().match(/[a-z]+|\d+/g) ?? [];

export type OrderInk = {
  /** The ink's material, or null when it isn't in Inventory. */
  id: string | null;
  code: string;
  label: string;
  onHandKg: number;
  /** Grams a sheet, or null when there is none yet (no printing recorded and no brand rate). */
  gPerSheet: number | null;
};

/**
 * The order request's inks, in its order, each matched to its material in
 * Inventory: by the number in the part number (UV-H5001 → 5001), else by the
 * name's colour and number ("Black 5001"). Then `rest`: the other inks that
 * have grams a sheet, which printing also uses but the order request leaves out.
 */
export function orderRequestInks(materials: InkMaterial[], perSheet: Map<string, number>): { listed: OrderInk[]; rest: InkMaterial[] } {
  const inks = materials.filter((m) => m.ink_name);
  const used = new Set<string>();
  const listed = ORDER_REQUEST_INKS.map((o) => {
    const byPart = inks.filter((m) => !used.has(m.id) && tokens(m.part_no).includes(o.num));
    const byName = inks.filter((m) => !used.has(m.id) && !m.part_no && tokens(m.ink_name).includes(o.num) && tokens(m.ink_name).includes(o.colour));
    // The part-number match first; among several, the one with grams a sheet, then the most in stock.
    const pick = [...byPart, ...byName].sort(
      (a, b) =>
        Number(tokens(b.part_no).includes(o.num)) - Number(tokens(a.part_no).includes(o.num)) ||
        Number(perSheet.has(b.id)) - Number(perSheet.has(a.id)) ||
        Number(b.on_hand) - Number(a.on_hand),
    )[0];
    if (pick) used.add(pick.id);
    return {
      id: pick?.id ?? null,
      code: o.code,
      label: o.label,
      onHandKg: Number(pick?.on_hand ?? 0) || 0,
      gPerSheet: pick && perSheet.has(pick.id) ? perSheet.get(pick.id)! : null,
    };
  });
  const rest = inks.filter((m) => !used.has(m.id) && perSheet.has(m.id));
  return { listed: applyWhiteBlend(listed), rest };
}

/**
 * The white printed on the press is one blend: 3 cans of Opaque White
 * UV-H4003 to 1 can of White UV-4105 (same can size, so 3 to 1 by weight).
 */
export const WHITE_BLEND = { opaque: { code: "UV-H4003", parts: 3 }, white: { code: "UV-4105", parts: 1 } } as const;
export const WHITE_BLEND_NOTE = "Opaque White and White are mixed 3 cans to 1 for printing, so the white is split 75% Opaque White, 25% White.";

/**
 * The white a sheet takes, whichever of the two it was recorded under, split
 * into the blend: 3/4 Opaque White, 1/4 White. Left as it is when neither has
 * grams a sheet.
 */
export function applyWhiteBlend(listed: OrderInk[]): OrderInk[] {
  const opaque = listed.find((i) => i.code === WHITE_BLEND.opaque.code);
  const white = listed.find((i) => i.code === WHITE_BLEND.white.code);
  if (!opaque || !white || (opaque.gPerSheet == null && white.gPerSheet == null)) return listed;
  const total = (opaque.gPerSheet ?? 0) + (white.gPerSheet ?? 0);
  const parts = WHITE_BLEND.opaque.parts + WHITE_BLEND.white.parts;
  return listed.map((i) =>
    i === opaque ? { ...i, gPerSheet: (total * WHITE_BLEND.opaque.parts) / parts } : i === white ? { ...i, gPerSheet: (total * WHITE_BLEND.white.parts) / parts } : i,
  );
}
