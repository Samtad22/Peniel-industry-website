import { test } from "node:test";
import assert from "node:assert/strict";
import { inkPerSheet, inkPerSheetFromRates, orderPlan, packOf, type PlanMaterial } from "../../lib/order-plan.ts";

const plant = { stillage_sheets: 1400, press_per_hour: 270_000, shift_hours: 8 };
const m = (name: string, unit: string, onHand: number, basis: string | null, rate: number | null): PlanMaterial => ({ id: name, name, unit, onHand, basis, rate });
const materials = [
  m("Tinplate sheet 0.23 mm", "sheets", 714_077, "sheet_in", 1),
  m("Varnish", "L", 5800, "varnish_sheet", 0.015),
  m("Adhesive lacquer", "kg", 8400, "lacquer_sheet", 0.015),
  m("White base coat", "kg", 7000, "white_base_coat_sheet", 0.0275),
  m("Transparent base coat", "kg", 1800, "transparent_base_coat_sheet", 0.00714),
  m("PVC-free liner compound", "kg", 90_600, "thousand_crowns", 0.173),
  m("Box", "boxes", 64_105, "box", 1),
  m("Polybag", "polybags", 605_500, "box", 1),
  m("Plaster", "pcs", 150, null, null),
];
const by = (rows: ReturnType<typeof orderPlan>) => Object.fromEntries(rows.map((r) => [r.name, r]));

test("500 million crowns: what each material takes and what to order, in packs", () => {
  const rows = by(orderPlan(materials, plant, { crowns: 500_000_000, wastagePct: 0, whiteShare: 0.5, countStock: true }));
  // 500M / 702 = 712,251 sheets.
  const sheets = 500_000_000 / 702;
  assert.ok(Math.abs(rows["Tinplate sheet 0.23 mm"].need - sheets) < 1e-6);
  assert.equal(rows["Tinplate sheet 0.23 mm"].toOrder, 0, "714,077 on hand is enough");
  assert.equal(rows["Tinplate sheet 0.23 mm"].packs, null);
  // Varnish 15 g a sheet: 10,684 kg; 5,800 on hand → 4,884 to order = 25 barrels of 200.
  assert.ok(Math.abs(rows.Varnish.need - sheets * 0.015) < 1e-6);
  assert.deepEqual(rows.Varnish.packs, { count: 25, size: 200, label: "barrels of 200 kg" });
  // Half the sheets white: 356,125 × 27.5 g = 9,793 kg; 7,000 on hand → 2,793 = 12 barrels of 250.
  assert.equal(rows["White base coat"].scope, "white");
  assert.ok(Math.abs(rows["White base coat"].need - (sheets / 2) * 0.0275) < 1e-6);
  assert.deepEqual(rows["White base coat"].packs?.count, 12);
  // PVC-free at 173 mg a crown: 500,000 × 0.173 = 86,500 kg; 90,600 on hand is enough.
  assert.ok(Math.abs(rows["PVC-free liner compound"].need - 86_500) < 1e-6);
  assert.equal(rows["PVC-free liner compound"].toOrder, 0);
  // Boxes and polybags: 50,000, both enough in stock.
  assert.equal(rows.Box.need, 50_000);
  assert.equal(rows.Box.toOrder, 0);
  // No rate: not on the plan.
  assert.equal(rows.Plaster, undefined);
});

test("the wastage held goes on top of what is needed, on every material; the whole amount without stock", () => {
  const rows = by(orderPlan(materials, plant, { crowns: 500_000_000, wastagePct: 10, whiteShare: 0.5, countStock: true }));
  // PVC-free: 86,500 kg + 10% = 95,150 kg; 90,600 on hand → 4,550 kg = 8 units of about 600 kg.
  const pvc = rows["PVC-free liner compound"];
  assert.ok(Math.abs(pvc.wastage - 8650) < 1e-6);
  assert.ok(Math.abs(pvc.toOrder - 4550) < 1e-6);
  assert.equal(pvc.packs?.count, 8);
  // Tinplate: 712,251 + 10% = 783,476 sheets; 714,077 on hand → 69,399 to order = 50 pallets.
  const tin = rows["Tinplate sheet 0.23 mm"];
  assert.ok(Math.abs(tin.toOrder - ((500_000_000 / 702) * 1.1 - 714_077)) < 1e-6);
  assert.equal(tin.packs?.count, 50);
  // Without taking stock off: the whole amount with wastage.
  const all = by(orderPlan(materials, plant, { crowns: 702_000, wastagePct: 10, whiteShare: 0.25, countStock: false }));
  assert.ok(Math.abs(all["Tinplate sheet 0.23 mm"].toOrder - 1100) < 1e-9);
  assert.ok(Math.abs(all["Transparent base coat"].need - 1000 * 0.75 * 0.00714) < 1e-9);
  assert.ok(Math.abs(all.Box.toOrder - 77.22) < 1e-9);
});

test("packs by name", () => {
  assert.equal(packOf("Tinplate sheet 0.23 mm")?.size, 1390);
  assert.equal(packOf("Adhesive lacquer")?.size, 200);
  assert.equal(packOf("Base coat lacquer 901")?.size, 200);
  assert.equal(packOf("Transparent base coat")?.size, 250);
  assert.equal(packOf("Box"), null);
});

