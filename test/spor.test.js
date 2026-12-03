// Spor endringen: kjeden fra én forutsetning til rådet skal treffe arbeidsboka (MET3/eksamen/endre-forutsetning.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sporEndring, sesongOppstilling } from "../src/motor.js";
import { standardSesong } from "../src/standard-2027.js";

const r0 = x => Math.round(x);
const spor = (felt, verdi) => {
  const d = standardSesong();
  const fra = d.sesong[felt];
  d.sesong[felt] = verdi;
  return sporEndring(d.sesong, d.saler, d.program, felt, fra);
};
const sal = (sp, id) => sp.saler.find(s => s.id === id);

test("pakke 63 000: C mister 35 650 i nåverdi, trenger 261 361 ved lav etterspørsel, og rådet blir avstå", () => {
  const sp = spor("pakke", 63000);
  const C = sal(sp, "C");
  assert.equal(r0(C.foer.nv), 173787);
  assert.equal(r0(C.etter.nv), 138137);
  assert.equal(r0(C.etter.behov), 231696);
  assert.equal(r0(C.behovLavFoer), 240361);
  assert.equal(r0(C.behovLavEtter), 261361);
  assert.equal(sp.valgFoer, "C");
  assert.equal(sp.valgEtter, "avstaa");
  // Pakken per konsert: 60 000 før, 63 000 nå, og bidraget faller like mye
  assert.equal(C.foer.perKonsert[0].pakke, 60000);
  assert.equal(C.etter.perKonsert[0].pakke, 63000);
  assert.equal(r0(C.foer.perKonsert[0].bidrag - C.etter.perKonsert[0].bidrag), 3000);
});

test("ramme 300 000: ingen betalinger endres, rådet står på C", () => {
  const sp = spor("ramme", 300000);
  for (const s of sp.saler) {
    assert.equal(r0(s.foer.nv), r0(s.etter.nv));
    assert.deepEqual(s.foer.saldo.map(r0), s.etter.saldo.map(r0));
  }
  assert.equal(sp.valgFoer, "C");
  assert.equal(sp.valgEtter, "C");
});

test("salg 90 %: tallene som i arbeidsboka, og testen for lav etterspørsel står fast på 80 % av 2026", () => {
  const sp = spor("etterspoerselsfaktor", 0.9);
  assert.deepEqual(["A", "B", "C"].map(id => r0(sal(sp, id).etter.nv)), [12909, 101317, 92272]);
  assert.deepEqual(["A", "B", "C"].map(id => r0(sal(sp, id).etter.behov)), [242560, 344260, 225026]);
  assert.equal(sp.lavFoer, 0.8);
  assert.equal(sp.lavEtter, 0.8);
  // Som arbeidsboka (D14) og forhåndssvaret: rådet står på C, og C trenger 240 361 ved 80 % uansett salget nå
  assert.equal(sp.valgFoer, "C");
  assert.equal(sp.valgEtter, "C");
  assert.equal(r0(sal(sp, "C").behovLavEtter), 240361);
});

test("salg 80 %: løypa viser scenarioet Lav etterspørsel fra innleveringen", () => {
  const sp = spor("etterspoerselsfaktor", 0.8);
  const C = sal(sp, "C");
  assert.equal(r0(C.etter.nv), 2157);
  assert.equal(r0(C.etter.behov), 240361);
  assert.equal(r0(C.behovLavEtter), 240361);
  assert.equal(sp.valgEtter, "C");
});

test("to endringer: «før» er verdien i casen for feltet som spores, med resten som nå", () => {
  const d = standardSesong();
  d.sesong.etterspoerselsfaktor = 0.9;
  d.sesong.pakke = 63000;
  const sp = sporEndring(d.sesong, d.saler, d.program, "pakke", 60000);
  const C = sal(sp, "C");
  // Før = 90 % salg og pakke 60 000, altså ikke casen (173 787)
  assert.equal(r0(C.foer.nv), 92272);
  assert.equal(r0(C.foer.behov), 225026);
  assert.ok(C.etter.nv < C.foer.nv);
});

test("uendret forutsetning: før og nå er like, og rådet er C", () => {
  const d = standardSesong();
  const sp = sporEndring(d.sesong, d.saler, d.program, "pakke", 60000);
  assert.equal(sp.fra, sp.til);
  assert.equal(r0(sal(sp, "C").etter.nv), 173787);
  assert.equal(r0(sal(sp, "C").behovLavEtter), 240361);
  assert.deepEqual([sp.valgFoer, sp.valgEtter], ["C", "C"]);
});

test("sesongen samlet: linjene summerer til netto, C i casen gir 180 480, og pakke 63 000 koster 36 000", () => {
  const d = standardSesong();
  const sp = spor("pakke", 63000);
  const C = sal(sp, "C");
  const foer = sesongOppstilling(C.foer, { ...d.sesong }), naa = sesongOppstilling(C.etter, { ...d.sesong, pakke: 63000 });
  for (const o of [foer, naa]) {
    assert.equal(r0(Object.values(o.linjer).reduce((a, b) => a + b, 0)), r0(o.netto));
    assert.equal(r0(o.netto), r0(o === foer ? C.foer.netto : C.etter.netto));
  }
  assert.equal(r0(foer.netto), 180480);
  assert.equal(r0(foer.linjer.pakke), -720000);
  assert.equal(r0(naa.linjer.pakke - foer.linjer.pakke), -36000);
  assert.equal(r0(naa.netto - foer.netto), -36000);
  assert.equal(foer.linjer.billettinntekt, foer.billetter * 350);
  assert.equal(foer.linjer.gebyr, -foer.billetter * 10);
});
