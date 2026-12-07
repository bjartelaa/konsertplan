import { test } from "node:test";
import assert from "node:assert/strict";
import { grenseBehov, kontrollMotArbeidsboka, kontrollNaa, bunnOppdelt, beregnAlle, naaverdiMedMaanedsrente } from "../src/motor.js";
import { standardSesong } from "../src/standard-2027.js";

const r0 = x => Math.round(x);

test("kontroll mot arbeidsboka: alle fire linjene er OK for A, B og C", () => {
  const k = kontrollMotArbeidsboka(standardSesong());
  assert.equal(k.length, 4);
  for (const rad of k) assert.ok(rad.ok, rad.navn);
  const g = Object.fromEntries(k.map(x => [x.id, x.per]));
  assert.equal(r0(g.ingenSalg.C.konsertplan), -810000);
  assert.equal(r0(g.utsolgt.C.konsertplan), 731520);
});

test("grensetest: behov for C er 810 000 uten salg og 189 000 når det er utsolgt hver kveld", () => {
  const regn = f => { const d = standardSesong(); d.sesong.etterspoerselsfaktor = f; return beregnAlle(d.sesong, d.saler, d.program).altI.C; };
  assert.equal(r0(regn(0).behov), 810000);
  assert.equal(r0(regn(10).behov), 189000);
});

test("kontroll nå: alt henger sammen i casen og i alle scenarioene, også med månedskonvensjonen", () => {
  for (const endring of [{}, { etterspoerselsfaktor: 0.8 }, { pakke: 66000 }, { konvensjon: "maaned" }, { oppgjorEtter: 2 }, { uforutsett: 5000, markedsforing: 24000 }]) {
    const d = standardSesong(); Object.assign(d.sesong, endring);
    const k = kontrollNaa(d.sesong, d.saler, d.program);
    for (const rad of k.rader) assert.ok(rad.ok, `${rad.navn} ${JSON.stringify(endring)}`);
  }
});

test("kontroll nå: egen plan kommer med når programmet blander saler", () => {
  const d = standardSesong();
  for (const k of d.program) if ([2, 3, 7, 8, 11].includes(k.nr)) { k.salId = "A"; k.oppsett = "sitte"; }
  const k = kontrollNaa(d.sesong, d.saler, d.program);
  assert.deepEqual(k.planer.map(p => p.id), ["A", "B", "C", "egen"]);
  for (const rad of k.rader) assert.ok(rad.ok, rad.navn);
});

test("NPV med månedsrente gir arbeidsbokas nåverdi for C", () => {
  const d = standardSesong();
  const C = beregnAlle(d.sesong, d.saler, d.program).altI.C;
  assert.ok(Math.abs(naaverdiMedMaanedsrente(d.sesong, C.cf) - 173786.742693) < 0.01);
});

test("rimelighet: bunnen for C er februar, 300 000 i pakker minus 92 004 inn etter leie pluss 8 700 i utgifter", () => {
  const d = standardSesong();
  const b = bunnOppdelt(beregnAlle(d.sesong, d.saler, d.program).altI.C);
  assert.equal(b.t, 2);
  assert.equal(r0(b.pakke), 300000);
  assert.equal(r0(b.oppgjor - b.leie), 92004);
  assert.equal(r0(b.utgift), 8700);
  assert.equal(r0(b.pakke - b.oppgjor + b.leie + b.utgift + b.annet), 216696);
});

test("grenseBehov: behovet i ytterpunktene for A, B og C", () => {
  const g = grenseBehov(standardSesong());
  assert.deepEqual(["A", "B", "C"].map(id => [r0(g[id].ingenSalg), r0(g[id].utsolgt)]), [[828000, 203000], [895000, 294000], [810000, 189000]]);
});
