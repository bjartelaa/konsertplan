import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lesOppgjor, perKonsertNr, rensOrdrer, avstemOppgjor, lesCsv, dekodCsv, kodeTilNr } from "../src/data.js";
import { ORDRER_2026_CSV, OPPGJOR_2026_CSV } from "../src/data-2026.js";
import { standardSesong } from "../src/standard-2027.js";

const fil = f => readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8");

test("innebygd data er lik CSV-filene i data/", () => {
  assert.equal(ORDRER_2026_CSV, fil("flytbillett-ordrer-sceneskift-2026.csv"));
  assert.equal(OPPGJOR_2026_CSV, fil("flytbillett-oppgjor-sceneskift-2026.csv"));
});

test("rensingen gir tallene i arket Kontroller rad 1 til 5", () => {
  const { trinn: t } = rensOrdrer(ORDRER_2026_CSV);
  assert.equal(t.rader, 1791);
  assert.equal(t.renset, 1770);
  assert.equal(t.betalte, 3380);
  assert.equal(t.belop, 1134630);
  assert.equal(t.friBilletter, 71);
  assert.deepEqual([t.ordrerader, t.refusjonsrader, t.avbrutte, t.avbrutteBilletter, t.duplikater, t.duplikatBilletter], [1765, 26, 16, 40, 5, 14]);
});

test("billettveien: 3 577 − 40 − 14 − 72 − 71 = 3 380 (som 2.4 i presentasjonen)", () => {
  const { trinn: t } = rensOrdrer(ORDRER_2026_CSV);
  assert.deepEqual([t.billetterIOrdrene, t.avbrutteBilletter, t.duplikatBilletter, t.refusjonBilletter, t.friBilletter], [3577, 40, 14, 72, 71]);
  assert.equal(t.billetterIOrdrene - t.avbrutteBilletter - t.duplikatBilletter - t.refusjonBilletter - t.friBilletter, t.betalte);
});

test("betalte per konsert er salget i 2026 i programmet, og 11 av 12 stemmer mot oppgjøret (rad 6)", () => {
  const { perKonsert } = rensOrdrer(ORDRER_2026_CSV);
  for (const k of standardSesong().program) assert.equal(perKonsert[`K${String(k.nr).padStart(2, "0")}`].betalte, k.salg2026, `K${k.nr}`);
  const a = avstemOppgjor(perKonsert, OPPGJOR_2026_CSV, 10);
  assert.equal(Object.values(a).filter(x => x.stemmer).length, 11);
  assert.equal(a.K10.avvikBilletter, -2);
  assert.equal(a.K10.avvikBelop, -700);
});

test("samme fil lastet opp som bytes gir samme resultat, også med Windows-linjeskift og Windows-1252", () => {
  const fasit = rensOrdrer(ORDRER_2026_CSV).trinn;
  const crlf = ORDRER_2026_CSV.replace(/\r?\n/g, "\r\n");
  assert.deepEqual(rensOrdrer(dekodCsv(new TextEncoder().encode(crlf))).trinn, fasit);
  // Windows-1252: ø og å er én byte hver, ugyldig som UTF-8
  const latin = Uint8Array.from([...crlf.replace(/^﻿/, "")].map(c => c.charCodeAt(0)));
  assert.deepEqual(rensOrdrer(dekodCsv(latin)).trinn, fasit);
});

test("komma som skilletegn og felt i anførselstegn", () => {
  const t = 'Transaksjon,Konsertkode,Type,Status,Billettype,Antall,"Beløp (kr)"\nA1,K01,Ordre,Fullført,Ordinær,2,700\nA2,K01,Ordre,Fullført,"Ordinær",1,"350"\n';
  const r = rensOrdrer(t);
  assert.equal(r.trinn.betalte, 3);
  assert.equal(r.trinn.belop, 1050);
});

test("oppgjørsfila og en fil uten riktige kolonner gir en tydelig feil", () => {
  assert.match(rensOrdrer(OPPGJOR_2026_CSV).feil, /oppgjørsfila/);
  assert.match(rensOrdrer("a;b\n1;2\n").feil, /mangler kolonnene/);
  assert.match(rensOrdrer("").feil, /tom/);
  assert.match(lesOppgjor("\uFEFF\n", 10).feil, /tom/);
});

