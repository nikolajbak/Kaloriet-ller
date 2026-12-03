// Enhedstest af blokken »Medicin og kosttilskud« i index.html (ingen browser, intet net).
// Blokken skaeres ud af index.html og koeres i en vm med stubbe for lager, net og DOM.
//   node --test test/medicin.test.mjs
process.env.TZ = "Europe/Copenhagen";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
function skaer(fra, til){
  const a = HTML.indexOf(fra), b = HTML.indexOf(til, a);
  assert.ok(a >= 0 && b > a, "kunne ikke finde " + fra);
  return HTML.slice(a, b);
}
const KODE = skaer("function dagKey(d){", "function langDato")
  + skaer("/* ================= Medicin og kosttilskud", "/* De officielle danske kostraad");

/* Et styrbart Supabase-REST: hvert kald venter, til testen slipper det */
function miljoe(lager = {}){
  const ls = new Map(Object.entries(lager));
  const kald = [];
  const ctx = {
    console, Date, JSON, Math, Object, Array, String, Number, Promise, setTimeout, clearTimeout,
    K_MEDICIN: "kd:medicin", K_MEDTAGET: "kd:medicin-taget", K_MEDKOE: "kd:medicin-koe", K_PUSH: "kd:push",
    S: { skaerm: "indst" },
    laes: (k) => (ls.has(k) ? ls.get(k) : null),
    skriv: (k, v) => { ls.set(k, String(v)); return "ok"; },
    session: () => ({ adgang: "x" }),
    minId: () => "bruger-1",
    synkMaerk: () => {},
    esc: (s) => String(s),
    $: () => null,
    navigator: { onLine: true },
    document: { addEventListener(){}, querySelector(){ return null; } },
    window: { addEventListener(){} },
    sbRest: (sti, o) => new Promise((ok, fejl) => kald.push({ sti, o: o || {}, ok, fejl })),
  };
  vm.createContext(ctx);
  vm.runInContext(KODE, ctx);
  return { ctx, ls, kald };
}
const j = (x) => JSON.parse(JSON.stringify(x));  // vm-arrays har eget prototype
const vent = () => new Promise((r) => setTimeout(r, 0));
async function ventPaa(fn){ for (let i = 0; i < 50 && !fn(); i++) await vent(); assert.ok(fn(), "ventede forgaeves"); }
const PUNKT = { id: "p1", navn: "Levothyroxin", dosis: "", slot: "morgen", dage: [1,2,3,4,5,6,7], paakraevet: true };

test("gammel fritekst: decimalkomma i en dosis deler ikke punktet i to", () => {
  const { ctx } = miljoe();
  const m = ctx.normMedicin({ morgen: { aktiv: true, klokkeslaet: "07:00", beskrivelse: "Melatonin 1,5 mg, D-vitamin" } });
  assert.deepEqual(j(m.punkter.map((p) => p.navn)), ["Melatonin 1,5 mg", "D-vitamin"]);
});

test("gammel fritekst: to enheder, der migrerer de samme data, giver punkterne de samme id'er", () => {
  const raa = { morgen: { aktiv: true, klokkeslaet: "07:00", beskrivelse: "Magnesium, D-vitamin" },
                aften: { aktiv: false, klokkeslaet: "20:00", beskrivelse: "Magnesium" } };
  const a = miljoe().ctx.normMedicin(raa), b = miljoe().ctx.normMedicin(raa);
  assert.ok(a.migreret);
  assert.deepEqual(j(a.punkter.map((p) => p.id)), j(b.punkter.map((p) => p.id)));
  assert.equal(new Set(a.punkter.map((p) => p.id)).size, 3, "id'erne skal vaere unikke");
});

test("gammel fritekst uden indhold og tom liste giver ingen punkter og intet at krydse af", () => {
  const { ctx } = miljoe();
  ctx.S.medicin = ctx.normMedicin({ morgen: { aktiv: true, beskrivelse: "  " } });
  assert.equal(ctx.S.medicin.punkter.length, 0);
  ctx.S.medicin = ctx.normMedicin({ punkter: [] });
  assert.equal(ctx.medMangler().length, 0);
});

test("medicindoegnet: kl. 05:59 hoerer til i gaar, kl. 06:00 til i dag (ogsaa over sommertid)", () => {
  const { ctx } = miljoe();
  assert.equal(ctx.medDag(new Date(2026, 2, 29, 5, 59)), "2026-03-28");  // sommertid begynder 29/3
  assert.equal(ctx.medDag(new Date(2026, 2, 29, 6, 0)), "2026-03-29");
  assert.equal(ctx.medDag(new Date(2026, 0, 1, 0, 30)), "2025-12-31");   // over aarsskiftet
});

test("Fortryd, mens afkrydsningen er undervejs til skyen, naar ogsaa frem", async () => {
  const { ctx, kald } = miljoe({ "kd:medicin": JSON.stringify({ punkter: [PUNKT] }) });
  const dag = ctx.medDag();
  ctx.medSaetTaget(dag, "p1", true);                  // POST sendes
  await ventPaa(() => kald.length === 1);
  ctx.medSaetTaget(dag, "p1", false);                 // Fortryd, mens POST er i luften
  kald[0].ok(null);                                   // POST faerdig
  await ventPaa(() => kald.length === 2);
  assert.equal(kald[1].o.method, "DELETE", "fortrydelsen skal sendes uden at vente paa naeste opstart");
  kald[1].ok(null);
  await ventPaa(() => ctx.medKoe().length === 0);
});

test("en afkrydsning, der naar skyen, mens hentningen er undervejs, forsvinder ikke lokalt", async () => {
  const { ctx, kald } = miljoe({ "kd:medicin": JSON.stringify({ punkter: [PUNKT] }) });
  const dag = ctx.medDag();
  const hent = ctx.medSynkHent();                     // GET sendes (snapshot uden afkrydsning)
  await ventPaa(() => kald.length === 1);
  ctx.medSaetTaget(dag, "p1", true);                  // brugeren krydser af
  await ventPaa(() => kald.length === 2);
  kald[1].ok(null);                                   // POST naar frem og fjernes fra koeen
  await ventPaa(() => ctx.medKoe().length === 0);
  kald[0].ok([]);                                     // det gamle GET-svar lander
  await hent;
  assert.ok(ctx.medTaget(dag).p1, "afkrydsningen maa ikke slettes af et forældet svar");
  assert.equal(ctx.medMangler(dag).length, 0);
});

test("indstillinger fra skyen overskriver ikke et punkt, der er ved at blive redigeret", () => {
  const { ctx } = miljoe({ "kd:medicin": JSON.stringify({ punkter: [PUNKT] }) });
  ctx.S.medicin.punkter.push({ id: "ny", navn: "", dosis: "", slot: "aften", dage: [1,2,3,4,5,6,7], paakraevet: false });
  vm.runInContext('medAaben = "ny"', ctx);
  ctx.medFraSky({ punkter: [PUNKT] });                // synkHent med skyens (aeldre) liste
  assert.ok(ctx.medPunkt("ny"), "punktet under redigering skal blive i listen");
  vm.runInContext("medAaben = null", ctx);
  ctx.medFraSky({ punkter: [PUNKT] });
  assert.equal(ctx.S.medicin.punkter.length, 1, "uden redigering er skyen sandheden");
});