test("ink a sheet takes: from printing, else an average brand", () => {
  const h = inkPerSheet([
    { sheets: 1000, inks: { a: 800, b: 200 } },
    { sheets: 1000, inks: { a: 400 } },
    { sheets: 0, inks: null },
  ]);
  assert.deepEqual([...h.entries()], [
    ["a", 0.6],
    ["b", 0.1],
  ]);
  assert.equal(inkPerSheet([]).size, 0);
  const r = inkPerSheetFromRates([
    { brand_id: "x", material_id: "a", g_per_sheet: 1 },
    { brand_id: "y", material_id: "a", g_per_sheet: "0.5" },
    { brand_id: "y", material_id: "b", g_per_sheet: 0.4 },
  ]);
  assert.deepEqual([...r.entries()], [
    ["a", 0.75],
    ["b", 0.2],
  ]);
});

test("the order request's inks, in its order, matched by part number or name", async () => {
  const { orderRequestInks, ORDER_REQUEST_INKS } = await import("../../lib/order-plan.ts");
  const ink = (id: string, ink_name: string, part_no: string | null, on_hand = 0) => ({ id, ink_name, part_no, on_hand });
  const materials = [
    ink("silver", "Silver Paste UV-47", "UV-47", 5),
    ink("h1408", "High Temperature Yellow UV-H1408", "UV-H1408", 70),
    ink("purple", "Purple UV-H7001", "UV-H7001", 50),
    ink("black-old", "Black 5001", null, 0),
    ink("black", "Four-colour Black UV-H5001", "UV-H5001", 44),
    ink("green", "Green UV-60", "UV-60", 8),
    ink("orange", "Orange UV-H28", "UV-H28", 44),
    ink("red-old", "Bright Red UV-6614", "UV-6614", 0),
    ink("red", "Bright Red UV-H9208", "UV-H9208", 100),
    ink("white", "White UV-4105", "UV-4105", 45),
    ink("opaque", "Opaque White UV-H4003", "UV-H4003", 587),
    ink("yellow", "Transparent Yellow UV-H1022", "UV-H1022", 120),
    { id: "varnish", ink_name: null, part_no: "UV-540W", on_hand: 6 },
  ];
  const perSheet = new Map([
    ["opaque", 2.738],
    ["white", 0.652],
    ["yellow", 0.3233],
    ["red", 0.1278],
    ["black", 0.1121],
    ["green", 0.392],
    ["h1408", 0.35],
  ]);
  const { listed, rest } = orderRequestInks(materials, perSheet);
  assert.deepEqual(
    listed.map((i) => i.code),
    ORDER_REQUEST_INKS.map((o) => o.code),
  );
  assert.deepEqual(
    listed.map((i) => i.id),
    ["opaque", "white", "yellow", "red", "black", "green", null, "orange", "purple"],
  );
  assert.equal(listed[0].onHandKg, 587);
  // The white is one blend, 3 Opaque White to 1 White: 2.738 + 0.652 = 3.39 g, split 75/25.
  assert.ok(Math.abs((listed[0].gPerSheet ?? 0) - 3.39 * 0.75) < 1e-9);
  assert.ok(Math.abs((listed[1].gPerSheet ?? 0) - 3.39 * 0.25) < 1e-9);
  // Blue isn't in Inventory here; orange and purple have no grams a sheet yet.
  assert.equal(listed[6].onHandKg, 0);
  assert.equal(listed[7].gPerSheet, null);
  assert.equal(listed[8].gPerSheet, null);
  // Other inks with grams a sheet come after; the 6614 red and silver have none.
  assert.deepEqual(
    rest.map((m) => m.id),
    ["h1408"],
  );
});

test("an ink with no part number matches by colour and number", async () => {
  const { orderRequestInks } = await import("../../lib/order-plan.ts");
  const { listed } = orderRequestInks(
    [
      { id: "b", ink_name: "Blue 3401", part_no: null, on_hand: 10 },
      { id: "g", ink_name: "Green UV60", part_no: null, on_hand: 3 },
      { id: "r", ink_name: "Red 2401", part_no: null, on_hand: 9 },
    ],
    new Map([["b", 0.0044]]),
  );
  assert.equal(listed.find((i) => i.label === "Four-Colour Blue")?.id, "b");
  // "UV60" still reads as green 60.
  assert.equal(listed.find((i) => i.label === "Green")?.id, "g");
  // Red 2401 is another red: Bright Red H9208 stays unmatched rather than wrong.
  assert.equal(listed.find((i) => i.label === "Bright Red")?.id, null);
});

test("the white blend: all white recorded as Opaque White still splits 3 to 1", async () => {
  const { applyWhiteBlend } = await import("../../lib/order-plan.ts");
  const out = applyWhiteBlend([
    { id: "o", code: "UV-H4003", label: "Opaque White", onHandKg: 0, gPerSheet: 4 },
    { id: "w", code: "UV-4105", label: "White", onHandKg: 0, gPerSheet: null },
    { id: "b", code: "UV-H5001", label: "Four-Colour Black", onHandKg: 0, gPerSheet: 0.5 },
  ]);
  assert.deepEqual(
    out.map((i) => i.gPerSheet),
    [3, 1, 0.5],
  );
  // Neither white has a rate: nothing changes.
  const none = applyWhiteBlend([
    { id: "o", code: "UV-H4003", label: "Opaque White", onHandKg: 0, gPerSheet: null },
    { id: "w", code: "UV-4105", label: "White", onHandKg: 0, gPerSheet: null },
  ]);
  assert.deepEqual(
    none.map((i) => i.gPerSheet),
    [null, null],
  );
});