test("samme transaksjon med ulikt innhold beholdes med advarsel, like kopier tas bort", () => {
  const hode = "Transaksjon;Konsertkode;Type;Status;Billettype;Antall;Beløp (kr)";
  const r = rensOrdrer([hode, "X1;K13;Ordre;Fullført;Ordinær;2;700", "X1;K13;Ordre;Fullført;Ordinær;2;700", "X1;K13;Ordre;Fullført;Ordinær;3;1050"].join("\n"));
  assert.equal(r.trinn.duplikater, 1);
  assert.equal(r.perKonsert.K13.betalte, 5);
  assert.equal(r.advarsler.length, 1);
  assert.equal(kodeTilNr("K13"), 13);
});

test("lesCsv tåler BOM og tomme linjer", () => {
  const { kolonner, rader } = lesCsv("﻿a;b\n\n1;2\n");
  assert.deepEqual(kolonner, ["a", "b"]);
  assert.equal(rader.length, 1);
});

test("koblingen mot programmet går på konsertnummeret: K1 og K01 er samme konsert", () => {
  const hode = "Transaksjon;Konsertkode;Type;Status;Billettype;Antall;Beløp (kr)";
  const m = perKonsertNr(rensOrdrer([hode, "A;K1;Ordre;Fullført;Ordinær;2;700", "B;K01;Ordre;Fullført;Ordinær;3;1050", "C;K12;Ordre;Fullført;Ordinær;1;350"].join("\n")));
  assert.equal(m.get(1).betalte, 5);
  assert.equal(m.get(12).betalte, 1);
  assert.equal(perKonsertNr(rensOrdrer(ORDRER_2026_CSV)).size, 12);
});

test("oppgjøret: 12 rader, 3 382 billetter regnet fra gebyret og K10 med 422", () => {
  const o = lesOppgjor(OPPGJOR_2026_CSV, 10);
  assert.equal(o.rader.length, 12);
  assert.equal(o.rader.reduce((s, r) => s + r.billetter, 0), 3382);
  const k10 = o.rader.find(r => r.konsert === "K10");
  assert.deepEqual([k10.billetter, k10.belop], [422, 141380]);
  assert.ok(o.kolonner.includes("Utbetalt (kr)"));
});

test("opplastet oppgjør: originalen gir samme avstemming, ordrefila og feil kolonner gir feil, K1 kobles til K01", () => {
  const { perKonsert } = rensOrdrer(ORDRER_2026_CSV);
  const crlf = dekodCsv(new TextEncoder().encode(OPPGJOR_2026_CSV.replace(/\r?\n/g, "\r\n")));
  assert.deepEqual(avstemOppgjor(perKonsert, crlf, 10), avstemOppgjor(perKonsert, OPPGJOR_2026_CSV, 10));
  assert.match(lesOppgjor(ORDRER_2026_CSV, 10).feil, /ordrefila/);
  assert.match(lesOppgjor("a;b\n1;2", 10).feil, /mangler kolonnene/);
  const kort = OPPGJOR_2026_CSV.replace(/^\uFEFF?/, "").split("\n").map((l, i) => i ? l.replace(/^K0(\d)/, "K$1") : l).join("\n");
  const a = avstemOppgjor(perKonsert, kort, 10);
  assert.equal(a.K1.stemmer, true);
  assert.equal(Object.values(a).filter(x => x.stemmer).length, 11);
});

/* ---------- Kanttester (7.12.2026): feil funnet ved gjennomgang ---------- */
const HODE = "Transaksjon;Konsertkode;Type;Status;Billettype;Antall;Beløp (kr)";

test("felt i anførselstegn med linjeskift inni, og tomme ;;;-rader fra Excel, lager ikke ekstra rader", () => {
  const t = [HODE, 'A1;K01;Ordre;Fullført;"Ordinær\nmed linjeskift";2;700', ";;;;;;", "", "A2;K01;Ordre;Fullført;Ordinær;1;350", ";;;;;;"].join("\r\n");
  const r = rensOrdrer(t);
  assert.equal(r.trinn.rader, 2);
  assert.equal(r.trinn.betalte, 3);
  assert.equal(r.rader[1].linje, 6);   // linjenummeret i fila teller linjeskiftet inni feltet og den tomme linja
  assert.deepEqual(r.advarsler, []);
});

test("norske tallformater i beløp og advarsel for tall som ikke kan leses", () => {
  const r = rensOrdrer([HODE, "A1;K01;Ordre;Fullført;Ordinær;2;1 400", 'A2;K01;Ordre;Fullført;Ordinær;1;"1.050,50"', "A3;K01;Ordre;Fullført;Ordinær;1;abc", "A4;K01;Ordre;Fullført;Ordinær;1,5;350"].join("\n"));
  assert.equal(r.trinn.belop, 1400 + 1050.5 + 0 + 350);
  assert.equal(r.advarsler.length, 2);
  assert.match(r.advarsler.join(" "), /beløpet «abc»/);
  assert.match(r.advarsler.join(" "), /ikke et helt tall/);
});

test("konsertkode uten nummer gir advarsel", () => {
  const r = rensOrdrer([HODE, "A1;Ekstra;Ordre;Fullført;Ordinær;2;700"].join("\n"));
  assert.match(r.advarsler.join(" "), /konsertkoden «Ekstra»/);
});

test("refusjoner med positivt antall regnes som negative, med advarsel", () => {
  const r = rensOrdrer([HODE, "A1;K01;Ordre;Fullført;Ordinær;3;1050", "R1;K01;Refusjon;Fullført;Ordinær;1;350"].join("\n"));
  assert.equal(r.trinn.betalte, 2);
  assert.equal(r.trinn.belop, 700);
  assert.equal(r.trinn.refusjonBilletter, 1);
  assert.match(r.advarsler[0], /positivt antall/);
});

test("billettveien går opp også når en refusjon er avbrutt eller duplisert", () => {
  const r = rensOrdrer([HODE, "A1;K01;Ordre;Fullført;Ordinær;4;1400", "R1;K01;Refusjon;Avbrutt;Ordinær;-1;-350",
    "R2;K01;Refusjon;Fullført;Ordinær;-1;-350", "R2;K01;Refusjon;Fullført;Ordinær;-1;-350"].join("\n"));
  const t = r.trinn;
  assert.equal(t.betalte, 3);
  assert.equal(t.billetterIOrdrene - t.avbrutteBilletter - t.duplikatBilletter - t.refusjonBilletter - t.friBilletter, t.betalte);
  assert.equal(t.refusjonBilletter, 1);
});

test("ingen refusjoner gir 0, ikke −0", () => {
  const r = rensOrdrer([HODE, "A1;K01;Ordre;Fullført;Ordinær;2;700"].join("\n"));
  assert.ok(Object.is(r.trinn.refusjonBilletter, 0));
});

test("avstemmingen tåler øre i oppgjøret", () => {
  const per = rensOrdrer([HODE, "A1;K01;Ordre;Fullført;Ordinær;2;700.4"].join("\n")).perKonsert;
  const opp = "Arrangement;Konsertdato;Konsertmåned;Betalt dato;Lokale i 2026;Lokalenavn;Total publikumskapasitet;Fribilletter;Registrert oppmøte;Gebyr (kr);Utbetalt (kr)\nK01;2026-01-16;1;2026-02-05;H01;Verkstedet;320;0;2;20;680,40\n";
  assert.equal(avstemOppgjor(per, opp, 10).K01.stemmer, true);
});

test("anførselstegn midt i et felt er tekst og sluker ikke resten av fila", () => {
  const r = rensOrdrer([HODE, 'A1;K01;Ordre;Fullført;Ordinær 12" stå;2;700', "A2;K01;Ordre;Fullført;Ordinær;1;350", "A3;K02;Ordre;Fullført;Ordinær;1;350"].join("\n"));
  assert.equal(r.trinn.rader, 3);
  assert.equal(r.trinn.betalte, 4);
  assert.deepEqual(r.advarsler, []);
  const u = rensOrdrer([HODE, 'A1;K01;Ordre;Fullført;"Ordinær;2;700', "A2;K01;Ordre;Fullført;Ordinær;1;350"].join("\n"));
  assert.match(u.advarsler[0], /lukkes aldri/);
});
