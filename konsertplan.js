// Generert av scripts/bygg.js fra src/. Rediger kildene, ikke denne fila.
(() => {
"use strict";

// ---- src/motor.js ----
// Regnemotor for Konsertplan. Ingen DOM, ingen avhengigheter.
// Reglene følger oppgaveteksten til MET3 AK2 og skript/fasit.py i arbeidsmappa.
//
// Tidslinje: t = 0 er like før første måned (ikke diskontert). t = 1 er slutten av
// måned 1, og så videre. Siste tidspunkt er måneden etter siste konsert, når
// billettoppgjøret kommer, eller senere hvis en leiebyggekloss forfaller senere.
//
// Per konsert i måned m med N betalte billetter:
//   billettoppgjør   + N × (billettpris − gebyr)      i m + oppgjorEtter (casen: 1, måneden etter)
//   publikumsutgift  − N × utgiftPerBillett          i m
//   pakke, del 1     − pakke × pakkeDel1Andel        i m − 1 (t0 for første måned)
//   pakke, del 2     − pakke × (1 − pakkeDel1Andel)  i m
//   leie             etter salens byggeklosser
//   N = min(forventetSalg × etterspørselsfaktor × salens lokaleeffekt, plasser i salen)
//
// Utvidelser utenfor casen. Alle har standard 0 og gir da casens tall, fordi oppgaveteksten sier at det
// utover postene i tabellen og lokaleleien ikke er andre inntekter eller kostnader:
//   bar              + N × sesong.barPerGjest × sesong.barAndel   i m + oppgjorEtter (gjøres opp som billettene)
//   uforutsett       − sesong.uforutsett                          i m (kostnader pakken ikke dekker)
//   markedsføring    − sesong.markedsforing / antall konserter    i m − 1 (ekstra markedsføring for sesongen, fordelt likt, måneden før)
//   pakke per konsert: pakken for konserten er sesong.pakke + konsert.pakkeAvvik
//
// Byggeklosser for leie (sal.leie er en liste):
//   { type: "perKonsert", belop, naar }                 naar: "konsertmaaned" | "maanedEtter" | "maanedFoer"
//   { type: "andel", andel, minimum, naar }             andel av billettoppgjøret etter gebyr, minst minimum per konsert
//   { type: "engang", belop, tidspunkt }                én betaling for hele sesongen
//   { type: "sesong", belop, plan: [{tidspunkt, andel}] } fast sesongleie med betalingsplan
// Engang og sesong betales én gang hvis salen er i bruk på minst én konsert.

const NAAR = { konsertmaaned: 0, maanedEtter: 1, maanedFoer: -1 };

function kapasitet(sal, oppsett) {
  const k = sal.kapasitet?.[oppsett];
  return typeof k === "number" && k > 0 ? k : null;
}

/** Antall betalte billetter for en konsert i en gitt sal og oppsett. */
function billetter(sesong, konsert, sal, oppsett = konsert.oppsett) {
  const faktor = sesong.etterspoerselsfaktor ?? 1;
  // Lokaleeffekt (arbeidsboka Forutsetninger D52:D54): salget i salen i forhold til etterspørselen.
  // 100 % er Majas premiss, lokalet påvirker ikke salget. Taket i salen gjelder uansett.
  const lokal = sal?.lokaleeffekt ?? 1;
  const onsket = (konsert.forventetSalg ?? 0) * faktor * lokal;
  const kap = kapasitet(sal, oppsett);
  if (kap === null) return { n: 0, onsket, kap: null, kappet: onsket > 0, mulig: false };
  const n = Math.min(onsket, kap);
  return { n, onsket, kap, kappet: onsket > kap, mulig: true };
}

/** Leie som avhenger av konserten (perKonsert og andel), udiskontert. */
function leieForKonsert(sesong, sal, n) {
  const oppgjoer = n * (sesong.billettpris - sesong.gebyr);
  let sum = 0;
  const deler = [];
  for (const b of sal.leie ?? []) {
    if (b.type === "perKonsert") { sum += b.belop; deler.push({ ...b, belop: b.belop }); }
    else if (b.type === "andel") {
      const belop = Math.max(b.minimum ?? 0, (b.andel ?? 0) * oppgjoer);
      sum += belop; deler.push({ ...b, belop, minimumSlaarInn: belop > (b.andel ?? 0) * oppgjoer });
    }
  }
  return { sum, deler };
}

/** Faste leiebetalinger for sesongen (engang og sesong), som liste av {tidspunkt, belop, type}. */
function fasteLeiebetalinger(sal) {
  const ut = [];
  for (const b of sal.leie ?? []) {
    if (b.type === "engang") ut.push({ tidspunkt: b.tidspunkt ?? 0, belop: b.belop, type: b.type });
    else if (b.type === "sesong") for (const p of b.plan ?? []) ut.push({ tidspunkt: p.tidspunkt, belop: b.belop * p.andel, type: b.type });
  }
  return ut;
}

/** Pakken for én konsert: sesongens pakke pluss konsertens avvik (utvidelse, standard 0). */
function pakkeFor(sesong, konsert) {
  return (sesong.pakke ?? 0) + (konsert.pakkeAvvik ?? 0);
}

/** Barinntekt til Sceneskift per betalt billett: omsetning per gjest × Sceneskifts andel (utvidelse, standard 0). */
function barTilSceneskift(sesong) {
  return (sesong.barPerGjest ?? 0) * (sesong.barAndel ?? 0);
}

/** Utvidelsene utenfor casen som er i bruk nå (ulik 0), til merknader i grensesnittet. */
function utvidelserIBruk(sesong, program) {
  const ut = [];
  if (barTilSceneskift(sesong)) ut.push("bar");
  if (sesong.uforutsett) ut.push("uforutsett");
  if (sesong.markedsforing) ut.push("markedsforing");
  if (program.some(k => k.pakkeAvvik)) ut.push("pakkeAvvik");
  return ut;
}

function fastLeieSum(sal) {
  return fasteLeiebetalinger(sal).reduce((s, p) => s + p.belop, 0);
}

function diskonteringsfaktor(sesong, t) {
  const r = sesong.rente ?? 0;
  if (t === 0) return 1;
  return sesong.konvensjon === "maaned" ? 1 / (1 + r / 12) ** t : 1 / (1 + r) ** (t / 12);
}

/** Siste tidspunkt på tidslinja for et program og de salene som brukes. */
function sisteTidspunkt(program, salerIBruk, oppgjorEtter = 1) {
  let T = 1;
  for (const k of program) T = Math.max(T, k.maaned + oppgjorEtter); // oppgjøret kommer i m + oppgjorEtter
  for (const s of salerIBruk) {
    for (const b of s.leie ?? []) {
      if (b.type === "engang") T = Math.max(T, b.tidspunkt ?? 0);
      if (b.type === "sesong") for (const p of b.plan ?? []) T = Math.max(T, p.tidspunkt);
      if ((b.type === "perKonsert" || b.type === "andel") && NAAR[b.naar] === 1) for (const k of program) T = Math.max(T, k.maaned + 1);
    }
  }
  return T;
}

/**
 * Beregner en plan der salVelger(konsert) gir salen for hver konsert.
 * Returnerer kontantstrøm per tidspunkt, saldo, netto, nåverdi, finansieringsbehov og tall per konsert.
 */
function beregnPlan(sesong, saler, program, salVelger) {
  const salAv = new Map(saler.map(s => [s.id, s]));
  const valgt = program.map(k => {
    const s = salVelger(k);
    return typeof s === "string" ? salAv.get(s) : s;
  });
  const salerIBruk = [...new Set(valgt.filter(Boolean))];
  // Måneder fra konserten til billettoppgjøret (Flytbillett). Casen: måneden etter. Forutsetning fra 7.12.2026
  const oppgjorEtter = Math.max(0, Math.round(sesong.oppgjorEtter ?? 1));
  const T = sisteTidspunkt(program, salerIBruk, oppgjorEtter);
  const cf = new Array(T + 1).fill(0);
  const linjer = { billetter: cf.slice(), utgift: cf.slice(), pakke: cf.slice(), leie: cf.slice(), bar: cf.slice(), uforutsett: cf.slice(), markedsforing: cf.slice() };
  const legg = (linje, t, belop) => { const i = Math.max(0, Math.min(T, t)); cf[i] += belop; linjer[linje][i] += belop; };

  const del1 = sesong.pakkeDel1Andel ?? 0.5;
  const barPerBillett = barTilSceneskift(sesong);
  const uforutsett = sesong.uforutsett ?? 0;
  const markedsforing = program.length ? (sesong.markedsforing ?? 0) / program.length : 0;
  const perKonsert = program.map((k, i) => {
    const sal = valgt[i];
    const m = k.maaned;
    const pakke = pakkeFor(sesong, k);
    if (!sal) return { nr: k.nr, sal: null, n: 0, mulig: false, kappet: false, billettnetto: 0, utgift: 0, pakke, leie: 0, bar: 0, uforutsett: 0, markedsforing: 0, bidrag: -pakke };
    const b = billetter(sesong, k, sal);
    const n = b.n;
    const billettnetto = n * (sesong.billettpris - sesong.gebyr);
    const utgift = n * sesong.utgiftPerBillett;
    const bar = n * barPerBillett;
    legg("billetter", m + oppgjorEtter, billettnetto);
    legg("utgift", m, -utgift);
    legg("pakke", m - 1, -pakke * del1);
    legg("pakke", m, -pakke * (1 - del1));
    if (bar) legg("bar", m + oppgjorEtter, bar);
    if (uforutsett) legg("uforutsett", m, -uforutsett);
    if (markedsforing) legg("markedsforing", m - 1, -markedsforing);
    const leie = leieForKonsert(sesong, sal, n);
    for (const d of leie.deler) legg("leie", m + (NAAR[d.naar] ?? 0), -d.belop);
    return { nr: k.nr, sal: sal.id, n, onsket: b.onsket, kap: b.kap, mulig: b.mulig, kappet: b.kappet,
             billettnetto, utgift, pakke, leie: leie.sum, leieDeler: leie.deler, bar, uforutsett, markedsforing,
             bidrag: billettnetto - utgift - pakke - leie.sum + bar - uforutsett - markedsforing };
  });

  const faste = [];
  for (const s of salerIBruk) for (const p of fasteLeiebetalinger(s)) { legg("leie", p.tidspunkt, -p.belop); faste.push({ sal: s.id, ...p }); }

  const saldo = [];
  let s = 0;
  for (const c of cf) { s += c; saldo.push(s); }
  const nv = cf.reduce((sum, c, t) => sum + c * diskonteringsfaktor(sesong, t), 0);
  const netto = cf.reduce((a, b) => a + b, 0);
  const behov = Math.max(0, -Math.min(...saldo));
  const fastLeie = faste.reduce((a, p) => a + p.belop, 0);
  const L = laanPlan(sesong, saldo);
  return { T, cf, linjer, saldo, netto, nv, behov, perKonsert, faste, fastLeie,
           holderRammen: sesong.ramme == null ? null : behov <= sesong.ramme,
           ...L, nvEtterRente: nv - L.renterNv,
           salerIBruk: salerIBruk.map(x => x.id) };
}

/**
 * Lån ut over rammen (utvidelse utenfor casen: casen sier at rammen er et krav. Kassekreditten er den samme som i arbeidsboka,
 * Kontantstrøm rad 33 til 48, Resultater del 7 og Usikkerhet del 7. Fast lån finnes bare her).
 * Saldoen uten lån er den samme som før, så nåverdien og finansieringsbehovet er casens tall. Lånet legges oppå:
 *   kassekreditt  (sesong.laanType "kassekreditt", standard) trekkes bare på det saldoen ligger under rammen ved
 *                 hvert månedsslutt, og betales ned av seg selv når oppgjørene kommer
 *   fast lån      (laanType "fast") et beløp (laanBelop, null = det største som trengs) tas opp ved slutten av måned
 *                 laanStart (0 = før januar) og betales tilbake ved slutten av måned laanSlutt (null = måneden etter
 *                 at saldoen er tilbake innenfor rammen). Det lånet ikke dekker, går på kassekreditt (rest)
 * Renten (laanRente per år) regnes per måned på det som er lånt ved månedsslutt. «Nåverdi etter rente» trekker fra
 * rentene diskontert som resten av kontantstrømmen. Lånebeløpet selv (inn og tilbake) holdes utenfor nåverdien.
 */
function laanPlan(sesong, saldo) {
  const ramme = sesong.ramme ?? Infinity;
  const T = saldo.length - 1;
  const behovOver = saldo.map(s => Math.max(0, -s - ramme));         // det som mangler hver måned uten lån
  const sisteMangel = behovOver.reduce((a, v, t) => (v > 0 ? t : a), -1);
  const type = sesong.laanType === "fast" ? "fast" : "kassekreditt";
  let fast = behovOver.map(() => 0), start = null, slutt = null, belop = 0;
  if (type === "fast" && sisteMangel >= 0) {
    start = Math.max(0, Math.min(T, Math.round(sesong.laanStart ?? 0)));
    slutt = sesong.laanSlutt == null ? Math.min(T, Math.max(start, sisteMangel) + 1) : Math.max(start + 1, Math.min(T, Math.round(sesong.laanSlutt)));
    belop = sesong.laanBelop == null ? Math.max(0, ...behovOver.slice(start, slutt)) : Math.max(0, sesong.laanBelop);
    fast = behovOver.map((_, t) => (t >= start && t < slutt ? belop : 0));
  }
  const rest = behovOver.map((v, t) => Math.max(0, v - fast[t]));    // kassekreditt for det fast lån ikke dekker
  const trekk = behovOver.map((_, t) => fast[t] + rest[t]);          // lånt i alt ved månedsslutt
  const renteAar = sesong.laanRente ?? 0;
  const renter = trekk.map(x => x * renteAar / 12);
  const renterNv = renter.reduce((sum, r, t) => sum + r * diskonteringsfaktor(sesong, t), 0);
  return { laanType: type, laanStart: start, laanSlutt: slutt, laanBelop: belop, behovOver, fastLaan: fast, kreditt: rest,
           laan: Math.max(0, ...trekk), trekk, renter, rentekostnad: renter.reduce((a, b) => a + b, 0), renterNv,
           maanederMedLaan: trekk.filter(x => x > 0).length, restKreditt: Math.max(0, ...rest) };
}

/**
 * Alt i én sal: samme sal på alle konsertene, med casens oppsett: stående der salen har det, ellers sittende.
 * Oppsettet i programmet brukes ikke, så «alt i <sal>» står fast når egen plan endres (knappene i Program setter
 * rolige konserter til sittende, og C har bare 200 sitteplasser). Salg, pakke og lokaleeffekt følger programmet.
 */
function oppsettForAltI(sal) {
  return kapasitet(sal, "staa") !== null ? "staa" : "sitte";
}
function beregnAltI(sesong, saler, program, sal) {
  const oppsett = oppsettForAltI(sal);
  const tilpasset = program.map(k => (k.oppsett === oppsett ? k : { ...k, oppsett, oppsettByttet: true }));
  return beregnPlan(sesong, saler, tilpasset, () => sal);
}

/** Alle resultatene: «alt i <sal>» for hver sal, egen plan og avstå. */
function beregnAlle(sesong, saler, program) {
  const altI = {};
  for (const s of saler) altI[s.id] = beregnAltI(sesong, saler, program, s);
  const egen = beregnPlan(sesong, saler, program, k => k.salId);
  const blandet = new Set(program.map(k => k.salId)).size > 1;
  return { altI, egen, blandet, avstaa: { nv: 0, netto: 0, behov: 0, holderRammen: true, laan: 0, rentekostnad: 0, nvEtterRente: 0, maanederMedLaan: 0, trekk: [], renter: [] } };
}

/* ---------- Scenarioer ----------
 * Et scenario setter to forutsetninger: etterspørselsfaktoren og pakkeprisen (som arket Forutsetninger
 * i arbeidsboka). Det finnes ingen egen «aktiv scenario»-tilstand: det aktive scenarioet er det som
 * stemmer med verdiene akkurat nå. Endres en glider, stemmer ingen, og siden viser «Egne verdier».
 */
const lik = (a, b) => Math.abs((a ?? 0) - (b ?? 0)) < 1e-9;

/** Scenarioet som stemmer med sesongens etterspørselsfaktor og pakkepris, eller null. */
function aktivtScenario(sesong) {
  return (sesong.scenarioer ?? []).find(sc => lik(sc.etterspoerselsfaktor, sesong.etterspoerselsfaktor ?? 1) && lik(sc.pakke, sesong.pakke)) ?? null;
}

/** Setter scenarioets verdier på sesongen (endrer objektet) og returnerer det. */
function velgScenario(sesong, scenario) {
  sesong.etterspoerselsfaktor = scenario.etterspoerselsfaktor;
  sesong.pakke = scenario.pakke;
  return sesong;
}

/** Alle resultatene for hvert scenario: [{ scenario, res }], der res er beregnAlle med scenarioets verdier. */
function beregnScenarioer(sesong, saler, program) {
  return (sesong.scenarioer ?? []).map(scenario => ({ scenario, res: beregnAlle(velgScenario({ ...sesong }, scenario), saler, program) }));
}

/** Dyp kopi uten funksjoner, til lagring og «tilbake til casen». */
const kopi = x => JSON.parse(JSON.stringify(x));

/* ---------- Hva snur rådet: grenser og beslutningsregler ----------
 * Grensene finnes med halveringssøk i motoren, ikke med datatabell og interpolasjon som i arbeidsboka.
 * Derfor kan en grense avvike med noen hundredels prosentpoeng fra arbeidsboka der kurven har en knekk
 * (en konsert treffer taket i salen) inne i et interpolasjonssteg.
 */

/** Handlingene som sammenlignes: alt i hver sal, egen plan når den blander, og avstå. hent(sesong) regner handlingen med en variant av sesongen. */
function handlinger(sesong, saler, program) {
  const ut = saler.map(s => ({ id: s.id, navn: s.navn, kort: s.kort, farge: s.farge, type: "sal",
                               hent: v => beregnAltI(v, saler, program, s) }));
  if (new Set(program.map(k => k.salId)).size > 1) ut.push({ id: "egen", navn: "Egen plan", type: "egen", farge: "gronn", hent: v => beregnPlan(v, saler, program, k => k.salId) });
  ut.push({ id: "avstaa", navn: "Avstå", type: "avstaa", farge: "graa", hent: () => ({ nv: 0, behov: 0, holderRammen: true }) });
  return ut;
}

/**
 * Halveringssøk etter punktet der ok(x) går fra usann (ved lo) til sann (ved hi).
 * Returnerer { verdi, status }: status "grense" med verdien, "aldri" hvis ok allerede ved lo (grensen finnes ikke
 * i intervallet), "alltid" hvis ok heller ikke ved hi.
 */
function finnGrense(ok, lo, hi, iter = 45) {
  if (ok(lo)) return { verdi: null, status: "aldri" };
  if (!ok(hi)) return { verdi: null, status: "alltid" };
  for (let i = 0; i < iter; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  return { verdi: (lo + hi) / 2, status: "grense" };
}

const FULLT_HUS = 10; // etterspørselsfaktor så høy at alle salene er fulle på alle konsertene

/**
 * Grensene for hver handling, med de andre forutsetningene som de er nå:
 *   nvNegativUnder:   etterspørselsfaktoren der nåverdien blir negativ (lavere salg gir tap)
 *   overRammenUnder:  etterspørselsfaktoren der finansieringsbehovet går over rammen
 *   pakkeOverRammen:  pakkeprisen der behovet går over rammen (høyere pakke gir brudd)
 * status "aldri" betyr at grensen ikke finnes (for eksempel: holder rammen selv uten salg), "alltid" at handlingen
 * er på feil side uansett (B går over rammen selv med fullt hus). Avstå tas ikke med.
 */
function grenser(sesong, saler, program) {
  const ramme = sesong.ramme;
  const sumSalg = program.reduce((a, k) => a + (k.forventetSalg ?? 0), 0);
  return handlinger(sesong, saler, program).filter(hd => hd.type !== "avstaa").map(hd => {
    const vedSalg = x => hd.hent({ ...sesong, etterspoerselsfaktor: x });
    const vedPakke = p => hd.hent({ ...sesong, pakke: p });
    const naa = hd.hent(sesong);
    const nvNegativUnder = finnGrense(x => vedSalg(x).nv >= 0, 0, FULLT_HUS);
    const overRammenUnder = ramme == null ? { verdi: null, status: "aldri" } : finnGrense(x => vedSalg(x).behov <= ramme, 0, FULLT_HUS);
    const pakkeOverRammen = ramme == null ? { verdi: null, status: "aldri" } : finnGrense(p => vedPakke(p).behov > ramme, 0, Math.max(200000, (sesong.pakke ?? 0) * 3));
    const faktor = sesong.etterspoerselsfaktor ?? 1;
    // Avstand fra der vi er nå til grensen, i billetter for hele sesongen (som Resultater F85 i arbeidsboka) og i kroner for pakken
    const billetterTil = g => (g.status === "grense" ? (faktor - g.verdi) * sumSalg : null);
    return { id: hd.id, navn: hd.navn, kort: hd.kort, farge: hd.farge, type: hd.type, nv: naa.nv, behov: naa.behov, holderRammen: naa.holderRammen,
             nvNegativUnder: { ...nvNegativUnder, billetter: billetterTil(nvNegativUnder) },
             overRammenUnder: { ...overRammenUnder, billetter: billetterTil(overRammenUnder) },
             pakkeOverRammen: { ...pakkeOverRammen, kroner: pakkeOverRammen.status === "grense" ? pakkeOverRammen.verdi - (sesong.pakke ?? 0) : null } };
  });
}

/* ---------- Varmekart: salg og pakkepris samtidig ----------
 * Samme spørsmål som datatabellene i arbeidsboka (Usikkerhet del 2: etterspørsel 60 til 110 % ganger
 * pakkepris 54 000 til 72 000), men med salget i steg på 5 % og ett utfall per rute. Ønske fra Petter 6.12.
 */
// Nr 50 (Petter 6.12): de to øverste radene (69 000 og 72 000) og de to søylene ytterst på hver side (60, 65, 115 og 120 %)
// er tatt bort. De har samme farge uansett sal og sier ikke noe nytt.
const VARMEKART_SALG = Array.from({ length: 9 }, (_, i) => (70 + 5 * i) / 100);    // 70 % til 110 %
// Nr 52 (Petter 6.12): pakkeprisen nå står i midtraden, med 5 og 10 % over og under.
const VARMEKART_PAKKE_ENDRING = [-0.1, -0.05, 0, 0.05, 0.1];
const pakkerRundt = senter => VARMEKART_PAKKE_ENDRING.map(f => Math.round(senter * (1 + f)));
const VARMEKART_PAKKE = pakkerRundt(60000);   // casen: 54 000 til 66 000, samme steg som arbeidsboka

/**
 * Rutenett for én handling: rader = pakkepris (standard: pakken nå ±5 og ±10 %), kolonner = etterspørselsfaktor. De andre forutsetningene som nå.
 * utfall per rute: "tap" (negativ nåverdi), "over" (pluss, men behovet over rammen) eller "holder" (pluss og innenfor rammen).
 * Returnerer null for avstå og for ukjent handling.
 */
function varmekart(sesong, saler, program, handlingId, salg = VARMEKART_SALG, pakker = pakkerRundt(sesong.pakke)) {
  const hd = handlinger(sesong, saler, program).find(x => x.id === handlingId);
  if (!hd || hd.type === "avstaa") return null;
  const ramme = sesong.ramme;
  return pakker.map(pakke => salg.map(faktor => {
    const r = hd.hent({ ...sesong, etterspoerselsfaktor: faktor, pakke });
    const overRammen = ramme != null && r.behov > ramme;
    return { salg: faktor, pakke, nv: r.nv, behov: r.behov, overRammen, utfall: r.nv < 0 ? "tap" : overRammen ? "over" : "holder" };
  }));
}

/**
 * De tre beslutningsreglene fra arbeidsboka. Alle rangerer etter nåverdien med verdiene som gjelder nå:
 *   1 Robust: høyest nåverdi blant handlingene som holder rammen nå og i alle scenarioene (oppsider holdes utenfor)
 *   2 Verdi: høyest nåverdi blant handlingene som holder rammen nå
 *   3 Uten ramme: høyest nåverdi uansett
 * Avstå (nåverdi 0, holder alltid rammen) er alltid med, så regelen velger avstå når resten gir tap.
 * Returnerer [{ nr, navn, krav, valg: { id, navn, nv }, kandidater: [id] }].
 */
function beslutningsregler(sesong, saler, program) {
  const hd = handlinger(sesong, saler, program);
  const scenarioer = (sesong.scenarioer ?? []).filter(sc => !sc.oppside);
  const holder = r => r.holderRammen !== false;
  const naa = hd.map(x => ({ ...x, r: x.hent(sesong),
                             iAlle: scenarioer.every(sc => holder(x.hent(velgScenario({ ...sesong }, sc)))) }));
  // Rangeres etter casens nåverdi, som er hovedtallet (gruppas valg 1.12). Renten på lån over rammen er utenfor
  // nåverdien, slik casen krever. Før 1.12 rangerte regel 3 etter nåverdi etter rente (samme svar i casen: B)
  const nvR = r => r.nvEtterRente ?? r.nv;
  const beste = liste => liste.reduce((a, b) => (b.r.nv > a.r.nv ? b : a));
  const regel = (nr, navn, krav, filter) => {
    const kandidater = naa.filter(filter);
    const v = beste(kandidater);
    return { nr, navn, krav, valg: { id: v.id, navn: v.navn, kort: v.kort, farge: v.farge, type: v.type, nv: v.r.nv, nvEtterRente: nvR(v.r), laan: v.r.laan ?? 0, behov: v.r.behov }, kandidater: kandidater.map(x => x.id) };
  };
  return [
    regel(1, "Robust", `Holder rammen nå og i ${scenarioer.length ? `alle ${scenarioer.length} scenarioene` : "alle scenarioene"}`, x => holder(x.r) && x.iAlle),
    regel(2, "Verdi", "Holder rammen med verdiene nå", x => holder(x.r)),
    regel(3, "Uten ramme", "Høyest nåverdi uansett finansiering", () => true),
  ];
}

/* ---------- Rådet for Maja ----------
 * Regelen i beslutningsnotatet (levert 29.10.2026): høyest nåverdi blant handlingene som holder rammen både med
 * verdiene nå og i scenarioet Lav etterspørsel (80 % av 2026, arbeidsboka Forutsetninger D14). Testen står fast på
 * 80 % av 2026 uansett hva etterspørselen står på (Bjarte 30.11.2026), og bare etterspørselen byttes ut: pakken og
 * resten er som nå. Står salget nå på 80 % eller lavere, er testen lik salget nå. Salget kan ikke rettes opp etter
 * signering, så regelen tester det. Pakkeprisen
 * kjenner Maja før hun signerer, så den er et vilkår og ikke en del av regelen. Med verdiene i casen gir regelen C,
 * som i notatet. Regel 1 til 3 over er arbeidsbokas regler, og notatets regel ligger mellom regel 1 og 2.
 */
const LAVERE_SALG = 0.8; // Lav etterspørsel i notatet og arbeidsboka (D14): 80 % av 2026

/** Sesongen i testen for lav etterspørsel: etterspørselen på 80 % av 2026, eller salget nå hvis det er lavere. */
function lavSesong(sesong) {
  return { ...sesong, etterspoerselsfaktor: Math.min(sesong.etterspoerselsfaktor ?? 1, LAVERE_SALG) };
}

/** Handlingen regelen velger med en gitt sesong. hd er handlinger(...), som ikke avhenger av sesongen. */
function notatValg(sesong, hd) {
  const ramme = sesong.ramme;
  const lav = lavSesong(sesong);
  const holder = r => ramme == null || r.behov <= ramme;
  let best = null;
  for (const x of hd) {
    const naa = x.hent(sesong);
    // Avstå holder alltid (ingen betalinger), også om rammen er satt under 0. Da finnes det alltid et råd
    if (x.type !== "avstaa" && (!holder(naa) || !holder(x.hent(lav)))) continue;
    if (!best || naa.nv > best.nv) best = { id: x.id, nv: naa.nv, hd: x };
  }
  return best;
}

/**
 * Rådet med verdiene nå, og det som snur det. Returnerer:
 *   valg          handlingen regelen velger, med tallene nå og ved lav etterspørsel (lavSesong)
 *   alle          alle handlingene med de samme tallene, tapte billetter (salen er full) og leie før første konsert
 *   grense        salgs- og pakkegrensene for valget (som grenser()), og pakkeLav: pakkegrensen ved lav etterspørsel
 *   snu           punktene der regelen velger noe annet: ramme (mer startfinansiering), bar (kr mer per gjest til
 *                 Sceneskift) og uforutsett (kr mer per konsert). { verdi, status, til } som finnGrense, til er det nye valget
 *   barPer10      hvor mye nåverdien for valget øker med 10 kr mer per gjest til Sceneskift
 */
function raadet(sesong, saler, program) {
  const hd = handlinger(sesong, saler, program);
  const ramme = sesong.ramme;
  const lav = lavSesong(sesong);
  const holder = r => ramme == null || r.behov <= ramme;
  const alle = hd.map(x => {
    const naa = x.hent(sesong), l = x.hent(lav);
    const tapte = (naa.perKonsert ?? []).reduce((a, k) => a + Math.max(0, (k.onsket ?? 0) - k.n), 0);
    const fulle = (naa.perKonsert ?? []).filter(k => k.kappet).length;
    const bunnTid = naa.saldo ? naa.saldo.indexOf(Math.min(...naa.saldo)) : 0;
    return { id: x.id, navn: x.navn, kort: x.kort, farge: x.farge, type: x.type,
             nv: naa.nv, behov: naa.behov, netto: naa.netto ?? 0, nvLav: l.nv, behovLav: l.behov,
             nvEtterRente: naa.nvEtterRente ?? naa.nv, laan: naa.laan ?? 0, rentekostnad: naa.rentekostnad ?? 0,
             holderNaa: holder(naa), holderLav: holder(l), tapteBilletter: tapte, fulleKonserter: fulle,
             leieFoerStart: naa.linjer ? -naa.linjer.leie[0] : 0, bunnTid, saldo: naa.saldo ?? null };
  });
  const v = notatValg(sesong, hd);
  const valg = alle.find(x => x.id === v.id);
  const info = id => { const x = alle.find(y => y.id === id); return x ? { id: x.id, navn: x.navn, kort: x.kort, farge: x.farge, type: x.type } : null; };

  // Grensene for valget. Avstå har ingen grenser
  let grense = null;
  if (valg.type !== "avstaa") {
    grense = grenser(sesong, saler, program).find(g => g.id === valg.id);
    const hent = v.hd.hent;
    grense.pakkeLav = ramme == null ? { verdi: null, status: "aldri" }
      : finnGrense(p => hent({ ...lav, pakke: p }).behov > ramme, 0, Math.max(200000, (sesong.pakke ?? 0) * 3));
  }

  // Der regelen velger noe annet. Søket legger til på toppen av verdiene nå, så x = 0 gir dagens råd
  const snuPunkt = (endre, hi) => {
    const g = finnGrense(x => notatValg(endre(x), hd)?.id !== valg.id, 0, hi, 40);
    const til = g.status === "grense" ? notatValg(endre(g.verdi * (1 + 1e-9) + 1e-6), hd) : null;
    return { ...g, til: til ? info(til.id) : null };
  };
  const barNaa = barTilSceneskift(sesong);
  const snu = {
    ramme: ramme == null ? null : snuPunkt(x => ({ ...sesong, ramme: ramme + x }), 2000000),
    bar: snuPunkt(x => ({ ...sesong, barPerGjest: barNaa + x, barAndel: 1 }), 2000),
    uforutsett: snuPunkt(x => ({ ...sesong, uforutsett: (sesong.uforutsett ?? 0) + x }), 200000),
  };
  if (snu.ramme?.status === "grense") snu.ramme.verdi += ramme; // som beløp, ikke som tillegg
  const barPer10 = valg.type === "avstaa" ? 0 : v.hd.hent({ ...sesong, barPerGjest: barNaa + 10, barAndel: 1 }).nv - valg.nv;
  return { regel: "Høyest verdi blant valgene som holder rammen både nå og ved lav etterspørsel (80 % av 2026)", ramme,
           lavFaktor: lav.etterspoerselsfaktor, valg, alle, grense, snu, barPer10 };
}

/**
 * Lokaleeffekten for salen salId der alt i salen gir samme nåverdi som alt i salen motId (med motIds lokaleeffekt
 * som nå). Under grensen er motId bedre. Arbeidsboka: C kan selge ned til 85,44 % før A er like god.
 */
function lokaleeffektGrense(sesong, saler, program, salId, motId) {
  const sal = saler.find(s => s.id === salId), mot = saler.find(s => s.id === motId);
  if (!sal || !mot) return null;
  const nvMot = beregnAltI(sesong, saler, program, mot).nv;
  const nvMed = x => { const s2 = { ...sal, lokaleeffekt: x }; return beregnAltI(sesong, saler.map(s => (s.id === salId ? s2 : s)), program, s2).nv; };
  return finnGrense(x => nvMed(x) >= nvMot, 0, 1.5);
}

/* ---------- Spor endringen (Bjartes gjennomgang 30.11.2026) ----------
 * Hele kjeden fra én forutsetning til rådet: samme regnestykke med verdien i casen (fraVerdi) og verdien nå.
 * Brukes av knappen «Spor endringen» i Forutsetninger, til å vise sensor hva en endret forutsetning gjør.
 * Ingen nye regler: alt kommer fra beregnAltI og regelen i notatValg.
 *   saler       for hver sal: foer og etter (hele beregnPlan), og nåverdi og behov ved lav etterspørsel
 *   valgFoer    det regelen valgte med verdien i casen, valgEtter med verdien nå (id)
 *   lavFoer     etterspørselsfaktoren regelen tester ved lav etterspørsel, før og nå (80 %, eller salget hvis lavere)
 */
/**
 * Sesongen samlet for én plan, satt opp som en resultatoppstilling (Spor endringen, steg 2 og 3. Petter og Bjarte 3.12.2026).
 * Summerer betalingslinjene fra beregnPlan, så summen er nøyaktig netto. Billettoppgjøret deles i inntekt (antall × pris) og gebyr.
 * Kostnader er negative. Ingen nye regler: dette er de samme betalingene som Kontantstrøm, uten diskontering.
 */
function sesongOppstilling(r, sesong) {
  const sum = a => a.reduce((t, x) => t + x, 0);
  const billetter = sum(r.perKonsert.map(k => k.n ?? 0));
  const gebyr = billetter * (sesong.gebyr ?? 0);
  const L = r.linjer;
  const linjer = {
    billettinntekt: sum(L.billetter) + gebyr,
    gebyr: -gebyr,
    bar: sum(L.bar),
    utgift: sum(L.utgift),
    pakke: sum(L.pakke),
    leie: sum(L.leie),
    uforutsett: sum(L.uforutsett),
    markedsforing: sum(L.markedsforing),
  };
  const inntekter = linjer.billettinntekt + linjer.gebyr + linjer.bar;
  const kostnader = linjer.utgift + linjer.pakke + linjer.leie + linjer.uforutsett + linjer.markedsforing;
  return { billetter, pris: sesong.billettpris, linjer, inntekter, kostnader, netto: inntekter + kostnader, nv: r.nv, behov: r.behov };
}

function sporEndring(sesong, saler, program, felt, fraVerdi) {
  const foer = { ...sesong, [felt]: fraVerdi };
  const lavAv = lavSesong;
  const hd = handlinger(sesong, saler, program);
  const ut = hd.filter(x => x.type !== "avstaa").map(x => {   // salene, og egen plan når programmet blander
    const a = x.hent(foer), b = x.hent(sesong), al = x.hent(lavAv(foer)), bl = x.hent(lavAv(sesong));
    return { id: x.id, navn: x.navn, kort: x.kort, farge: x.farge, type: x.type, foer: a, etter: b,
             nvLavFoer: al.nv, nvLavEtter: bl.nv, behovLavFoer: al.behov, behovLavEtter: bl.behov };
  });
  return { felt, fra: fraVerdi, til: sesong[felt], rammeFoer: foer.ramme, rammeEtter: sesong.ramme,
           lavFoer: lavAv(foer).etterspoerselsfaktor, lavEtter: lavAv(sesong).etterspoerselsfaktor,
           saler: ut, valgFoer: notatValg(foer, hd)?.id ?? null, valgEtter: notatValg(sesong, hd)?.id ?? null };
}

/* ---------- Kontroller (fanen Kontroll, 7.12.2026) ----------
 * Speiler arket Kontroller i arbeidsboka. To slags kontroller:
 *   1. Mot arbeidsboka: motoren regner casen (standardSesong, sendt inn som casen) og sammenlignes med de faste tallene
 *      i arket Kontroller. Casen hentes på nytt hver gang, så kontrollen gjelder uansett hva gliderne står på.
 *   2. Henger sammen nå: tallene slik de står nå, for hver sal (og egen plan når den blander). Samme tall regnet på to måter.
 * Alle sammenligninger har en toleranse på 1 kr, som i arket (Excel og Python runder litt ulikt).
 */
const ARBEIDSBOKA_KONTROLL = [
  { id: "nv", navn: "Nåverdi, basis", rader: "26, 28, 30", verdi: { A: 51324.457917, B: 201393.683653, C: 173786.742693 },
    hent: k => k.basis.nv },
  { id: "behov", navn: "Finansieringsbehov, basis", rader: "27, 29, 31", verdi: { A: 231900, B: 316100, C: 216696 },
    hent: k => k.basis.behov },
  { id: "ingenSalg", navn: "Grensetest: ingen salg, netto", rader: "13 til 15", verdi: { A: -828000, B: -895000, C: -810000 },
    hent: k => k.ingenSalg.netto },
  { id: "utsolgt", navn: "Grensetest: utsolgt hver kveld, netto", rader: "16 til 18", verdi: { A: 162000, B: 887000, C: 731520 },
    hent: k => k.utsolgt.netto },
];
const KONTROLL_TOLERANSE = 1;
const innenfor = (a, b) => Math.abs(a - b) <= KONTROLL_TOLERANSE;

/** Kontrollene mot arbeidsboka. casen = { sesong, saler, program } for casen, uendret. */
function kontrollMotArbeidsboka(casen) {
  const regn = endring => beregnAlle({ ...casen.sesong, ...endring }, casen.saler, casen.program).altI;
  const basis = regn({}), ingenSalg = regn({ etterspoerselsfaktor: 0 }), utsolgt = regn({ etterspoerselsfaktor: FULLT_HUS });
  return ARBEIDSBOKA_KONTROLL.map(k => {
    const per = {};
    for (const id of Object.keys(k.verdi)) {
      const faktisk = k.hent({ basis: basis[id], ingenSalg: ingenSalg[id], utsolgt: utsolgt[id] });
      per[id] = { arbeidsboka: k.verdi[id], konsertplan: faktisk, ok: innenfor(faktisk, k.verdi[id]) };
    }
    return { id: k.id, navn: k.navn, rader: k.rader, per, ok: Object.values(per).every(p => p.ok) };
  });
}

/** Finansieringsbehovet i ytterpunktene for casen: ingen salg og fullt hus på alle konsertene (svar nr 46). */
function grenseBehov(casen) {
  const regn = f => beregnAlle({ ...casen.sesong, etterspoerselsfaktor: f }, casen.saler, casen.program).altI;
  const ingen = regn(0), full = regn(FULLT_HUS);
  return Object.fromEntries(casen.saler.map(s => [s.id, { ingenSalg: ingen[s.id].behov, utsolgt: full[s.id].behov }]));
}

/** Nåverdien regnet på nytt med månedsrente, slik NPV i Excel gjør det (arket Kontroller rad 10 til 12). */
function naaverdiMedMaanedsrente(sesong, cf) {
  const r = sesong.rente ?? 0;
  const rm = sesong.konvensjon === "maaned" ? r / 12 : (1 + r) ** (1 / 12) - 1;
  return cf[0] + cf.slice(1).reduce((sum, c, i) => sum + c / (1 + rm) ** (i + 1), 0);
}

/**
 * Kontrollene på tallene nå. For hver plan (alt i hver sal, og egen plan når den blander) regnes samme tall på to måter:
 *   netto       summert konsert for konsert (bidrag minus fast leie) mot summert måned for måned (rad 7 til 9)
 *   nåverdi     med månedsrente som NPV i Excel mot motorens diskontering (rad 10 til 12)
 *   pakke       pakken 1 000 kr dyrere skal gi netto 1 000 kr lavere per konsert (rad 19 til 21)
 *   saldo       saldoen ved siste månedsslutt mot samlet netto (rad 25)
 */
function kontrollNaa(sesong, saler, program) {
  const res = beregnAlle(sesong, saler, program);
  const dyrere = beregnAlle({ ...sesong, pakke: (sesong.pakke ?? 0) + 1000 }, saler, program);
  const planer = saler.map(s => ({ id: s.id, navn: s.navn, r: res.altI[s.id], d: dyrere.altI[s.id] }));
  if (res.blandet) planer.push({ id: "egen", navn: "Egen plan", r: res.egen, d: dyrere.egen });
  const sum = a => a.reduce((t, x) => t + x, 0);
  const rader = [
    { id: "netto", navn: "Netto: konsert for konsert mot måned for måned", rader: "7 til 9",
      to: p => [sum(p.r.perKonsert.map(k => k.bidrag)) - p.r.fastLeie, p.r.netto] },
    { id: "nv", navn: "Nåverdi: NPV med månedsrente mot motoren", rader: "10 til 12",
      to: p => [naaverdiMedMaanedsrente(sesong, p.r.cf), p.r.nv] },
    { id: "pakke", navn: "Pakken 1 000 kr dyrere: netto faller 1 000 kr per konsert", rader: "19 til 21",
      to: p => [-1000 * program.length, p.d.netto - p.r.netto] },
    { id: "saldo", navn: "Saldo ved siste månedsslutt mot samlet netto", rader: "25",
      to: p => [p.r.saldo[p.r.saldo.length - 1], p.r.netto] },
  ];
  return { planer: planer.map(p => ({ id: p.id, navn: p.navn })),
           rader: rader.map(k => {
             const per = {};
             for (const p of planer) { const [a, b] = k.to(p); per[p.id] = { a, b, ok: innenfor(a, b) }; }
             return { id: k.id, navn: k.navn, rader: k.rader, per, ok: Object.values(per).every(x => x.ok) };
           }) };
}

/**
 * Rimelighet: finansieringsbehovet delt opp i postene som er betalt og kommet inn til saldoen er på bunnen.
 * Ikke en uavhengig regning, men tall som kan sjekkes i hodet mot casen (for C: fem pakker, januaroppgjøret).
 */
function bunnOppdelt(r) {
  const t = r.saldo.indexOf(Math.min(...r.saldo));
  const til = linje => r.linjer[linje].slice(0, t + 1).reduce((a, b) => a + b, 0);
  return { t, pakke: -til("pakke"), oppgjor: til("billetter") + til("bar"), leie: -til("leie"), utgift: -til("utgift"),
           annet: -(til("uforutsett") + til("markedsforing")), behov: r.behov, saldo: r.saldo[t] };
}


// ---- src/forslag.js ----
// Sjangerregel: sjanger gir forslag til oppsett (sitte eller stå), forventet salg gir forslag
// til sal (den billigste salen som kan velges per konsert og har plass i det oppsettet).
// Regelen er enkel med vilje, og vises åpent i grensesnittet så Maja kan overstyre den.

const SITTENDE = ["indiefolk", "visepop", "jazz", "nordisk soul", "soul / jazz", "soul", "drømmepop", "folk", "klassisk", "vise"];
const STAAENDE = ["alternativ pop", "elektronika", "shoegaze", "indierock", "synthpop", "elektronisk pop", "pop", "rock", "hiphop", "elektronisk"];

function oppsettForSjanger(sjanger) {
  const s = (sjanger ?? "").trim().toLowerCase();
  if (!s) return null;
  if (SITTENDE.some(x => s === x || s.includes(x))) return "sitte";
  if (STAAENDE.some(x => s === x || s.includes(x))) return "staa";
  return null;
}

/**
 * Forslag for én konsert. Returnerer { oppsett, salId, hvorfor, kappet } eller null hvis ingen sal passer.
 * Saler med kunHelSesong holdes utenfor, siden de ikke kan velges per konsert.
 */
function forslagForKonsert(sesong, saler, konsert) {
  const oppsett = oppsettForSjanger(konsert.sjanger) ?? konsert.oppsett ?? "staa";
  const kandidater = saler.filter(s => !s.kunHelSesong);
  const vurdert = kandidater.map(s => {
    const b = billetter(sesong, konsert, s, oppsett);
    if (!b.mulig) return null;
    const leie = leieForKonsert(sesong, s, b.n).sum;
    const bidrag = b.n * (sesong.billettpris - sesong.gebyr - sesong.utgiftPerBillett + barTilSceneskift(sesong)) - leie;
    return { sal: s, n: b.n, onsket: b.onsket, kap: b.kap, kappet: b.kappet, leie, bidrag };
  }).filter(Boolean);
  if (vurdert.length === 0) return null;
  const medPlass = vurdert.filter(v => !v.kappet);
  let valg, hvorfor;
  if (medPlass.length) {
    valg = medPlass.reduce((a, b) => (b.leie < a.leie ? b : a));
    const andre = medPlass.filter(v => v !== valg).map(v => `${v.sal.kort ?? v.sal.navn} ${krTekst(v.leie)}`);
    hvorfor = `${oppsettTekst(oppsett)} ut fra sjangeren. ${valg.sal.navn} har plass til ${Math.round(valg.onsket)} og er billigst med ${krTekst(valg.leie)} i leie` +
      (andre.length ? ` (${andre.join(", ")})` : "") +
      (vurdert.length > medPlass.length ? `. ${vurdert.filter(v => v.kappet).map(v => `${v.sal.navn} har bare plass til ${v.kap}`).join(", ")}` : "") + ".";
  } else {
    valg = vurdert.reduce((a, b) => (b.bidrag > a.bidrag ? b : a));
    hvorfor = `${oppsettTekst(oppsett)} ut fra sjangeren. Ingen sal har plass til ${Math.round(valg.onsket)} ${oppsett === "sitte" ? "sittende" : "stående"}. ${valg.sal.navn} gir høyest bidrag, men salget kappes til ${valg.kap}.`;
  }
  return { oppsett, salId: valg.sal.id, hvorfor, kappet: valg.kappet, vurdert };
}

const krTekst = v => Math.round(v).toLocaleString("nb-NO") + " kr";
const oppsettTekst = o => (o === "sitte" ? "Sittende" : "Stående");

/**
 * Beste blanding: den kombinasjonen av saler per konsert som gir høyest nåverdi og holder rammen.
 * Hver sal får det oppsettet som gir høyest bidrag på konserten. Saler med kunHelSesong holdes utenfor.
 * Med få saler prøves alle kombinasjonene (to saler og tolv konserter er 4 096). Med flere (tre saler er
 * 531 441) starter søket fra flere utgangspunkt: alt i hver sal, høyest bidrag per konsert og beste blanding
 * av salene uten fast leie. Derfra byttes sal på én konsert om gangen så lenge det blir bedre, regnet med
 * hele motoren, så sesongleie og ramme er med. Returnerer { valg: [{ salId, oppsett }], nv, behov, holderRammen } eller null.
 */
function besteBlanding(sesong, saler, program) {
  const kandidater = saler.filter(s => !s.kunHelSesong);
  const margin = sesong.billettpris - sesong.gebyr - sesong.utgiftPerBillett + barTilSceneskift(sesong); // bar er utvidelse, standard 0
  const valgPerKonsert = program.map(k => kandidater.map(s => {
    let best = null;
    for (const oppsett of ["staa", "sitte"]) {
      const b = billetter(sesong, k, s, oppsett);
      if (!b.mulig) continue;
      const bidrag = b.n * margin - leieForKonsert(sesong, s, b.n).sum;
      if (!best || bidrag > best.bidrag) best = { salId: s.id, oppsett, bidrag };
    }
    return best;
  }).filter(Boolean));
  if (valgPerKonsert.some(v => v.length === 0)) return null;
  const regn = valg => {
    const p = beregnPlan(sesong, saler, program.map((k, i) => ({ ...k, salId: valg[i].salId, oppsett: valg[i].oppsett })), k => k.salId);
    return { valg, nv: p.nv, behov: p.behov, holderRammen: p.holderRammen !== false };
  };
  const bedre = (a, b) => (a.holderRammen !== b.holderRammen ? a.holderRammen : a.nv > b.nv);
  const alleKombinasjoner = valg => {
    const antall = valg.reduce((a, v) => a * v.length, 1);
    if (antall > 65536) return null;
    let best = null;
    const indeks = program.map(() => 0);
    for (let n = 0; n < antall; n++) {
      let rest = n;
      for (let i = 0; i < program.length; i++) { indeks[i] = rest % valg[i].length; rest = Math.floor(rest / valg[i].length); }
      const r = regn(valg.map((v, i) => v[indeks[i]]));
      if (!best || bedre(r, best)) best = r;
    }
    return best;
  };
  const alle = alleKombinasjoner(valgPerKonsert);
  if (alle) return alle;

  // For mange kombinasjoner: flere utgangspunkt, så forbedring én konsert om gangen
  const start = [valgPerKonsert.map(v => v.reduce((a, b) => (b.bidrag > a.bidrag ? b : a)))];
  for (const s of kandidater) {
    const alleI = valgPerKonsert.map(v => v.find(o => o.salId === s.id));
    if (alleI.every(Boolean)) start.push(alleI);
  }
  const utenFast = valgPerKonsert.map(v => v.filter(o => fasteLeiebetalinger(kandidater.find(s => s.id === o.salId)).length === 0));
  if (utenFast.every(v => v.length)) { const r = alleKombinasjoner(utenFast); if (r) start.push(r.valg); }
  let best = null;
  for (const valg of start) {
    let naa = regn(valg), bedret = true;
    while (bedret) {
      bedret = false;
      for (let i = 0; i < program.length; i++) {
        for (const o of valgPerKonsert[i]) {
          if (o === naa.valg[i]) continue;
          const r = regn(naa.valg.map((v, j) => (j === i ? o : v)));
          if (bedre(r, naa)) { naa = r; bedret = true; }
        }
      }
    }
    if (!best || bedre(naa, best)) best = naa;
  }
  return best;
}


// ---- src/standard-2027.js ----
// Sceneskift våren 2027 slik casen i MET3 AK2 beskriver den. Dette er utgangspunktet i alt:
// siden åpner med denne sesongen, og «tilbake til casen» henter verdier herfra.
// Kilder: oppgaveteksten (Majas forutsetninger og de tre tilbudene), program.html på
// Sceneskifts case-nettside, og 2026-salget fra ordreeksporten (betalte billetter uten
// avbrutte og dupliserte transaksjoner, se forstaelse.md kap. 2).

const SESONG_2027 = {
  navn: "Sceneskift våren 2027",
  aar: 2027,
  billettpris: 350,          // kr per betalt billett, alle billetter (ingen rabatter i 2027)
  gebyr: 10,                 // kr per betalt billett, trekkes i billettoppgjøret
  oppgjorEtter: 1,           // måneder fra konserten til billettoppgjøret. Oppgaveteksten: måneden etter
  utgiftPerBillett: 10,      // andre publikumsavhengige utgifter, betalt i konsertmåneden
  pakke: 60000,              // artist og øvrig produksjon (Rigg & Ro), fast per konsert
  pakkeDel1Andel: 0.5,       // halvparten måneden før, resten i konsertmåneden
  rente: 0.04,               // real årsrente
  konvensjon: "aar",         // (1 + r)^(t/12). "maaned" gir (1 + r/12)^t
  ramme: 250000,             // startfinansiering Maja tror hun kan skaffe
  etterspoerselsfaktor: 1,   // 1 = Majas premiss: samme salg som 2026
  laanRente: 0.12,           // årlig rente på lån ut over rammen (kassekreditt). Gruppas antakelse, ikke fra casen
  // Utvidelser utenfor casen. Oppgaveteksten: «Utover postene i tabellen og lokaleleien er det ingen andre inntekter
  // eller kostnader.» Derfor står de på 0, som gir casens tall. De kan settes for å vise hva som skjer om det ikke stemmer.
  barPerGjest: 0,            // omsetning i baren per betalt billett, kr
  barAndel: 0,               // Sceneskifts andel av baromsetningen, gjøres opp måneden etter som billettene
  uforutsett: 0,             // buffer for kostnader pakken ikke dekker, kr per konsert, betalt i konsertmåneden
  markedsforing: 0,          // ekstra markedsføring for hele sesongen, fordelt likt på konsertene, betalt måneden før. Utenfor casen
  laanType: "kassekreditt",  // lån ut over rammen: "kassekreditt" (det som trengs hver måned) eller "fast" (fast beløp fra laanStart)
  laanStart: 0,              // fast lån: måneden lånet tas opp (0 = før januar)
  laanSlutt: null,           // fast lån: måneden det betales tilbake (null = når saldoen er innenfor rammen igjen)
  laanBelop: null,           // fast lån: beløpet (null = det største som trengs)
  scenarioer: [],            // fylles med SCENARIOER_2027 under
  maanedsnavn: ["Før januar", "Januar", "Februar", "Mars", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Desember"],
};

// Scenarioene fra arbeidsboka (Forutsetninger B13:F17). Hvert scenario setter etterspørselsfaktoren og
// pakkeprisen. Nivåene og begrunnelsene er gruppas, teksten er den samme som i arbeidsboka.
const SCENARIOER_2027 = [
  { navn: "Basis", etterspoerselsfaktor: 1, pakke: 60000,
    begrunnelse: "Majas premiss: samme salg som tilsvarende konsert i 2026. Rigg & Ro-tilbudet på 60 000 kr." },
  { navn: "Lav etterspørsel", etterspoerselsfaktor: 0.8, pakke: 60000,
    begrunnelse: "Student- og tidligrabatten forsvinner. 1 203 av 3 380 betalte billetter i 2026 (36 %) var rabatterte og blir 9 til 17 % dyrere. Nivået er gruppas antakelse." },
  { navn: "Høyere pakkepris", etterspoerselsfaktor: 1, pakke: 66000,
    begrunnelse: "Rigg & Ro kan revidere tilbudet før signering. 10 % høyere pris er gruppas antakelse." },
  { navn: "Samlet", etterspoerselsfaktor: 0.8, pakke: 66000,
    begrunnelse: "Lav etterspørsel og høyere pakkepris samtidig (oppgavens samlede scenario). Høy etterspørsel er ikke med." },
  { navn: "Høy etterspørsel", etterspoerselsfaktor: 1.2, pakke: 60000, oppside: true,
    begrunnelse: "Oppside: 20 % flere betalte billetter enn i 2026. Gruppas antakelse, inngår ikke i beslutningsreglene." },
];
SESONG_2027.scenarioer = SCENARIOER_2027;

const SALER_2027 = [
  {
    id: "A", navn: "Lune Sal", kort: "A", farge: "blaa",
    beskrivelse: "Liten kultursal i et tidligere snekkerverksted. Lav scene, intimt.",
    kilde: "https://alu042.github.io/met3-lune-sal/", bilde: "img/lune-sal.webp",
    kapasitet: { staa: null, sitte: 250 }, sitteAntatt: false, lokaleeffekt: 1,
    kapasitetNotat: "Tilbudet: 250 salgbare plasser. Nettsiden sier 270 seter. Regnes som sittende sal uten ståoppsett (antatt).",
    kunHelSesong: false,
    leie: [{ type: "perKonsert", belop: 9000, naar: "konsertmaaned" }],
  },
  {
    id: "B", navn: "Søyleverket", kort: "B", farge: "gul",
    beskrivelse: "Kulturrom med flatt gulv, fast scene og løse stoler. Fast sesongleie.",
    kilde: "https://alu042.github.io/met3-soyleverket/", bilde: "img/soyleverket.webp",
    kapasitet: { staa: 450, sitte: 250 }, sitteAntatt: true, lokaleeffekt: 1,
    kapasitetNotat: "Tilbudet: 450 salgbare plasser. Nettsiden sier inntil 500 personer. Sitteplasser 250 er antatt (løse stoler på flatt gulv).",
    kunHelSesong: true,
    leie: [
      { type: "engang", belop: 35000, tidspunkt: 0, navn: "Engangstilpasning" },
      { type: "sesong", belop: 140000, plan: [{ tidspunkt: 0, andel: 0.5 }, { tidspunkt: 3, andel: 0.5 }], navn: "Sesongleie" },
    ],
  },
  {
    id: "C", navn: "Skarvkaien", kort: "C", farge: "rosa",
    beskrivelse: "Havnelager med fast scene og åpent gulv. Leien følger billettoppgjøret.",
    kilde: "https://alu042.github.io/met3-skarvkaien/", bilde: "img/skarvkaien.webp",
    kapasitet: { staa: 450, sitte: 200 }, sitteAntatt: true, lokaleeffekt: 1,
    kapasitetNotat: "Tilbudet: 450 salgbare plasser. Nettsiden sier inntil 490 stående. Sitteplasser 200 er antatt (kan rigges sittende).",
    kunHelSesong: false,
    leie: [{ type: "andel", andel: 0.18, minimum: 7500, naar: "maanedEtter" }],
  },
];

// Programmet fra program.html, 2026-salget fra ordrene (K01 til K12 i samme rekkefølge),
// og tilsvarende konsert i 2026 fra arkiv.html og oppgjørsfila (navn, lokale, total kapasitet).
// Verkstedet (320) og Maskinhallen (550) er lokalene Sceneskift brukte i 2026.
const P = [
  [1, "15.01", "June Varde", "Indiefolk", "Solo, gitar", 1, 140, "Låtskriverkveld", "Verkstedet", 320],
  [2, "29.01", "Mellomlys", "Drømmepop", "Duo, gitar og synther", 1, 190, "To stemmer", "Verkstedet", 320],
  [3, "12.02", "Liv Eik", "Nordisk soul", "Band, tangenter, bass og trommer", 2, 230, "Soul på verkstedet", "Verkstedet", 320],
  [4, "26.02", "Blåtimekvartetten", "Jazz", "Kvartett", 2, 310, "Fredagsjazz", "Maskinhallen", 550],
  [5, "12.03", "Ravlinje", "Elektronika", "Duo, synther og trommemaskiner", 3, 370, "Elektronisk vår", "Maskinhallen", 550],
  [6, "26.03", "Vesperhagen", "Alternativ pop", "Femmannsband", 3, 480, "Pop i hallen", "Maskinhallen", 550],
  [7, "09.04", "Iben Vår", "Visepop", "Solo, piano og gitar", 4, 160, "Nære viser", "Verkstedet", 320],
  [8, "23.04", "Sølvregn", "Shoegaze", "Band, to gitarer, bass og trommer", 4, 250, "Gitarer i skumringen", "Verkstedet", 320],
  [9, "07.05", "Dobbeltspor", "Indierock", "Band, to vokalister", 5, 330, "Bandfredag", "Maskinhallen", 550],
  [10, "28.05", "Nattfiol", "Synthpop", "Trio, vokal, synther og elektroniske trommer", 5, 420, "Synthnatt", "Maskinhallen", 550],
  [11, "11.06", "Ada Mørk", "Soul / jazz", "Vokal med trio", 6, 210, "Soul i juni", "Verkstedet", 320],
  [12, "25.06", "Glassmorgen", "Elektronisk pop", "Duo, vokal, keyboard og elektronikk", 6, 290, "Vårens siste tone", "Maskinhallen", 550],
];

const PROGRAM_2027 = P.map(([nr, dato, artist, sjanger, besetning, maaned, salg2026, navn2026, lokale2026, kap2026]) => ({
  nr, dato, artist, sjanger, besetning, maaned, salg2026,
  i2026: { navn: navn2026, lokale: lokale2026, kapasitet: kap2026 },
  forventetSalg: salg2026,
  salId: "C",            // casens råd som utgangspunkt
  pakkeAvvik: 0,         // utvidelse: pakken for denne konserten minus sesongens pakke. 0 i casen (fast pris for alle)
  oppsett: "staa",
  notat: nr === 6 ? "«Vårens største navn» ifølge Sceneskift" : "",
}));

const LOKALER_2026 = [
  { navn: "Verkstedet", kapasitet: 320, beskrivelse: "Lyst rom med spor av det gamle seilloftet, lav scene. Ligner Lune Sal i størrelse og stemning." },
  { navn: "Maskinhallen", kapasitet: 550, beskrivelse: "Takhøyde, mørke flater, plass til store lydlandskap. Ligner Skarvkaien." },
];

const SJANGRE = [
  "Indiefolk", "Drømmepop", "Nordisk soul", "Jazz", "Elektronika", "Alternativ pop",
  "Visepop", "Shoegaze", "Indierock", "Synthpop", "Soul / jazz", "Elektronisk pop",
  "Pop", "Rock", "Hiphop", "Folk", "Klassisk", "Annet",
];

function standardSesong() {
  return JSON.parse(JSON.stringify({ sesong: SESONG_2027, saler: SALER_2027, program: PROGRAM_2027 }));
}


// ---- src/data-2026.js ----
// Generert av scripts/data-fra-csv.js fra data/*.csv. Rediger CSV-filene, ikke denne fila.
// Flytbilletts ordreeksport og oppgjør for Sceneskift 2026, slik casen ga dem (MET3 AK2). Ingen personopplysninger.
const ORDRER_2026_NAVN = "flytbillett-ordrer-sceneskift-2026.csv";
const ORDRER_2026_CSV = "﻿Transaksjon;Tidspunkt;Konsertkode;Type;Gjelder ordre;Status;Billettype;Kanal;Antall;Pris (kr);Beløp (kr)\r\nFB-26-00001;2025-11-16 12:10;K01;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00002;2025-11-16 12:12;K01;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00003;2025-11-16 16:06;K01;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00004;2025-11-16 17:28;K01;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00005;2025-11-16 17:56;K01;Ordre;;Avbrutt;Tidlig;Nett;2;320;640\r\nFB-26-00006;2025-11-16 18:16;K01;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00007;2025-11-16 18:18;K01;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00008;2025-11-16 19:48;K01;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00009;2025-11-16 21:00;K01;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00010;2025-11-16 23:18;K01;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00011;2025-12-03 07:31;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00012;2025-12-03 07:41;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00013;2025-12-03 08:34;K03;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00014;2025-12-03 09:51;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00015;2025-12-03 10:20;K03;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00016;2025-12-03 13:43;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00017;2025-12-03 13:50;K03;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00018;2025-12-03 15:10;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00019;2025-12-03 16:38;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00020;2025-12-03 17:49;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00021;2025-12-03 19:27;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00022;2025-12-03 20:09;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00023;2025-12-03 20:11;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00024;2025-12-03 20:33;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00025;2025-12-03 20:46;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00026;2025-12-03 22:34;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00027;2025-12-03 22:36;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00028;2025-12-03 23:05;K03;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00029;2025-12-07 07:33;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00030;2025-12-07 08:00;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00031;2025-12-07 10:42;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00032;2025-12-07 11:14;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00033;2025-12-07 11:36;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00034;2025-12-07 12:14;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00035;2025-12-07 13:09;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00036;2025-12-07 14:01;K01;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00037;2025-12-07 15:03;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00038;2025-12-07 15:43;K01;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00039;2025-12-07 19:08;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00040;2025-12-07 23:02;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00041;2025-12-07 23:43;K01;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00042;2025-12-07 23:50;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00043;2025-12-08 08:58;K02;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00044;2025-12-08 10:00;K02;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00045;2025-12-08 11:08;K02;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00046;2025-12-08 12:48;K02;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00047;2025-12-08 17:00;K02;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00048;2025-12-08 20:48;K02;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00049;2025-12-08 22:50;K02;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00050;2025-12-19 07:11;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00051;2025-12-19 07:45;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00052;2025-12-19 08:05;K03;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00053;2025-12-19 08:19;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00054;2025-12-19 13:21;K03;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00055;2025-12-19 13:45;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00056;2025-12-19 14:20;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00057;2025-12-19 14:26;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00058;2025-12-19 14:34;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00059;2025-12-19 14:46;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00060;2025-12-19 15:55;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00061;2025-12-19 18:25;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00062;2025-12-19 19:47;K03;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00063;2025-12-19 20:23;K03;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00064;2025-12-19 21:07;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00065;2025-12-19 21:23;K03;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00066;2025-12-19 21:45;K03;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00067;2025-12-19 23:20;K03;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00068;2025-12-23 07:12;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00069;2025-12-23 09:42;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00070;2025-12-23 09:46;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00071;2025-12-23 11:19;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00072;2025-12-23 18:59;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00073;2025-12-23 19:35;K01;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00074;2025-12-23 20:00;K01;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00075;2025-12-23 21:01;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00076;2025-12-23 21:51;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00077;2025-12-23 23:16;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00078;2025-12-23 23:17;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00079;2026-01-01 07:13;K03;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00080;2026-01-01 07:38;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00081;2026-01-01 08:33;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00082;2026-01-01 10:44;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00083;2026-01-01 11:15;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00084;2026-01-01 12:31;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00085;2026-01-01 13:05;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00086;2026-01-01 13:15;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00087;2026-01-01 13:35;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00088;2026-01-01 14:04;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00089;2026-01-01 14:23;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00090;2026-01-01 14:45;K03;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00091;2026-01-01 14:49;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00092;2026-01-01 15:09;K03;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00093;2026-01-01 15:21;K03;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00094;2026-01-01 15:26;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00095;2026-01-01 15:48;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00096;2026-01-01 16:46;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00097;2026-01-01 18:51;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00098;2026-01-01 19:40;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00099;2026-01-01 20:51;K03;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00100;2026-01-01 21:01;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00101;2026-01-01 23:12;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00102;2026-01-01 23:37;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00103;2026-01-01 23:40;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00104;2026-01-03 07:37;K01;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00105;2026-01-03 08:51;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00106;2026-01-03 11:14;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00107;2026-01-03 11:43;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00108;2026-01-03 12:20;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00109;2026-01-03 14:55;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00110;2026-01-03 16:46;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00111;2026-01-03 17:29;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00112;2026-01-03 18:12;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00113;2026-01-03 19:59;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00114;2026-01-03 21:33;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00115;2026-01-03 21:41;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00116;2026-01-03 21:54;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00117;2026-01-03 22:27;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00118;2026-01-03 22:45;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00119;2026-01-03 23:35;K01;Ordre;;Avbrutt;Ordinær;Nett;3;350;1050\r\nFB-26-00120;2026-01-06 07:36;K04;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00121;2026-01-06 07:40;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00122;2026-01-06 08:10;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00123;2026-01-06 12:43;K04;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00124;2026-01-06 15:30;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00125;2026-01-06 17:10;K04;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00126;2026-01-06 18:51;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00127;2026-01-06 19:11;K04;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00128;2026-01-06 20:35;K04;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00129;2026-01-06 20:42;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00130;2026-01-06 21:02;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00131;2026-01-06 22:03;K04;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00132;2026-01-06 22:28;K04;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00133;2026-01-08 07:07;K02;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00134;2026-01-08 07:35;K02;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00135;2026-01-08 11:04;K02;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00136;2026-01-08 14:26;K02;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00137;2026-01-08 16:57;K02;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00138;2026-01-08 17:43;K02;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00139;2026-01-08 18:01;K02;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00140;2026-01-08 18:40;K02;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00141;2026-01-08 19:14;K02;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00142;2026-01-08 23:51;K02;Ordre;;Fullført;Student;Nett;1;300;300\r\nRF-26-0001;2026-01-09 09:48;K01;Refusjon;FB-26-00010;Fullført;Tidlig;Nett;-4;320;-1280\r\nFB-26-00143;2026-01-10 07:08;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00144;2026-01-10 07:29;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00145;2026-01-10 07:40;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00146;2026-01-10 08:58;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00147;2026-01-10 09:28;K01;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00148;2026-01-10 09:32;K01;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00149;2026-01-10 09:57;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00150;2026-01-10 10:31;K01;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00151;2026-01-10 10:40;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00152;2026-01-10 10:58;K05;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00153;2026-01-10 11:38;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00154;2026-01-10 11:45;K01;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00155;2026-01-10 12:08;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00156;2026-01-10 12:35;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00157;2026-01-10 12:38;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00158;2026-01-10 13:35;K01;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00159;2026-01-10 14:07;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00160;2026-01-10 14:07;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00161;2026-01-10 14:07;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00162;2026-01-10 15:45;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00163;2026-01-10 16:25;K05;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00164;2026-01-10 16:40;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00165;2026-01-10 16:56;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00166;2026-01-10 17:12;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00167;2026-01-10 17:57;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00168;2026-01-10 18:25;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00169;2026-01-10 18:26;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00170;2026-01-10 18:52;K01;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00171;2026-01-10 19:58;K05;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00172;2026-01-10 20:01;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00173;2026-01-10 20:46;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00174;2026-01-10 21:28;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00175;2026-01-10 21:56;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00176;2026-01-10 22:13;K01;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00177;2026-01-10 22:42;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00178;2026-01-10 23:50;K05;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00179;2026-01-10 23:57;K05;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00180;2026-01-11 10:42;K01;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00181;2026-01-13 07:27;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00182;2026-01-13 08:21;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00183;2026-01-13 10:23;K03;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00184;2026-01-13 10:57;K03;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00185;2026-01-13 11:25;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00186;2026-01-13 14:10;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00187;2026-01-13 14:19;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00188;2026-01-13 16:17;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00189;2026-01-13 18:05;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00190;2026-01-13 18:11;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00191;2026-01-13 19:16;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00192;2026-01-13 19:42;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00193;2026-01-13 21:19;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00194;2026-01-13 22:18;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00195;2026-01-14 07:14;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00196;2026-01-14 07:18;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00197;2026-01-14 07:33;K01;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00198;2026-01-14 07:34;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00199;2026-01-14 07:37;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00200;2026-01-14 08:48;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00201;2026-01-14 08:56;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00202;2026-01-14 09:07;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00203;2026-01-14 09:52;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00204;2026-01-14 09:57;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00205;2026-01-14 10:23;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00206;2026-01-14 11:23;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00207;2026-01-14 11:37;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00208;2026-01-14 11:44;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00209;2026-01-14 11:52;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00210;2026-01-14 12:26;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00211;2026-01-14 12:43;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00212;2026-01-14 13:08;K01;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00213;2026-01-14 14:43;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00214;2026-01-14 14:44;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00215;2026-01-14 14:49;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00216;2026-01-14 14:53;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00217;2026-01-14 15:11;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00218;2026-01-14 15:16;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00219;2026-01-14 15:30;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00220;2026-01-14 15:34;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00221;2026-01-14 15:35;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00222;2026-01-14 16:53;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00223;2026-01-14 17:23;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00224;2026-01-14 18:20;K01;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00225;2026-01-14 18:23;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00226;2026-01-14 18:42;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00227;2026-01-14 19:13;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00228;2026-01-14 19:18;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00229;2026-01-14 19:31;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00230;2026-01-14 19:42;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00231;2026-01-14 20:17;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00232;2026-01-14 20:50;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00233;2026-01-14 21:37;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00234;2026-01-14 22:21;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00235;2026-01-14 22:25;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00236;2026-01-14 23:08;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00237;2026-01-14 23:13;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00238;2026-01-14 23:34;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00239;2026-01-14 23:53;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00240;2026-01-14 23:56;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00241;2026-01-14 23:58;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00242;2026-01-15 15:09;K01;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00243;2026-01-16 11:21;K01;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00244;2026-01-16 11:53;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00245;2026-01-16 12:39;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00246;2026-01-16 12:59;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00247;2026-01-16 14:48;K01;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00248;2026-01-16 14:56;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00249;2026-01-16 16:22;K01;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00250;2026-01-16 17:44;K01;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00251;2026-01-16 17:54;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00252;2026-01-16 18:57;K01;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00253;2026-01-16 18:57;K01;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00254;2026-01-19 07:54;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00255;2026-01-19 08:22;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00256;2026-01-19 09:38;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00257;2026-01-19 09:43;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00258;2026-01-19 11:51;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00259;2026-01-19 12:05;K02;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00260;2026-01-19 13:22;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00261;2026-01-19 15:15;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00262;2026-01-19 17:33;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00263;2026-01-19 18:19;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00264;2026-01-19 18:20;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00265;2026-01-19 19:04;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00266;2026-01-19 19:29;K02;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-00267;2026-01-19 19:31;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00268;2026-01-19 19:46;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00269;2026-01-19 20:01;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00270;2026-01-19 21:08;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00271;2026-01-19 22:31;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0002;2026-01-24 20:45;K02;Refusjon;FB-26-00048;Fullført;Tidlig;Nett;-4;320;-1280\r\nFB-26-00272;2026-01-25 07:12;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00273;2026-01-25 09:20;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00274;2026-01-25 09:47;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00275;2026-01-25 09:51;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00276;2026-01-25 09:52;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00277;2026-01-25 11:02;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00278;2026-01-25 11:47;K02;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00279;2026-01-25 11:56;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00280;2026-01-25 12:38;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00281;2026-01-25 12:59;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00282;2026-01-25 13:36;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00283;2026-01-25 14:17;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00284;2026-01-25 15:20;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00285;2026-01-25 16:26;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00286;2026-01-25 17:13;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00287;2026-01-25 17:55;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00288;2026-01-25 17:58;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00289;2026-01-25 18:03;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00290;2026-01-25 18:33;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00291;2026-01-25 20:17;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00292;2026-01-25 20:44;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00293;2026-01-25 21:06;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00294;2026-01-25 21:57;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00295;2026-01-25 21:57;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00296;2026-01-25 23:25;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00297;2026-01-26 02:32;K02;Ordre;;Avbrutt;Ordinær;Nett;3;350;1050\r\nRF-26-0003;2026-01-26 15:00;K02;Refusjon;FB-26-00138;Fullført;Student;Nett;-1;300;-300\r\nFB-26-00298;2026-01-26 16:31;K02;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00299;2026-01-27 08:58;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00300;2026-01-27 08:59;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00301;2026-01-27 09:03;K02;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00302;2026-01-27 11:06;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00303;2026-01-27 11:09;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00304;2026-01-27 11:35;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00305;2026-01-27 12:37;K03;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00306;2026-01-27 13:51;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00307;2026-01-27 14:35;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00308;2026-01-27 15:04;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00309;2026-01-27 16:05;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00310;2026-01-27 16:28;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00311;2026-01-27 16:37;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00312;2026-01-27 16:54;K02;Ordre;;Fullført;Fribillett;Arrangør;4;0;0\r\nFB-26-00313;2026-01-27 17:00;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00314;2026-01-27 17:11;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00315;2026-01-27 17:46;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00316;2026-01-27 19:01;K02;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00317;2026-01-27 20:55;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00318;2026-01-27 21:30;K03;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00319;2026-01-27 21:37;K03;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00320;2026-01-27 23:25;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00321;2026-01-28 07:13;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00322;2026-01-28 07:38;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00323;2026-01-28 09:59;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00324;2026-01-28 12:10;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00325;2026-01-28 12:37;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00326;2026-01-28 12:51;K02;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00327;2026-01-28 13:38;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00328;2026-01-28 13:54;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00329;2026-01-28 15:46;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00330;2026-01-28 16:31;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00331;2026-01-28 17:10;K02;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00332;2026-01-28 17:33;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00333;2026-01-28 17:41;K02;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00334;2026-01-28 18:53;K02;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00335;2026-01-30 07:18;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00336;2026-01-30 07:29;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00337;2026-01-30 07:47;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00338;2026-01-30 08:24;K06;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00339;2026-01-30 08:50;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00340;2026-01-30 09:31;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00341;2026-01-30 09:31;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00342;2026-01-30 09:34;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00343;2026-01-30 09:54;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00344;2026-01-30 10:04;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00345;2026-01-30 10:34;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00346;2026-01-30 11:06;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00347;2026-01-30 11:06;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00348;2026-01-30 11:20;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00349;2026-01-30 11:35;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00350;2026-01-30 11:43;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00351;2026-01-30 11:45;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00352;2026-01-30 11:46;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00353;2026-01-30 11:47;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00354;2026-01-30 11:59;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00355;2026-01-30 12:03;K02;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00356;2026-01-30 12:19;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00357;2026-01-30 12:26;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00358;2026-01-30 12:53;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00359;2026-01-30 13:18;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00360;2026-01-30 13:47;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00361;2026-01-30 13:47;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00362;2026-01-30 14:00;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00363;2026-01-30 14:03;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00364;2026-01-30 14:09;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00365;2026-01-30 14:12;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00366;2026-01-30 14:41;K06;Ordre;;Avbrutt;Tidlig;Nett;2;320;640\r\nFB-26-00367;2026-01-30 14:57;K02;Ordre;;Fullført;Ordinær;Skranke;6;350;2100\r\nFB-26-00368;2026-01-30 15:00;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00369;2026-01-30 15:17;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00370;2026-01-30 15:27;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00371;2026-01-30 15:28;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00372;2026-01-30 15:30;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00373;2026-01-30 15:35;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00374;2026-01-30 15:36;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00375;2026-01-30 15:37;K06;Ordre;;Avbrutt;Tidlig;Nett;2;320;640\r\nFB-26-00376;2026-01-30 15:40;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00377;2026-01-30 15:41;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00378;2026-01-30 16:05;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00379;2026-01-30 16:07;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00380;2026-01-30 16:46;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00381;2026-01-30 16:47;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00382;2026-01-30 17:07;K02;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00383;2026-01-30 17:29;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00384;2026-01-30 17:47;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00385;2026-01-30 18:13;K02;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00386;2026-01-30 18:29;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00387;2026-01-30 18:42;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00388;2026-01-30 18:59;K02;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00389;2026-01-30 19:31;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00390;2026-01-30 19:47;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00391;2026-01-30 19:59;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00392;2026-01-30 20:21;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00393;2026-01-30 20:30;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00394;2026-01-30 21:23;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00395;2026-01-30 21:44;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00396;2026-01-30 21:48;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00397;2026-01-30 22:21;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00398;2026-01-30 23:05;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00399;2026-01-30 23:12;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00400;2026-01-30 23:34;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00401;2026-01-30 23:42;K06;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00402;2026-01-30 23:48;K06;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00403;2026-01-30 23:57;K06;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00404;2026-01-31 08:01;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00405;2026-01-31 08:09;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00406;2026-01-31 09:01;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00407;2026-01-31 10:15;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00408;2026-01-31 10:40;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00409;2026-01-31 11:01;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00410;2026-01-31 11:05;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00411;2026-01-31 11:39;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00412;2026-01-31 12:35;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00413;2026-01-31 13:52;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00414;2026-01-31 13:59;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00415;2026-01-31 15:18;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00416;2026-01-31 15:41;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00417;2026-01-31 15:42;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00418;2026-01-31 15:45;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00419;2026-01-31 16:13;K05;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00420;2026-01-31 16:15;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00421;2026-01-31 16:28;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00422;2026-01-31 17:48;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00423;2026-01-31 18:05;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00424;2026-01-31 18:07;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00425;2026-01-31 18:28;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00426;2026-01-31 18:30;K05;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00427;2026-01-31 18:33;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00428;2026-01-31 18:57;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00429;2026-01-31 19:21;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00430;2026-01-31 19:24;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00431;2026-01-31 20:53;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00432;2026-01-31 21:09;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00433;2026-01-31 21:16;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00434;2026-01-31 21:43;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00435;2026-01-31 22:30;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00436;2026-02-03 07:17;K03;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00437;2026-02-03 08:49;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00438;2026-02-03 13:31;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00439;2026-02-03 16:21;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00440;2026-02-03 17:12;K03;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00441;2026-02-03 17:34;K03;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00442;2026-02-03 20:11;K03;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00443;2026-02-06 08:14;K04;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00444;2026-02-06 08:23;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00445;2026-02-06 11:18;K04;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00446;2026-02-06 11:25;K04;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00447;2026-02-06 11:53;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00448;2026-02-06 12:08;K04;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00449;2026-02-06 12:38;K04;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00450;2026-02-06 15:36;K04;Ordre;;Fullført;Student;Nett;5;300;1500\r\nRF-26-0004;2026-02-06 15:39;K03;Refusjon;FB-26-00013;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-00451;2026-02-06 16:20;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00452;2026-02-06 17:21;K04;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00453;2026-02-06 17:57;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00454;2026-02-06 19:23;K04;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00455;2026-02-06 20:17;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00456;2026-02-06 21:57;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00457;2026-02-06 22:16;K04;Ordre;;Avbrutt;Student;Nett;1;300;300\r\nFB-26-00458;2026-02-06 23:53;K04;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00459;2026-02-07 12:54;K03;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00460;2026-02-08 11:49;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00461;2026-02-08 12:41;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00462;2026-02-08 12:59;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00463;2026-02-08 13:07;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00464;2026-02-08 13:27;K03;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00465;2026-02-08 13:52;K03;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00466;2026-02-08 13:56;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00467;2026-02-08 18:12;K03;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00468;2026-02-08 19:40;K03;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0005;2026-02-08 23:37;K03;Refusjon;FB-26-00063;Fullført;Tidlig;Nett;-2;320;-640\r\nRF-26-0006;2026-02-10 21:48;K03;Refusjon;FB-26-00092;Fullført;Ordinær;Nett;-1;350;-350\r\nFB-26-00469;2026-02-11 13:34;K03;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00470;2026-02-12 07:33;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00471;2026-02-12 07:45;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00472;2026-02-12 08:25;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00473;2026-02-12 08:49;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00474;2026-02-12 09:02;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00475;2026-02-12 09:22;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00476;2026-02-12 09:33;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00477;2026-02-12 09:37;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00478;2026-02-12 10:35;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00479;2026-02-12 10:41;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00480;2026-02-12 10:43;K03;Ordre;;Fullført;Fribillett;Arrangør;3;0;0\r\nFB-26-00481;2026-02-12 10:51;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00482;2026-02-12 10:51;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00483;2026-02-12 11:15;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00484;2026-02-12 11:28;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00485;2026-02-12 11:43;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00486;2026-02-12 12:10;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00487;2026-02-12 12:33;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00488;2026-02-12 12:53;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00489;2026-02-12 12:56;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00490;2026-02-12 13:40;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00491;2026-02-12 13:48;K06;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00492;2026-02-12 14:07;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00493;2026-02-12 14:39;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00494;2026-02-12 16:16;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00495;2026-02-12 16:51;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00496;2026-02-12 18:06;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00497;2026-02-12 18:06;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00498;2026-02-12 18:09;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00499;2026-02-12 18:11;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00500;2026-02-12 19:11;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00501;2026-02-12 19:18;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00502;2026-02-12 19:39;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00503;2026-02-12 19:51;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00504;2026-02-12 20:02;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00505;2026-02-12 21:10;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00506;2026-02-12 21:28;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00507;2026-02-12 21:34;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00508;2026-02-12 22:11;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00509;2026-02-12 22:24;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00510;2026-02-12 22:45;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00511;2026-02-12 22:50;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00512;2026-02-12 23:05;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00513;2026-02-12 23:11;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00514;2026-02-12 23:43;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00515;2026-02-12 23:45;K06;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00516;2026-02-13 04:10;K06;Ordre;;Avbrutt;Ordinær;Nett;3;350;1050\r\nFB-26-00517;2026-02-13 11:25;K03;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00518;2026-02-13 11:51;K03;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00519;2026-02-13 12:29;K03;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-00520;2026-02-13 13:22;K03;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00521;2026-02-13 13:27;K03;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00522;2026-02-13 13:31;K03;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00523;2026-02-13 15:54;K03;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00524;2026-02-13 16:24;K03;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00525;2026-02-13 16:26;K03;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-00526;2026-02-13 17:25;K03;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00527;2026-02-16 07:43;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00528;2026-02-16 08:18;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00529;2026-02-16 08:45;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00530;2026-02-16 09:10;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00531;2026-02-16 09:26;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00532;2026-02-16 09:28;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00533;2026-02-16 09:59;K05;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00534;2026-02-16 10:37;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00535;2026-02-16 11:01;K05;Ordre;;Fullført;Student;Nett;6;300;1800\r\nFB-26-00536;2026-02-16 11:05;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00537;2026-02-16 12:23;K05;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00538;2026-02-16 13:49;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00539;2026-02-16 15:33;K05;Ordre;;Avbrutt;Student;Nett;2;300;600\r\nFB-26-00540;2026-02-16 15:50;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00541;2026-02-16 15:53;K05;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00542;2026-02-16 16:06;K05;Ordre;;Fullført;Student;Nett;6;300;1800\r\nFB-26-00543;2026-02-16 16:50;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00544;2026-02-16 17:31;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00545;2026-02-16 17:38;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00546;2026-02-16 17:48;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00547;2026-02-16 18:07;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00548;2026-02-16 20:07;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00549;2026-02-16 20:24;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00550;2026-02-16 20:58;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00551;2026-02-16 21:24;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00552;2026-02-16 23:26;K05;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00553;2026-02-17 07:22;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00554;2026-02-17 07:27;K07;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00555;2026-02-17 07:38;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00556;2026-02-17 08:02;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00557;2026-02-17 08:28;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00558;2026-02-17 11:13;K04;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00559;2026-02-17 11:26;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00560;2026-02-17 11:52;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00561;2026-02-17 12:51;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00562;2026-02-17 13:36;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00563;2026-02-17 13:59;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00564;2026-02-17 14:04;K07;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00565;2026-02-17 14:06;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00566;2026-02-17 14:18;K04;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00567;2026-02-17 14:33;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00568;2026-02-17 15:13;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00569;2026-02-17 15:27;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00570;2026-02-17 17:05;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00571;2026-02-17 18:12;K07;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00572;2026-02-17 18:50;K07;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00573;2026-02-17 18:57;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00574;2026-02-17 19:04;K04;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00575;2026-02-17 19:18;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00576;2026-02-17 19:41;K07;Ordre;;Avbrutt;Tidlig;Nett;2;320;640\r\nFB-26-00577;2026-02-17 20:32;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00578;2026-02-17 20:52;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00579;2026-02-17 22:01;K07;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00580;2026-02-17 22:18;K07;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00581;2026-02-17 22:26;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00582;2026-02-17 22:44;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00583;2026-02-17 22:48;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nRF-26-0007;2026-02-21 08:27;K04;Refusjon;FB-26-00127;Fullført;Tidlig;Nett;-4;320;-1280\r\nFB-26-00584;2026-02-21 08:34;K08;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00585;2026-02-21 09:20;K08;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00586;2026-02-21 11:35;K08;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00587;2026-02-21 15:10;K08;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00588;2026-02-21 17:06;K08;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00589;2026-02-21 17:23;K08;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00590;2026-02-21 17:24;K08;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00591;2026-02-21 18:16;K08;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00592;2026-02-21 19:22;K08;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00593;2026-02-21 20:19;K08;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nRF-26-0008;2026-02-21 20:56;K04;Refusjon;FB-26-00123;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-00594;2026-02-21 21:39;K08;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00595;2026-02-21 22:21;K08;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00596;2026-02-23 07:01;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00597;2026-02-23 07:07;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00598;2026-02-23 08:03;K04;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00599;2026-02-23 11:12;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00600;2026-02-23 11:26;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00601;2026-02-23 12:11;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00602;2026-02-23 12:13;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00603;2026-02-23 12:53;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00604;2026-02-23 13:20;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00605;2026-02-23 13:35;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00606;2026-02-23 13:48;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00607;2026-02-23 13:51;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00608;2026-02-23 13:56;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00609;2026-02-23 14:03;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00610;2026-02-23 14:39;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00611;2026-02-23 15:26;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00612;2026-02-23 15:34;K04;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00613;2026-02-23 15:44;K04;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-00614;2026-02-23 16:21;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00615;2026-02-23 16:23;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00616;2026-02-23 16:32;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00617;2026-02-23 16:38;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00618;2026-02-23 17:53;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00619;2026-02-23 18:19;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00620;2026-02-23 18:52;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00621;2026-02-23 19:16;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00622;2026-02-23 19:25;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00623;2026-02-23 19:32;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00624;2026-02-23 19:51;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00625;2026-02-23 20:34;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00626;2026-02-23 21:07;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00627;2026-02-23 21:11;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00628;2026-02-23 21:31;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00629;2026-02-23 22:25;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00630;2026-02-23 22:28;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00631;2026-02-23 22:30;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00632;2026-02-23 22:42;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00633;2026-02-24 07:37;K06;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00634;2026-02-24 08:20;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00635;2026-02-24 09:35;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00636;2026-02-24 10:37;K04;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00637;2026-02-24 10:39;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00638;2026-02-24 11:30;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00639;2026-02-24 12:06;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00640;2026-02-24 12:49;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00641;2026-02-24 13:03;K04;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00642;2026-02-24 13:56;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00643;2026-02-24 14:07;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00644;2026-02-24 14:12;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00645;2026-02-24 14:40;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00646;2026-02-24 15:12;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00647;2026-02-24 15:16;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00648;2026-02-24 15:20;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00649;2026-02-24 15:36;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00650;2026-02-24 16:12;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00651;2026-02-24 16:30;K06;Ordre;;Fullført;Student;Nett;6;300;1800\r\nFB-26-00652;2026-02-24 17:30;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00653;2026-02-24 18:21;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00654;2026-02-24 19:29;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00655;2026-02-24 20:37;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00656;2026-02-24 20:39;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00657;2026-02-24 21:21;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00658;2026-02-24 21:28;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00659;2026-02-24 21:30;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00660;2026-02-24 21:48;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00661;2026-02-24 22:35;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00662;2026-02-24 23:57;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00663;2026-02-25 07:59;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00664;2026-02-25 08:06;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00665;2026-02-25 08:12;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00666;2026-02-25 08:45;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00667;2026-02-25 09:13;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00668;2026-02-25 10:08;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00669;2026-02-25 10:29;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00670;2026-02-25 11:02;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00671;2026-02-25 11:06;K04;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00672;2026-02-25 11:16;K09;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00673;2026-02-25 12:20;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00674;2026-02-25 12:38;K04;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00675;2026-02-25 13:06;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00676;2026-02-25 14:21;K09;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00677;2026-02-25 14:33;K09;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00678;2026-02-25 14:46;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00679;2026-02-25 14:59;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00680;2026-02-25 15:15;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00681;2026-02-25 16:23;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00682;2026-02-25 16:46;K09;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00683;2026-02-25 17:34;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00684;2026-02-25 17:39;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00685;2026-02-25 19:21;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00686;2026-02-25 20:06;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00687;2026-02-25 22:06;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00688;2026-02-25 22:20;K09;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00689;2026-02-25 22:21;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00690;2026-02-25 22:27;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00691;2026-02-25 23:25;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00692;2026-02-26 07:13;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00693;2026-02-26 07:26;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00694;2026-02-26 07:42;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00695;2026-02-26 07:43;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00696;2026-02-26 08:12;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00697;2026-02-26 09:14;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00698;2026-02-26 10:43;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00699;2026-02-26 11:42;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00700;2026-02-26 11:48;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00701;2026-02-26 12:25;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00702;2026-02-26 13:02;K04;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-00703;2026-02-26 13:06;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00704;2026-02-26 13:28;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00705;2026-02-26 13:41;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00706;2026-02-26 14:18;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00707;2026-02-26 14:21;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00708;2026-02-26 14:56;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00709;2026-02-26 15:42;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00710;2026-02-26 15:45;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00711;2026-02-26 16:14;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00712;2026-02-26 16:25;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00713;2026-02-26 16:57;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00714;2026-02-26 17:47;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00715;2026-02-26 17:55;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00716;2026-02-26 18:25;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00717;2026-02-26 18:28;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00718;2026-02-26 18:31;K04;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00719;2026-02-26 19:08;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00720;2026-02-26 19:10;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00721;2026-02-26 19:25;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00722;2026-02-26 20:02;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00723;2026-02-26 21:23;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00724;2026-02-26 21:34;K04;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00725;2026-02-26 22:34;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00726;2026-02-26 22:42;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00727;2026-02-26 22:47;K04;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00728;2026-02-26 23:06;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00729;2026-02-26 23:18;K04;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00730;2026-02-26 23:55;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00731;2026-02-26 23:56;K04;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00732;2026-02-27 00:05;K04;Ordre;;Avbrutt;Ordinær;Nett;4;350;1400\r\nFB-26-00733;2026-02-27 07:01;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00734;2026-02-27 07:13;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00735;2026-02-27 07:23;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00736;2026-02-27 07:43;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00737;2026-02-27 08:01;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00738;2026-02-27 08:50;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00739;2026-02-27 09:24;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00740;2026-02-27 09:40;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00741;2026-02-27 10:26;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00742;2026-02-27 10:29;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00743;2026-02-27 11:17;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00744;2026-02-27 11:22;K04;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00745;2026-02-27 11:49;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00746;2026-02-27 12:16;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00747;2026-02-27 12:26;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00748;2026-02-27 12:41;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00749;2026-02-27 13:04;K04;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-00750;2026-02-27 13:05;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00751;2026-02-27 13:17;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00752;2026-02-27 13:25;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00753;2026-02-27 13:35;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00754;2026-02-27 13:39;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00755;2026-02-27 14:02;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00756;2026-02-27 14:25;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00757;2026-02-27 14:30;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00758;2026-02-27 14:38;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00759;2026-02-27 14:49;K04;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00760;2026-02-27 14:58;K04;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00761;2026-02-27 15:18;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00762;2026-02-27 15:35;K05;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-00763;2026-02-27 15:50;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00764;2026-02-27 15:56;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00765;2026-02-27 16:07;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00766;2026-02-27 16:20;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00767;2026-02-27 16:29;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00768;2026-02-27 16:40;K04;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-00769;2026-02-27 17:22;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00770;2026-02-27 17:33;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00771;2026-02-27 17:38;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00772;2026-02-27 17:38;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00773;2026-02-27 17:53;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00774;2026-02-27 18:07;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00775;2026-02-27 18:15;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00776;2026-02-27 18:38;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00777;2026-02-27 18:57;K04;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00778;2026-02-27 18:58;K04;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00779;2026-02-27 19:03;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00780;2026-02-27 20:03;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00781;2026-02-27 20:09;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00782;2026-02-27 21:01;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00783;2026-02-27 21:11;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00784;2026-02-27 21:12;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00785;2026-02-27 21:13;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00786;2026-02-27 21:38;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00787;2026-02-27 22:03;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00788;2026-02-27 22:04;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00789;2026-02-27 22:38;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00790;2026-02-27 23:03;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00791;2026-02-27 23:09;K05;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00792;2026-02-27 23:20;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00793;2026-03-06 07:10;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00794;2026-03-06 07:34;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00795;2026-03-06 08:03;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00796;2026-03-06 09:39;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00797;2026-03-06 09:39;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00798;2026-03-06 10:00;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00799;2026-03-06 10:09;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00800;2026-03-06 11:01;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00801;2026-03-06 11:17;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00802;2026-03-06 11:31;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00803;2026-03-06 11:57;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00804;2026-03-06 12:08;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00805;2026-03-06 12:37;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00806;2026-03-06 13:09;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00807;2026-03-06 13:43;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00808;2026-03-06 15:12;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00809;2026-03-06 15:37;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00810;2026-03-06 15:41;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00811;2026-03-06 15:43;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00812;2026-03-06 16:09;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00813;2026-03-06 16:10;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00814;2026-03-06 16:24;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00815;2026-03-06 16:49;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00816;2026-03-06 17:20;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00817;2026-03-06 17:23;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00818;2026-03-06 19:22;K05;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00819;2026-03-06 19:45;K05;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00820;2026-03-06 20:09;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nRF-26-0009;2026-03-06 22:01;K05;Refusjon;FB-26-00152;Fullført;Tidlig;Nett;-6;320;-1920\r\nFB-26-00821;2026-03-06 22:34;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00822;2026-03-06 23:09;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00823;2026-03-06 23:23;K05;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00824;2026-03-06 23:33;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00825;2026-03-06 23:55;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00826;2026-03-06 23:58;K05;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00827;2026-03-07 13:13;K05;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-00828;2026-03-08 09:38;K05;Ordre;;Fullført;Fribillett;Arrangør;3;0;0\r\nRF-26-0010;2026-03-08 11:21;K05;Refusjon;FB-26-00426;Fullført;Ordinær;Nett;-2;350;-700\r\nFB-26-00829;2026-03-09 09:30;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00830;2026-03-09 10:07;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00831;2026-03-09 14:36;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00832;2026-03-09 17:09;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00833;2026-03-09 19:34;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00834;2026-03-09 20:40;K05;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00835;2026-03-09 21:24;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00836;2026-03-09 21:34;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00837;2026-03-10 08:03;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00838;2026-03-10 08:51;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00839;2026-03-10 09:17;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00840;2026-03-10 09:40;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00841;2026-03-10 09:49;K05;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00842;2026-03-10 10:01;K05;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00843;2026-03-10 10:24;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00844;2026-03-10 10:45;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00845;2026-03-10 11:27;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00846;2026-03-10 11:44;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00847;2026-03-10 12:02;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00848;2026-03-10 12:26;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00849;2026-03-10 14:26;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00850;2026-03-10 14:28;K05;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00851;2026-03-10 14:37;K06;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-00852;2026-03-10 14:45;K05;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00853;2026-03-10 15:29;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00854;2026-03-10 15:35;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00855;2026-03-10 16:48;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00856;2026-03-10 17:15;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00857;2026-03-10 17:16;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00858;2026-03-10 18:03;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00859;2026-03-10 18:14;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00860;2026-03-10 18:38;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00861;2026-03-10 18:43;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00862;2026-03-10 18:57;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00863;2026-03-10 19:23;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00864;2026-03-10 19:24;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00865;2026-03-10 19:24;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00866;2026-03-10 19:42;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00867;2026-03-10 19:50;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00868;2026-03-10 20:04;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00869;2026-03-10 21:17;K05;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00870;2026-03-10 21:23;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00871;2026-03-10 21:54;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00872;2026-03-10 21:59;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00873;2026-03-10 22:43;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00874;2026-03-13 08:50;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00875;2026-03-13 08:53;K09;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00876;2026-03-13 09:19;K09;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00877;2026-03-13 11:00;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00878;2026-03-13 11:01;K05;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-00879;2026-03-13 11:06;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00880;2026-03-13 11:10;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00881;2026-03-13 11:28;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00882;2026-03-13 11:35;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00883;2026-03-13 12:21;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00884;2026-03-13 12:30;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00885;2026-03-13 12:45;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00886;2026-03-13 12:57;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00887;2026-03-13 13:13;K09;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00888;2026-03-13 13:15;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00889;2026-03-13 14:01;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00890;2026-03-13 14:20;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00891;2026-03-13 14:27;K09;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00892;2026-03-13 14:53;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00893;2026-03-13 15:13;K09;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00894;2026-03-13 15:37;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00895;2026-03-13 15:47;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00896;2026-03-13 16:11;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00897;2026-03-13 16:16;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00898;2026-03-13 16:27;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00899;2026-03-13 16:31;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00900;2026-03-13 16:38;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00901;2026-03-13 16:41;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00902;2026-03-13 16:46;K09;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-00903;2026-03-13 17:09;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00904;2026-03-13 17:09;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00905;2026-03-13 17:43;K05;Ordre;;Fullført;Ordinær;Skranke;5;350;1750\r\nFB-26-00906;2026-03-13 17:43;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00907;2026-03-13 18:07;K05;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-00908;2026-03-13 18:07;K05;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00909;2026-03-13 18:07;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00910;2026-03-13 18:24;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00911;2026-03-13 18:40;K05;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00912;2026-03-13 18:54;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00913;2026-03-13 18:58;K05;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-00914;2026-03-13 19:58;K09;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-00915;2026-03-13 20:20;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00916;2026-03-13 20:28;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00917;2026-03-13 21:09;K09;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00918;2026-03-13 21:57;K09;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-00919;2026-03-13 22:05;K09;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-00920;2026-03-13 23:06;K09;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00921;2026-03-14 09:14;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00922;2026-03-14 09:39;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00923;2026-03-14 09:48;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00924;2026-03-14 10:11;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00925;2026-03-14 10:20;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00926;2026-03-14 10:29;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00927;2026-03-14 11:11;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00928;2026-03-14 12:01;K08;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-00929;2026-03-14 13:40;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00930;2026-03-14 13:51;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00931;2026-03-14 13:52;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00932;2026-03-14 15:07;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00933;2026-03-14 15:09;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00934;2026-03-14 15:32;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00935;2026-03-14 17:21;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00936;2026-03-14 18:03;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00937;2026-03-14 18:38;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00938;2026-03-14 18:46;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00939;2026-03-14 20:17;K08;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00940;2026-03-14 20:25;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00941;2026-03-14 22:15;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00942;2026-03-14 22:22;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00943;2026-03-14 22:30;K08;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-00944;2026-03-14 23:55;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00945;2026-03-17 08:03;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00946;2026-03-17 08:59;K06;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-00947;2026-03-17 12:57;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00948;2026-03-17 13:00;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00949;2026-03-17 16:40;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00950;2026-03-17 17:19;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00951;2026-03-17 19:05;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00952;2026-03-17 19:15;K06;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-00953;2026-03-17 19:46;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00954;2026-03-17 22:23;K06;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-00955;2026-03-17 23:19;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00956;2026-03-17 23:20;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00957;2026-03-17 23:25;K06;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00958;2026-03-17 23:29;K06;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00959;2026-03-20 10:17;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00960;2026-03-20 11:09;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00961;2026-03-20 12:10;K07;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00962;2026-03-20 12:12;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00963;2026-03-20 13:32;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00964;2026-03-20 13:36;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00965;2026-03-20 13:49;K07;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00966;2026-03-20 14:38;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-00967;2026-03-20 17:18;K07;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-00968;2026-03-20 20:15;K07;Ordre;;Fullført;Student;Nett;2;300;600\r\nRF-26-0011;2026-03-21 13:11;K06;Refusjon;FB-26-00223;Fullført;Tidlig;Nett;-1;320;-320\r\nRF-26-0012;2026-03-21 19:24;K06;Refusjon;FB-26-00239;Fullført;Tidlig;Nett;-4;320;-1280\r\nFB-26-00969;2026-03-22 07:28;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00970;2026-03-22 09:19;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00971;2026-03-22 09:23;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00972;2026-03-22 10:44;K06;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00973;2026-03-22 11:13;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00974;2026-03-22 11:56;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00975;2026-03-22 13:15;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00976;2026-03-22 13:27;K06;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-00977;2026-03-22 14:32;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00978;2026-03-22 16:09;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00979;2026-03-22 16:24;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00980;2026-03-22 16:28;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00981;2026-03-22 16:45;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00982;2026-03-22 17:12;K06;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00983;2026-03-22 21:03;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00984;2026-03-22 21:17;K06;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00985;2026-03-22 23:40;K06;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nRF-26-0013;2026-03-23 21:26;K06;Refusjon;FB-26-00337;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-00986;2026-03-24 09:50;K06;Ordre;;Fullført;Fribillett;Arrangør;3;0;0\r\nRF-26-0014;2026-03-25 08:16;K06;Refusjon;FB-26-00515;Fullført;Ordinær;Nett;-1;350;-350\r\nFB-26-00987;2026-03-26 07:23;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00988;2026-03-26 07:35;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00989;2026-03-26 07:45;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00990;2026-03-26 08:14;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00991;2026-03-26 08:45;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00992;2026-03-26 09:21;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00993;2026-03-26 09:27;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00994;2026-03-26 09:29;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00995;2026-03-26 09:32;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-00996;2026-03-26 09:52;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00997;2026-03-26 10:18;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00998;2026-03-26 11:43;K09;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00999;2026-03-26 12:09;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01000;2026-03-26 12:22;K09;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01001;2026-03-26 12:25;K09;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01002;2026-03-26 12:28;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01003;2026-03-26 12:36;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01004;2026-03-26 13:04;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01005;2026-03-26 13:16;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01006;2026-03-26 13:31;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01007;2026-03-26 14:00;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01008;2026-03-26 14:23;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01009;2026-03-26 14:35;K06;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01010;2026-03-26 14:46;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01011;2026-03-26 15:16;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01012;2026-03-26 15:37;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01013;2026-03-26 15:59;K09;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01014;2026-03-26 16:25;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01015;2026-03-26 16:56;K06;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01016;2026-03-26 17:22;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01017;2026-03-26 17:24;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01018;2026-03-26 17:29;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01019;2026-03-26 18:38;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01020;2026-03-26 18:47;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01021;2026-03-26 19:12;K09;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01022;2026-03-26 20:07;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01023;2026-03-26 22:03;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01024;2026-03-26 22:08;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01025;2026-03-26 23:26;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01026;2026-03-26 23:29;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01027;2026-03-27 11:17;K06;Ordre;;Fullført;Ordinær;Skranke;5;350;1750\r\nFB-26-01028;2026-03-27 11:24;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01029;2026-03-27 11:32;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01030;2026-03-27 11:37;K06;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01031;2026-03-27 13:48;K06;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01032;2026-03-27 14:26;K06;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01033;2026-03-27 15:04;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01034;2026-03-27 15:05;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01035;2026-03-27 15:20;K06;Ordre;;Fullført;Ordinær;Skranke;6;350;2100\r\nFB-26-01036;2026-03-27 15:25;K06;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01037;2026-03-27 16:05;K06;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01038;2026-03-27 17:03;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01039;2026-03-27 17:07;K06;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01040;2026-03-27 17:38;K06;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01041;2026-03-27 17:55;K06;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01042;2026-03-27 18:08;K06;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01043;2026-03-27 18:45;K06;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01044;2026-03-29 08:00;K10;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01045;2026-03-29 09:25;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01046;2026-03-29 09:57;K10;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01047;2026-03-29 11:35;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01048;2026-03-29 12:48;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01049;2026-03-29 13:28;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01050;2026-03-29 13:49;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01051;2026-03-29 14:08;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01052;2026-03-29 15:03;K10;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01053;2026-03-29 15:13;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01054;2026-03-29 15:28;K10;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01055;2026-03-29 15:48;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01056;2026-03-29 16:19;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01057;2026-03-29 16:29;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01058;2026-03-29 16:57;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01059;2026-03-29 17:33;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01060;2026-03-29 17:45;K10;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01061;2026-03-29 18:22;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01062;2026-03-29 18:57;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01063;2026-03-29 20:00;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01064;2026-03-29 20:51;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01065;2026-03-29 21:12;K10;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01066;2026-03-29 22:32;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01067;2026-03-29 23:04;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01068;2026-03-29 23:25;K10;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01069;2026-03-30 07:22;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01070;2026-03-30 08:27;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01071;2026-03-30 08:28;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01072;2026-03-30 08:47;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01073;2026-03-30 09:34;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01074;2026-03-30 10:20;K08;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01075;2026-03-30 10:21;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01076;2026-03-30 10:30;K08;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01077;2026-03-30 11:20;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01078;2026-03-30 11:23;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01079;2026-03-30 12:10;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01080;2026-03-30 14:28;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01081;2026-03-30 15:17;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01082;2026-03-30 15:29;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01083;2026-03-30 15:36;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01084;2026-03-30 16:56;K08;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01085;2026-03-30 17:08;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01086;2026-03-30 18:12;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01087;2026-03-30 18:34;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01088;2026-03-30 18:53;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01089;2026-03-30 19:26;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01090;2026-03-30 23:29;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01091;2026-03-31 10:00;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01092;2026-03-31 12:04;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01093;2026-03-31 15:18;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01094;2026-03-31 15:39;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01095;2026-03-31 17:30;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01096;2026-03-31 17:37;K07;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01097;2026-03-31 19:39;K07;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01098;2026-03-31 20:59;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01099;2026-03-31 21:28;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01100;2026-03-31 22:01;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01101;2026-03-31 23:07;K07;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01102;2026-03-31 23:16;K07;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01103;2026-04-02 08:42;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01104;2026-04-02 09:27;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01105;2026-04-02 10:15;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01106;2026-04-02 11:16;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01107;2026-04-02 12:40;K11;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01108;2026-04-02 13:56;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01109;2026-04-02 15:36;K11;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01110;2026-04-02 15:43;K11;Ordre;;Fullført;Tidlig;Nett;5;320;1600\r\nFB-26-01111;2026-04-02 16:11;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01112;2026-04-02 16:13;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01113;2026-04-02 17:38;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01114;2026-04-02 18:04;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01115;2026-04-02 18:15;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01116;2026-04-02 18:45;K11;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01117;2026-04-02 22:10;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01118;2026-04-02 22:49;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nRF-26-0015;2026-04-03 20:05;K07;Refusjon;FB-26-00580;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-01119;2026-04-05 14:23;K07;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01120;2026-04-05 15:44;K07;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01121;2026-04-06 07:31;K07;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01122;2026-04-06 08:35;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01123;2026-04-06 08:37;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01124;2026-04-06 09:22;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01125;2026-04-06 09:27;K07;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01126;2026-04-06 10:27;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01127;2026-04-06 10:32;K07;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01128;2026-04-06 11:24;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01129;2026-04-06 12:55;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01130;2026-04-06 19:21;K07;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01131;2026-04-06 19:24;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01132;2026-04-06 20:11;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01133;2026-04-06 20:27;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01134;2026-04-06 20:37;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01135;2026-04-06 21:01;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01136;2026-04-06 21:02;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01137;2026-04-06 21:41;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01138;2026-04-07 07:34;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01139;2026-04-07 07:37;K09;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01140;2026-04-07 07:43;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01141;2026-04-07 07:59;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01142;2026-04-07 08:36;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01143;2026-04-07 09:56;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01144;2026-04-07 10:03;K09;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01145;2026-04-07 11:23;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01146;2026-04-07 11:26;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01147;2026-04-07 12:51;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01148;2026-04-07 13:14;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01149;2026-04-07 14:53;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01150;2026-04-07 15:14;K09;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01151;2026-04-07 15:51;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01152;2026-04-07 17:00;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01153;2026-04-07 17:06;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01154;2026-04-07 18:15;K09;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01155;2026-04-07 19:30;K09;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01156;2026-04-07 21:06;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01157;2026-04-09 09:13;K07;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01158;2026-04-09 11:37;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01159;2026-04-09 13:31;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01160;2026-04-09 14:09;K07;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01161;2026-04-09 14:22;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01162;2026-04-09 16:47;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01163;2026-04-09 17:08;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01164;2026-04-09 17:13;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01165;2026-04-09 17:32;K07;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01166;2026-04-09 17:47;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01167;2026-04-09 17:48;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01168;2026-04-09 18:39;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01169;2026-04-09 18:46;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01170;2026-04-09 19:02;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01171;2026-04-09 19:21;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01172;2026-04-09 19:34;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01173;2026-04-09 19:50;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01174;2026-04-09 20:31;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01175;2026-04-09 21:13;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01176;2026-04-09 21:38;K07;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01177;2026-04-09 21:53;K07;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01178;2026-04-09 22:01;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01179;2026-04-09 23:38;K07;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01180;2026-04-10 07:12;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01181;2026-04-10 07:36;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01182;2026-04-10 08:00;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01183;2026-04-10 08:10;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01184;2026-04-10 08:26;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01185;2026-04-10 08:55;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01186;2026-04-10 09:34;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01187;2026-04-10 10:02;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01188;2026-04-10 10:14;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01189;2026-04-10 11:13;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01190;2026-04-10 11:29;K07;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01191;2026-04-10 11:47;K07;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01192;2026-04-10 12:53;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01193;2026-04-10 13:02;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01194;2026-04-10 13:42;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01195;2026-04-10 13:48;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01196;2026-04-10 14:06;K07;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01197;2026-04-10 14:18;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01198;2026-04-10 14:32;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01199;2026-04-10 14:38;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01200;2026-04-10 14:43;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01201;2026-04-10 14:51;K08;Ordre;;Avbrutt;Ordinær;Nett;1;350;350\r\nFB-26-01202;2026-04-10 14:53;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01203;2026-04-10 14:57;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01204;2026-04-10 15:25;K07;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01205;2026-04-10 15:28;K07;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01206;2026-04-10 15:37;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01207;2026-04-10 16:08;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01208;2026-04-10 16:50;K07;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01209;2026-04-10 17:00;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01210;2026-04-10 17:47;K07;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01211;2026-04-10 17:59;K07;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01212;2026-04-10 18:31;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01213;2026-04-10 18:36;K07;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01214;2026-04-10 18:52;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01215;2026-04-10 19:12;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01216;2026-04-10 20:27;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01217;2026-04-10 20:46;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01218;2026-04-10 21:49;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01219;2026-04-10 22:35;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01220;2026-04-10 23:16;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01221;2026-04-10 23:39;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01222;2026-04-17 07:02;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01223;2026-04-17 08:04;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01224;2026-04-17 09:15;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01225;2026-04-17 09:19;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01226;2026-04-17 09:32;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01227;2026-04-17 09:54;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01228;2026-04-17 10:29;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01229;2026-04-17 11:05;K08;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01230;2026-04-17 12:30;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01231;2026-04-17 15:20;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01232;2026-04-17 15:21;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01233;2026-04-17 16:04;K08;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01234;2026-04-17 16:18;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01235;2026-04-17 16:30;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01236;2026-04-17 18:12;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01237;2026-04-17 20:31;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01238;2026-04-17 20:38;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01239;2026-04-17 21:03;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01240;2026-04-17 21:21;K08;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01241;2026-04-17 23:55;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01242;2026-04-18 07:56;K11;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-01243;2026-04-18 08:01;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01244;2026-04-18 08:08;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01245;2026-04-18 08:52;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01246;2026-04-18 09:05;K08;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01247;2026-04-18 09:31;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01248;2026-04-18 09:50;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01249;2026-04-18 11:19;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01250;2026-04-18 13:05;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01251;2026-04-18 13:42;K11;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-01252;2026-04-18 14:24;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01253;2026-04-18 15:11;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01254;2026-04-18 15:38;K11;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01255;2026-04-18 16:43;K11;Ordre;;Avbrutt;Tidlig;Nett;3;320;960\r\nFB-26-01256;2026-04-18 17:40;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01257;2026-04-18 18:12;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01258;2026-04-18 18:29;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01259;2026-04-18 19:51;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01260;2026-04-18 20:47;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nRF-26-0016;2026-04-18 21:05;K08;Refusjon;FB-26-00595;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-01261;2026-04-18 22:16;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01262;2026-04-18 22:43;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01263;2026-04-18 22:46;K11;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01264;2026-04-18 22:46;K11;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01265;2026-04-19 07:40;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01266;2026-04-19 07:53;K10;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01267;2026-04-19 08:15;K10;Ordre;;Avbrutt;Ordinær;Nett;2;350;700\r\nFB-26-01268;2026-04-19 08:34;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01269;2026-04-19 09:06;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01270;2026-04-19 09:24;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01271;2026-04-19 09:40;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01272;2026-04-19 10:14;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01273;2026-04-19 10:18;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01274;2026-04-19 10:26;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01275;2026-04-19 11:27;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01276;2026-04-19 11:34;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01277;2026-04-19 11:47;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01278;2026-04-19 12:41;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01279;2026-04-19 13:54;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01280;2026-04-19 14:34;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01281;2026-04-19 14:37;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01282;2026-04-19 14:47;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01283;2026-04-19 14:50;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01284;2026-04-19 15:09;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01285;2026-04-19 15:33;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01286;2026-04-19 16:00;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01287;2026-04-19 16:11;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01288;2026-04-19 16:35;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01289;2026-04-19 16:40;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01290;2026-04-19 16:57;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01291;2026-04-19 17:00;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01292;2026-04-19 17:05;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01293;2026-04-19 17:26;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01294;2026-04-19 18:34;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01295;2026-04-19 18:44;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01296;2026-04-19 20:26;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01297;2026-04-19 20:32;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01298;2026-04-19 20:55;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01299;2026-04-19 21:47;K10;Ordre;;Avbrutt;Ordinær;Nett;4;350;1400\r\nFB-26-01300;2026-04-19 22:40;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01301;2026-04-19 23:31;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01302;2026-04-19 23:37;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01303;2026-04-19 23:43;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01304;2026-04-20 07:42;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01305;2026-04-20 10:14;K08;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01306;2026-04-20 11:03;K08;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01307;2026-04-20 11:20;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nRF-26-0017;2026-04-20 14:24;K08;Refusjon;FB-26-00928;Fullført;Ordinær;Nett;-1;350;-350\r\nFB-26-01308;2026-04-20 16:46;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01309;2026-04-20 17:31;K08;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01310;2026-04-20 23:04;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01311;2026-04-21 07:08;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01312;2026-04-21 07:37;K09;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01313;2026-04-21 08:27;K09;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01314;2026-04-21 09:28;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01315;2026-04-21 10:12;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01316;2026-04-21 10:20;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01317;2026-04-21 11:01;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01318;2026-04-21 11:16;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01319;2026-04-21 11:25;K09;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01320;2026-04-21 12:44;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01321;2026-04-21 12:59;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01322;2026-04-21 16:28;K08;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01323;2026-04-21 16:59;K09;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01324;2026-04-21 18:23;K08;Ordre;;Fullført;Student;Nett;6;300;1800\r\nFB-26-01325;2026-04-21 19:14;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01326;2026-04-21 19:46;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01327;2026-04-21 22:49;K09;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-01328;2026-04-21 23:26;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01329;2026-04-21 23:32;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01330;2026-04-22 14:31;K08;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01331;2026-04-23 12:33;K08;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01332;2026-04-24 11:44;K08;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01333;2026-04-24 12:19;K08;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01334;2026-04-24 13:21;K08;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01335;2026-04-24 13:36;K08;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01336;2026-04-24 14:30;K08;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01337;2026-04-24 14:49;K08;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01338;2026-04-24 15:50;K08;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01339;2026-04-24 15:57;K08;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01340;2026-04-24 16:09;K08;Ordre;;Fullført;Ordinær;Skranke;5;350;1750\r\nFB-26-01341;2026-04-24 16:18;K08;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01342;2026-04-24 17:06;K08;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01343;2026-04-24 18:01;K08;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01344;2026-04-28 09:13;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01345;2026-04-28 09:16;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01346;2026-04-28 09:41;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01347;2026-04-28 16:29;K09;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01348;2026-04-28 16:34;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01349;2026-04-28 17:46;K09;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01350;2026-04-28 17:55;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01351;2026-04-28 20:22;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01352;2026-04-28 21:12;K09;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01353;2026-04-28 21:53;K09;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01354;2026-04-28 23:12;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01355;2026-04-28 23:28;K09;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01356;2026-05-01 07:20;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01357;2026-05-01 08:21;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01358;2026-05-01 08:50;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01359;2026-05-01 10:33;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0018;2026-05-01 10:40;K09;Refusjon;FB-26-00672;Fullført;Tidlig;Nett;-5;320;-1600\r\nFB-26-01360;2026-05-01 11:48;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01361;2026-05-01 12:15;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01362;2026-05-01 13:06;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01363;2026-05-01 13:45;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01364;2026-05-01 14:30;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01365;2026-05-01 15:15;K11;Ordre;;Avbrutt;Ordinær;Nett;3;350;1050\r\nFB-26-01366;2026-05-01 15:22;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01367;2026-05-01 15:37;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01368;2026-05-01 16:23;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01369;2026-05-01 16:42;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01370;2026-05-01 18:14;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01371;2026-05-01 18:21;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01372;2026-05-01 18:34;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01373;2026-05-01 19:30;K11;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01374;2026-05-01 19:38;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01375;2026-05-01 19:59;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01376;2026-05-01 21:32;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01377;2026-05-01 21:35;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01378;2026-05-01 21:57;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01379;2026-05-01 22:09;K11;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01380;2026-05-01 23:43;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01381;2026-05-02 11:36;K09;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01382;2026-05-03 07:36;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01383;2026-05-03 08:04;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01384;2026-05-03 08:19;K12;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01385;2026-05-03 08:20;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01386;2026-05-03 08:38;K12;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01387;2026-05-03 08:45;K12;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01388;2026-05-03 11:37;K12;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01389;2026-05-03 12:00;K09;Ordre;;Fullført;Fribillett;Arrangør;4;0;0\r\nFB-26-01390;2026-05-03 14:06;K12;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01391;2026-05-03 14:49;K09;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-01392;2026-05-03 15:21;K12;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01393;2026-05-03 15:34;K09;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01394;2026-05-03 15:38;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01395;2026-05-03 15:40;K12;Ordre;;Fullført;Tidlig;Nett;1;320;320\r\nFB-26-01396;2026-05-03 15:42;K12;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-01397;2026-05-03 16:26;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01398;2026-05-03 16:44;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01399;2026-05-03 17:09;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01400;2026-05-03 17:31;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01401;2026-05-03 17:32;K09;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01402;2026-05-03 18:03;K12;Ordre;;Fullført;Tidlig;Nett;4;320;1280\r\nFB-26-01403;2026-05-03 21:05;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01404;2026-05-03 21:20;K12;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01405;2026-05-03 21:42;K12;Ordre;;Fullført;Tidlig;Nett;3;320;960\r\nFB-26-01406;2026-05-03 22:17;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01407;2026-05-03 23:02;K12;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-01408;2026-05-03 23:43;K09;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01409;2026-05-05 07:00;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01410;2026-05-05 07:17;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01411;2026-05-05 08:02;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01412;2026-05-05 08:19;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01413;2026-05-05 08:53;K10;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01414;2026-05-05 09:23;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01415;2026-05-05 09:34;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01416;2026-05-05 09:42;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01417;2026-05-05 09:54;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01418;2026-05-05 10:08;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01419;2026-05-05 11:47;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01420;2026-05-05 12:02;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01421;2026-05-05 12:07;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01422;2026-05-05 13:10;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01423;2026-05-05 13:46;K09;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01424;2026-05-05 15:23;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01425;2026-05-05 15:25;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01426;2026-05-05 15:33;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01427;2026-05-05 15:48;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01428;2026-05-05 16:22;K10;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-01429;2026-05-05 17:00;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01430;2026-05-05 18:55;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01431;2026-05-05 19:00;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01432;2026-05-05 19:08;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01433;2026-05-05 19:09;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01434;2026-05-05 19:20;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01435;2026-05-05 19:21;K10;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01436;2026-05-05 20:48;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01437;2026-05-05 22:14;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01438;2026-05-05 23:02;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01439;2026-05-05 23:07;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01440;2026-05-06 00:57;K10;Ordre;;Avbrutt;Student;Nett;3;300;900\r\nFB-26-01441;2026-05-08 11:25;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01442;2026-05-08 11:41;K09;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01443;2026-05-08 12:36;K09;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01444;2026-05-08 12:51;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01445;2026-05-08 12:59;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01446;2026-05-08 13:10;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01447;2026-05-08 13:56;K09;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01448;2026-05-08 15:29;K09;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01449;2026-05-08 15:35;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01450;2026-05-08 17:22;K09;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01451;2026-05-08 18:07;K09;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01452;2026-05-13 10:57;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01453;2026-05-13 11:43;K11;Ordre;;Fullført;Student;Nett;5;300;1500\r\nFB-26-01454;2026-05-13 14:16;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01455;2026-05-13 14:54;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01456;2026-05-13 16:02;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01457;2026-05-13 16:24;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01458;2026-05-13 16:48;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01459;2026-05-13 18:04;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01460;2026-05-13 19:24;K11;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01461;2026-05-13 20:49;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01462;2026-05-13 21:22;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01463;2026-05-13 23:17;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01464;2026-05-13 23:48;K11;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01465;2026-05-16 07:49;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01466;2026-05-16 08:09;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01467;2026-05-16 08:14;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01468;2026-05-16 08:49;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01469;2026-05-16 08:51;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01470;2026-05-16 09:00;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01471;2026-05-16 09:00;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01472;2026-05-16 09:06;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01473;2026-05-16 09:30;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01474;2026-05-16 09:41;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01475;2026-05-16 10:46;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01476;2026-05-16 11:14;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01477;2026-05-16 11:51;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01478;2026-05-16 12:00;K10;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-01479;2026-05-16 12:01;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01480;2026-05-16 12:06;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01481;2026-05-16 12:49;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01482;2026-05-16 13:59;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01483;2026-05-16 14:24;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01484;2026-05-16 14:34;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01485;2026-05-16 15:16;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01486;2026-05-16 16:07;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01487;2026-05-16 16:15;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01488;2026-05-16 19:06;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01489;2026-05-16 19:18;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01490;2026-05-16 19:27;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01491;2026-05-16 19:40;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01492;2026-05-16 19:48;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01493;2026-05-16 19:58;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01494;2026-05-16 21:35;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01495;2026-05-16 21:54;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01496;2026-05-16 22:03;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01497;2026-05-16 22:05;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01498;2026-05-16 22:06;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01499;2026-05-16 22:08;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01500;2026-05-16 22:25;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01501;2026-05-16 23:24;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01502;2026-05-16 23:25;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01503;2026-05-16 23:26;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01504;2026-05-16 23:40;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01505;2026-05-23 07:04;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01506;2026-05-23 07:11;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01507;2026-05-23 08:02;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01508;2026-05-23 09:12;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01509;2026-05-23 09:22;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01510;2026-05-23 09:23;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01511;2026-05-23 09:53;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01512;2026-05-23 10:13;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01513;2026-05-23 11:11;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01514;2026-05-23 11:14;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01515;2026-05-23 12:57;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01516;2026-05-23 13:17;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01517;2026-05-23 13:27;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01518;2026-05-23 13:38;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01519;2026-05-23 13:57;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01520;2026-05-23 14:12;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01521;2026-05-23 14:51;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01522;2026-05-23 15:04;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01523;2026-05-23 15:06;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01524;2026-05-23 15:51;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01525;2026-05-23 16:13;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01526;2026-05-23 16:39;K10;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01527;2026-05-23 16:40;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01528;2026-05-23 16:46;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01529;2026-05-23 17:16;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01530;2026-05-23 17:16;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01531;2026-05-23 17:28;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01532;2026-05-23 19:17;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01533;2026-05-23 19:25;K10;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01534;2026-05-23 19:30;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0019;2026-05-23 19:32;K10;Refusjon;FB-26-01052;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-01535;2026-05-23 19:54;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01536;2026-05-23 20:27;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01537;2026-05-23 21:17;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01538;2026-05-23 22:07;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01539;2026-05-23 22:21;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01540;2026-05-23 22:33;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01541;2026-05-23 22:37;K10;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01542;2026-05-23 23:56;K10;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01543;2026-05-24 09:26;K10;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01544;2026-05-26 09:50;K10;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01545;2026-05-26 10:11;K10;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01546;2026-05-27 07:35;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01547;2026-05-27 07:51;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01548;2026-05-27 08:01;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nRF-26-0020;2026-05-27 08:30;K10;Refusjon;FB-26-01428;Fullført;Student;Nett;-1;300;-300\r\nFB-26-01549;2026-05-27 08:53;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01550;2026-05-27 08:59;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01551;2026-05-27 09:01;K10;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01552;2026-05-27 09:29;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01553;2026-05-27 09:53;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01554;2026-05-27 10:13;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01555;2026-05-27 12:14;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01556;2026-05-27 12:53;K10;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01557;2026-05-27 14:39;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01558;2026-05-27 15:28;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01559;2026-05-27 16:43;K11;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01560;2026-05-27 17:00;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01561;2026-05-27 17:17;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01562;2026-05-27 17:56;K11;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01563;2026-05-27 18:06;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01564;2026-05-27 18:23;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01565;2026-05-27 19:05;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01566;2026-05-27 19:40;K10;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01567;2026-05-27 20:42;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01568;2026-05-27 21:58;K10;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01569;2026-05-27 22:15;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01570;2026-05-27 22:23;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01571;2026-05-27 22:28;K10;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01572;2026-05-27 23:26;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01573;2026-05-27 23:51;K10;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01574;2026-05-29 11:18;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01575;2026-05-29 11:39;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01576;2026-05-29 11:50;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01577;2026-05-29 12:04;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01578;2026-05-29 12:26;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01579;2026-05-29 12:27;K10;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01580;2026-05-29 12:50;K10;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01581;2026-05-29 12:51;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01582;2026-05-29 13:16;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01583;2026-05-29 13:18;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01584;2026-05-29 13:26;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01585;2026-05-29 13:31;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01586;2026-05-29 13:50;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01587;2026-05-29 13:59;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01588;2026-05-29 15:29;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01589;2026-05-29 16:09;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01590;2026-05-29 16:23;K10;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01591;2026-05-29 16:31;K10;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01592;2026-05-29 16:36;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01593;2026-05-29 17:01;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01594;2026-05-29 17:11;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01595;2026-05-29 17:13;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01596;2026-05-29 17:25;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01597;2026-05-29 17:38;K10;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01598;2026-05-29 18:15;K10;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01599;2026-05-29 18:15;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01600;2026-05-29 18:37;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01601;2026-05-29 18:55;K10;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01602;2026-06-03 08:58;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01603;2026-06-03 09:46;K12;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01604;2026-06-03 10:34;K11;Ordre;;Fullført;Student;Nett;3;300;900\r\nFB-26-01605;2026-06-03 10:47;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01606;2026-06-03 11:50;K12;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01607;2026-06-03 13:03;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01608;2026-06-03 13:10;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01609;2026-06-03 13:25;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01610;2026-06-03 13:47;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01611;2026-06-03 13:52;K12;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01612;2026-06-03 13:55;K11;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01613;2026-06-03 14:58;K11;Ordre;;Fullført;Student;Nett;1;300;300\r\nFB-26-01614;2026-06-03 15:46;K12;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01615;2026-06-03 16:59;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01616;2026-06-03 19:24;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01617;2026-06-03 19:39;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01618;2026-06-03 20:46;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nFB-26-01619;2026-06-03 21:05;K12;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01620;2026-06-03 22:54;K11;Ordre;;Fullført;Student;Nett;4;300;1200\r\nFB-26-01621;2026-06-03 23:47;K12;Ordre;;Fullført;Student;Nett;2;300;600\r\nRF-26-0021;2026-06-05 17:08;K11;Refusjon;FB-26-01110;Fullført;Tidlig;Nett;-5;320;-1600\r\nFB-26-01622;2026-06-07 10:16;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0022;2026-06-07 16:29;K11;Refusjon;FB-26-01254;Fullført;Tidlig;Nett;-2;320;-640\r\nFB-26-01623;2026-06-07 17:23;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01624;2026-06-07 19:17;K11;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01625;2026-06-07 19:37;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01626;2026-06-08 07:55;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01627;2026-06-08 08:56;K11;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01628;2026-06-08 13:17;K11;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01629;2026-06-08 21:39;K11;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01630;2026-06-10 13:13;K11;Ordre;;Fullført;Fribillett;Arrangør;3;0;0\r\nFB-26-01631;2026-06-10 13:48;K11;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nRF-26-0023;2026-06-12 10:47;K10;Refusjon;FB-26-01266;Fullført;Ordinær;Nett;-2;350;-700\r\nFB-26-01632;2026-06-12 11:41;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01633;2026-06-12 12:04;K11;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01634;2026-06-12 12:21;K11;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01635;2026-06-12 12:35;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01636;2026-06-12 12:47;K11;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01637;2026-06-12 14:17;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01638;2026-06-12 14:40;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01639;2026-06-12 15:09;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01640;2026-06-12 15:14;K11;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01641;2026-06-12 15:47;K11;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01642;2026-06-12 17:46;K11;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01643;2026-06-14 07:06;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01644;2026-06-14 07:25;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01645;2026-06-14 08:04;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01646;2026-06-14 10:22;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01647;2026-06-14 10:52;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01648;2026-06-14 11:03;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01649;2026-06-14 11:12;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01650;2026-06-14 11:18;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01651;2026-06-14 11:39;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01652;2026-06-14 12:02;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01653;2026-06-14 13:10;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01654;2026-06-14 14:58;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01655;2026-06-14 15:17;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01656;2026-06-14 16:40;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01657;2026-06-14 17:50;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01658;2026-06-14 17:58;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01659;2026-06-14 18:19;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01660;2026-06-14 19:47;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01661;2026-06-14 20:49;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01662;2026-06-14 20:54;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01663;2026-06-14 22:41;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01664;2026-06-14 23:24;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01665;2026-06-14 23:51;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01666;2026-06-14 23:54;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01667;2026-06-20 07:25;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01668;2026-06-20 07:29;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01669;2026-06-20 07:41;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01670;2026-06-20 08:00;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01671;2026-06-20 08:04;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01672;2026-06-20 08:47;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01673;2026-06-20 09:11;K12;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-01674;2026-06-20 09:47;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01675;2026-06-20 10:46;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01676;2026-06-20 11:29;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01677;2026-06-20 12:08;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01678;2026-06-20 12:20;K12;Ordre;;Fullført;Ordinær;Nett;6;350;2100\r\nFB-26-01679;2026-06-20 12:27;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01680;2026-06-20 13:27;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01681;2026-06-20 13:31;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01682;2026-06-20 16:38;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01683;2026-06-20 16:44;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nRF-26-0024;2026-06-20 18:26;K12;Refusjon;FB-26-01396;Fullført;Tidlig;Nett;-3;320;-960\r\nFB-26-01684;2026-06-20 19:18;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01685;2026-06-20 21:17;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01686;2026-06-20 21:27;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01687;2026-06-20 21:40;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nRF-26-0025;2026-06-20 21:48;K12;Refusjon;FB-26-01405;Fullført;Tidlig;Nett;-1;320;-320\r\nFB-26-01688;2026-06-20 22:19;K12;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01689;2026-06-20 22:22;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01690;2026-06-20 22:40;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01691;2026-06-20 22:48;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01692;2026-06-20 23:22;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01693;2026-06-20 23:26;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01694;2026-06-20 23:29;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01695;2026-06-20 23:34;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01696;2026-06-20 23:38;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nRF-26-0026;2026-06-20 23:47;K12;Refusjon;FB-26-01402;Fullført;Tidlig;Nett;-4;320;-1280\r\nFB-26-01697;2026-06-23 07:30;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01698;2026-06-23 07:59;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01699;2026-06-23 09:08;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01700;2026-06-23 09:42;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01701;2026-06-23 10:09;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01702;2026-06-23 10:36;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01703;2026-06-23 11:34;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01704;2026-06-23 11:37;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01705;2026-06-23 11:42;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01706;2026-06-23 11:46;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01707;2026-06-23 12:38;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01708;2026-06-23 12:44;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01709;2026-06-23 13:21;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01710;2026-06-23 13:58;K12;Ordre;;Fullført;Fribillett;Arrangør;2;0;0\r\nFB-26-01711;2026-06-23 14:14;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01712;2026-06-23 14:33;K12;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01713;2026-06-23 15:19;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01714;2026-06-23 15:55;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01715;2026-06-23 16:31;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01716;2026-06-23 16:39;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01717;2026-06-23 16:45;K12;Ordre;;Fullført;Ordinær;Nett;5;350;1750\r\nFB-26-01718;2026-06-23 17:02;K12;Ordre;;Fullført;Ordinær;Nett;4;350;1400\r\nFB-26-01719;2026-06-23 17:03;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01720;2026-06-23 17:21;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01721;2026-06-23 18:14;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01722;2026-06-23 19:37;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01723;2026-06-23 20:25;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01724;2026-06-23 20:28;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01725;2026-06-23 20:46;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01726;2026-06-23 21:24;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01727;2026-06-23 21:28;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01728;2026-06-23 21:34;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01729;2026-06-23 22:06;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01730;2026-06-23 22:13;K12;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\nFB-26-01731;2026-06-23 22:15;K12;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-01732;2026-06-23 23:56;K12;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-01733;2026-06-24 11:49;K12;Ordre;;Fullført;Fribillett;Arrangør;3;0;0\r\nFB-26-01734;2026-06-24 13:31;K12;Ordre;;Fullført;Fribillett;Arrangør;1;0;0\r\nFB-26-01735;2026-06-26 11:11;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01736;2026-06-26 11:17;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01737;2026-06-26 11:34;K12;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01738;2026-06-26 12:01;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01739;2026-06-26 12:30;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01740;2026-06-26 12:59;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01741;2026-06-26 13:05;K12;Ordre;;Fullført;Ordinær;Skranke;4;350;1400\r\nFB-26-01742;2026-06-26 13:16;K12;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01743;2026-06-26 14:13;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01744;2026-06-26 14:28;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01745;2026-06-26 14:31;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01746;2026-06-26 14:59;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01747;2026-06-26 15:22;K12;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01748;2026-06-26 15:28;K12;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01749;2026-06-26 15:36;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01750;2026-06-26 15:40;K12;Ordre;;Fullført;Ordinær;Skranke;6;350;2100\r\nFB-26-01751;2026-06-26 15:59;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01752;2026-06-26 16:13;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01753;2026-06-26 16:24;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01754;2026-06-26 16:27;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01755;2026-06-26 17:11;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01756;2026-06-26 17:33;K12;Ordre;;Fullført;Ordinær;Skranke;3;350;1050\r\nFB-26-01757;2026-06-26 17:48;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01758;2026-06-26 17:59;K12;Ordre;;Fullført;Ordinær;Skranke;2;350;700\r\nFB-26-01759;2026-06-26 18:49;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-01760;2026-06-26 18:53;K12;Ordre;;Fullført;Ordinær;Skranke;1;350;350\r\nFB-26-00594;2026-02-21 21:39;K08;Ordre;;Fullført;Tidlig;Nett;2;320;640\r\nFB-26-00595;2026-02-21 22:21;K08;Ordre;;Fullført;Tidlig;Nett;6;320;1920\r\nFB-26-00921;2026-03-14 09:14;K08;Ordre;;Fullført;Ordinær;Nett;2;350;700\r\nFB-26-00922;2026-03-14 09:39;K08;Ordre;;Fullført;Ordinær;Nett;3;350;1050\r\nFB-26-00923;2026-03-14 09:48;K08;Ordre;;Fullført;Ordinær;Nett;1;350;350\r\n";
const OPPGJOR_2026_CSV = "﻿Arrangement;Konsertdato;Konsertmåned;Betalt dato;Lokale i 2026;Lokalenavn;Total publikumskapasitet;Fribilletter;Registrert oppmøte;Gebyr (kr);Utbetalt (kr)\r\nK01;2026-01-16;1;2026-02-05;H01;Verkstedet;320;5;138;1400;45530\r\nK02;2026-01-30;1;2026-02-09;H01;Verkstedet;320;6;177;1900;63290\r\nK03;2026-02-13;2;2026-03-14;H01;Verkstedet;320;7;229;2300;73780\r\nK04;2026-02-27;2;2026-03-17;H02;Maskinhallen;550;8;293;3100;103230\r\nK05;2026-03-13;3;2026-04-05;H02;Maskinhallen;550;4;363;3700;120300\r\nK06;2026-03-27;3;2026-04-09;H02;Maskinhallen;550;5;462;4800;153950\r\nK07;2026-04-10;4;2026-05-14;H01;Verkstedet;320;6;162;1600;53220\r\nK08;2026-04-24;4;2026-05-17;H01;Verkstedet;320;7;241;2500;81210\r\nK09;2026-05-08;5;2026-06-05;H02;Maskinhallen;550;8;326;3300;105870\r\nK10;2026-05-29;5;2026-06-09;H02;Maskinhallen;550;4;393;4220;137160\r\nK11;2026-06-12;6;2026-07-14;H01;Verkstedet;320;5;209;2100;67350\r\nK12;2026-06-26;6;2026-07-17;H02;Maskinhallen;550;6;278;2900;96620\r\n";


// ---- src/data.js ----
// Rådata: lesing og rensing av Flytbilletts ordreeksport, og avstemming mot oppgjøret. Ingen DOM.
// Reglene er de samme som Power Query-spørringen Ordrer_renset og arket Avstemming i arbeidsboka (forstaelse.md kap. 3):
//   1. Avbrutte ordrer (Status «Avbrutt») tas bort. De ble aldri betalt.
//   2. Duplikater tas bort: samme transaksjon to ganger med helt like felt. Samme transaksjon med ulikt innhold
//      beholdes, men gir en advarsel (da er det ikke sikkert at det er en kopi).
//   3. Refusjoner står med negativt antall og trekkes fra salget for konserten.
//   4. Fribilletter (Billettype «Fribillett») gir plass, men ikke inntekt, og telles ikke som betalte.
//   Betalte billetter per konsert = summen av Antall for rensede rader som ikke er fribilletter.

const ORDRE_KOLONNER = ["Transaksjon", "Konsertkode", "Type", "Status", "Billettype", "Antall", "Beløp (kr)"];

/** Bytes fra en opplastet fil til tekst. UTF-8 først, Windows-1252 hvis UTF-8 gir ugyldige tegn (Excel på Windows). */
function dekodCsv(bytes) {
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  if (!utf8.includes("�")) return utf8;
  try { return new TextDecoder("windows-1252").decode(bytes); } catch { return utf8; }
}

/**
 * CSV-tekst til { kolonner, rader }. Skilletegn ; eller , (det som står i overskriften). Tåler BOM, \r\n,
 * felt i anførselstegn (også med skilletegn og linjeskift inni) og tomme rader som Excel lager (;;;;;).
 */
function lesCsv(tekst) {
  const s = String(tekst ?? "").replace(/^\uFEFF/, "");
  const forste = s.split(/\r?\n/, 1)[0] ?? "";
  const skille = forste.split(";").length >= forste.split(",").length ? ";" : ",";
  const poster = [];   // [{ linje, felt }]
  let felt = [], cur = "", q = false, linje = 1, start = 1;
  const slutt = () => { felt.push(cur.trim()); if (felt.some(f => f !== "")) poster.push({ linje: start, felt }); felt = []; cur = ""; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else { if (c === "\n") linje++; cur += c; }
    } else if (c === '"' && cur.trim() === "") { q = true; cur = ""; }   // bare først i feltet: 12" stå er tekst
    else if (c === skille) { felt.push(cur.trim()); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      slutt(); linje++; start = linje;
    } else cur += c;
  }
  if (cur !== "" || felt.length) slutt();
  if (!poster.length) return { kolonner: [], rader: [] };
  if (q) poster.aapent = poster[poster.length - 1].linje;   // anførselstegn som aldri ble lukket
  const kolonner = poster[0].felt;
  const rader = poster.slice(1).map(p => ({ linje: p.linje, felt: Object.fromEntries(kolonner.map((k, j) => [k, p.felt[j] ?? ""])) }));
  return { kolonner, rader, ...(poster.aapent ? { aapentFelt: poster.aapent } : {}) };
}

/** Tall fra en celle: «1 234», «1234,50» og «1.234,50» (norsk Excel) og «1234.50». Tomt eller ugyldig gir null. */
function tallFra(v) {
  let s = String(v ?? "").replace(/[\s\u00A0\u202F]/g, "");
  if (s === "") return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
/** «K01» → 1. Koblingen mellom ordrene og programmet. */
function kodeTilNr(kode) { const m = String(kode ?? "").match(/(\d+)/); return m ? Number(m[1]) : null; }

/**
 * Leser og renser en ordrefil. Returnerer { feil } hvis fila ikke er en ordreeksport.
 * Ellers: rader (med slag: ordre, refusjon, fri, avbrutt, duplikat), trinnene i rensingen, summer per konsert og advarsler.
 */
function rensOrdrer(tekst) {
  if (!String(tekst ?? "").replace(/^\uFEFF/, "").trim()) return { feil: "Fila er tom." };
  const { kolonner, rader, aapentFelt } = lesCsv(tekst);
  const mangler = ORDRE_KOLONNER.filter(k => !kolonner.includes(k));
  if (mangler.length) {
    const oppgjor = kolonner.includes("Arrangement") && kolonner.includes("Utbetalt (kr)");
    return { feil: oppgjor
      ? "Dette ser ut som oppgjørsfila. Last opp ordreeksporten (en rad per ordre og refusjon)."
      : `Fila mangler ${mangler.length === 1 ? "kolonnen" : "kolonnene"} ${mangler.map(k => `«${k}»`).join(", ")}. Den må ha samme kolonner som ordreeksporten fra Flytbillett.` };
  }
  if (!rader.length) return { feil: "Fila har ingen rader under overskriften." };
  const advarsler = aapentFelt ? [`Linje ${aapentFelt}: et anførselstegn lukkes aldri, så resten av fila ble lest som ett felt. Sjekk fila.`] : [];
  let positiveRefusjoner = 0;
  const sett = new Map();
  const ut = rader.map(r => {
    const f = r.felt;
    let antall = tallFra(f["Antall"]), belop = tallFra(f["Beløp (kr)"]);
    if (antall === null) advarsler.push(`Linje ${r.linje}: antallet «${f["Antall"]}» er ikke et tall og telles som 0.`);
    else if (!Number.isInteger(antall)) advarsler.push(`Linje ${r.linje}: antallet ${f["Antall"]} er ikke et helt tall.`);
    if (belop === null) advarsler.push(`Linje ${r.linje}: beløpet «${f["Beløp (kr)"]}» er ikke et tall og telles som 0.`);
    if (!f["Konsertkode"] || kodeTilNr(f["Konsertkode"]) === null) advarsler.push(`Linje ${r.linje}: konsertkoden «${f["Konsertkode"]}» har ikke noe nummer og kan ikke kobles til programmet.`);
    const refusjon = /^refusjon/i.test(f["Type"]);
    // Refusjoner trekkes fra. Noen eksporter skriver dem med positivt antall: de regnes som negative
    if (refusjon && ((antall ?? 0) > 0 || (belop ?? 0) > 0)) { positiveRefusjoner++; antall = -Math.abs(antall ?? 0); belop = -Math.abs(belop ?? 0); }
    const rad = { linje: r.linje, transaksjon: f["Transaksjon"], tidspunkt: f["Tidspunkt"] ?? "", konsert: f["Konsertkode"], type: f["Type"],
                  status: f["Status"], billettype: f["Billettype"], kanal: f["Kanal"] ?? "", gjelder: f["Gjelder ordre"] ?? "",
                  antall: antall ?? 0, belop: belop ?? 0 };
    const fri = /^fribillett/i.test(rad.billettype);
    if (/^avbrutt/i.test(rad.status)) rad.slag = "avbrutt";
    else {
      const noekkel = JSON.stringify(f);
      const tidligere = sett.get(rad.transaksjon);
      if (tidligere === noekkel) rad.slag = "duplikat";
      else {
        if (tidligere !== undefined) advarsler.push(`Transaksjon ${rad.transaksjon} står flere ganger med ulikt innhold. Begge er tatt med.`);
        else sett.set(rad.transaksjon, noekkel);
        rad.slag = fri ? "fri" : refusjon ? "refusjon" : "ordre";
      }
    }
    rad.refusjon = refusjon; rad.fri = fri;
    return rad;
  });
  if (positiveRefusjoner) advarsler.unshift(`${positiveRefusjoner} ${positiveRefusjoner === 1 ? "refusjon står" : "refusjoner står"} med positivt antall eller beløp. De er regnet som negative, altså trukket fra.`);
  const sum = (liste, felt = "antall") => liste.reduce((t, r) => t + r[felt], 0);
  const renset = ut.filter(r => r.slag !== "avbrutt" && r.slag !== "duplikat");
  const avbrutte = ut.filter(r => r.slag === "avbrutt"), duplikater = ut.filter(r => r.slag === "duplikat");
  const betaltRader = renset.filter(r => !r.fri);
  const trinn = {
    rader: ut.length, ordrerader: ut.filter(r => !r.refusjon).length, refusjonsrader: ut.filter(r => r.refusjon).length,
    billetterIOrdrene: sum(ut.filter(r => !r.refusjon)),
    // Billettveien: billetter i ordrene − avbrutte − duplikater − refusjoner − fribilletter = betalte. Avbrutte og dupliserte
    // refusjoner er aldri trukket fra, så bare ordrene telles når de tas bort (radene telles likevel)
    avbrutte: avbrutte.length, avbrutteBilletter: sum(avbrutte.filter(r => !r.refusjon)),
    duplikater: duplikater.length, duplikatBilletter: sum(duplikater.filter(r => !r.refusjon)),
    renset: renset.length,
    refusjoner: renset.filter(r => r.refusjon).length, refusjonBilletter: -sum(renset.filter(r => r.refusjon)) || 0,
    friRader: renset.filter(r => r.fri).length, friBilletter: sum(renset.filter(r => r.fri)),
    betalte: sum(betaltRader), belop: sum(betaltRader, "belop"),
  };
  const perKonsert = {};
  for (const r of renset) {
    const p = (perKonsert[r.konsert] ??= { konsert: r.konsert, nr: kodeTilNr(r.konsert), betalte: 0, belop: 0, fri: 0, refusjoner: 0, rader: 0 });
    p.rader++;
    if (r.fri) p.fri += r.antall; else { p.betalte += r.antall; p.belop += r.belop; }
    if (r.refusjon) p.refusjoner -= r.antall;
  }
  return { rader: ut, trinn, perKonsert, advarsler };
}

/**
 * Avstemming mot oppgjørsfila (arket Avstemming): betalte billetter i oppgjøret = gebyr / gebyr per billett,
 * billettbeløpet = utbetalt + gebyr. Konsertene kobles på nummeret (K1 og K01 er samme konsert).
 * Gir mening når ordrene og oppgjøret gjelder de samme konsertene.
 */
function avstemOppgjor(perKonsert, oppgjorTekst, gebyrPerBillett) {
  const { rader } = lesCsv(oppgjorTekst);
  const perNr = perKonsertNr({ perKonsert });
  const ut = {};
  for (const { felt: f } of rader) {
    const kode = f["Arrangement"], nr = kodeTilNr(kode);
    const gebyr = tallFra(f["Gebyr (kr)"]) ?? 0, utbetalt = tallFra(f["Utbetalt (kr)"]) ?? 0, fri = tallFra(f["Fribilletter"]) ?? 0;
    const o = perNr.get(nr) ?? { betalte: 0, belop: 0, fri: 0 };
    const betalte = gebyrPerBillett ? gebyr / gebyrPerBillett : null;
    ut[kode] = { nr, betalte, belop: utbetalt + gebyr, fri,
                 avvikBilletter: o.betalte - betalte, avvikBelop: o.belop - (utbetalt + gebyr), avvikFri: o.fri - fri,
                 stemmer: Math.abs(o.betalte - betalte) < 1e-6 && Math.abs(o.belop - (utbetalt + gebyr)) < 0.5 && Math.abs(o.fri - fri) < 1e-6 };
  }
  return ut;
}

/** Summene per konsert slått opp på konsertnummeret (K01, K1 og k01 er alle konsert 1). Koblingen mot programmet. */
function perKonsertNr(res) {
  const m = new Map();
  for (const p of Object.values(res.perKonsert)) {
    if (p.nr == null) continue;
    const f = m.get(p.nr);
    m.set(p.nr, f ? { ...f, betalte: f.betalte + p.betalte, belop: f.belop + p.belop, fri: f.fri + p.fri } : p);
  }
  return m;
}

const OPPGJOR_KOLONNER = ["Arrangement", "Fribilletter", "Gebyr (kr)", "Utbetalt (kr)"];

/**
 * Oppgjørsfila som rader, med de to tallene avstemmingen bruker: billetter = gebyr / gebyr per billett,
 * billettbeløp = utbetalt + gebyr. Returnerer { feil } hvis fila ikke er et oppgjør.
 */
function lesOppgjor(tekst, gebyrPerBillett) {
  if (!String(tekst ?? "").replace(/^\uFEFF/, "").trim()) return { feil: "Fila er tom." };
  const { kolonner, rader } = lesCsv(tekst);
  const mangler = OPPGJOR_KOLONNER.filter(k => !kolonner.includes(k));
  if (mangler.length) {
    return { feil: kolonner.includes("Transaksjon") && kolonner.includes("Konsertkode")
      ? "Dette ser ut som ordrefila. Last opp oppgjøret (én rad per konsert, med gebyr og utbetalt)."
      : `Fila mangler ${mangler.length === 1 ? "kolonnen" : "kolonnene"} ${mangler.map(k => `«${k}»`).join(", ")}. Den må ha samme kolonner som oppgjøret fra Flytbillett.` };
  }
  if (!rader.length) return { feil: "Fila har ingen rader under overskriften." };
  return { kolonner, rader: rader.map(({ linje, felt }) => {
    const gebyr = tallFra(felt["Gebyr (kr)"]) ?? 0, utbetalt = tallFra(felt["Utbetalt (kr)"]) ?? 0;
    return { linje, felt, konsert: felt["Arrangement"], nr: kodeTilNr(felt["Arrangement"]), billetter: gebyrPerBillett ? gebyr / gebyrPerBillett : null, belop: utbetalt + gebyr };
  }) };
}

/** Kjente avvik i 2026-dataene, forklart i forstaelse.md kap. 3. Vises bare for den innebygde fila. */
const FORKLARTE_AVVIK = {
  K10: "Refusjon etter utbetalingen: RF-26-0023 (2 billetter, 12.06) kom etter at oppgjøret var betalt 09.06. Ordrene er riktige.",
};


// ---- src/lagring.js ----
// Lagring: localStorage automatisk, og JSON-fil med «Lagre sesong» og «Åpne sesong».
const NOKKEL = "konsertplan.sesong.v1";

function lesLokalt() {
  try {
    const t = localStorage.getItem(NOKKEL);
    return t ? JSON.parse(t) : null;
  } catch { return null; }
}

function lagreLokalt(data) {
  try { localStorage.setItem(NOKKEL, JSON.stringify(data)); } catch { /* privat vindu eller fullt lager */ }
}

function slettLokalt() {
  try { localStorage.removeItem(NOKKEL); } catch { /* ingenting å gjøre */ }
}

function lastNedFil(data, filnavn) {
  const blob = new Blob([JSON.stringify({ format: "konsertplan", versjon: 1, lagret: new Date().toISOString(), ...data }, null, 1)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filnavn;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function lesFil(fil) {
  return new Promise((ok, feil) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const d = JSON.parse(r.result);
        if (!d.sesong || !Array.isArray(d.saler) || !Array.isArray(d.program)) throw new Error("Fila mangler sesong, saler eller program.");
        ok({ sesong: d.sesong, saler: d.saler, program: d.program });
      } catch (e) { feil(e); }
    };
    r.onerror = () => feil(new Error("Kunne ikke lese fila."));
    r.readAsText(fil);
  });
}


// ---- src/figurer.js ----
// SVG-figurer tegnet for hånd, samme teknikk som presentasjonen i sceneskift-kart.
const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, tekst) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (tekst !== undefined) e.textContent = tekst;
  return e;
}

const tallF = v => Math.round(v).toLocaleString("nb-NO");
const pent = (v, steg) => Math.ceil(v / steg) * steg;

function stegFor(spenn) {
  const kandidater = [10000, 20000, 25000, 50000, 100000, 200000, 250000, 500000];
  return kandidater.find(s => spenn / s <= 7) ?? 1000000;
}

/**
 * Tall ved hover (eller trykk) på en figur: en loddrett strek og en boks med verdiene for kolonnen.
 * kolonner = [{ x, venstre, hoyre, tittel, rader: [{ navn, farge, verdi }] }] i figurens koordinater.
 */
function hoverLag(svg, P, W, kolonner) {
  const lag = svgEl("g", { class: "hover-lag" });
  const strek = svgEl("line", { class: "hover-strek", y1: P.y1, y2: P.y2, x1: 0, x2: 0 });
  const boks = svgEl("g", { class: "hover-boks" });
  lag.append(strek, boks);
  lag.style.display = "none";
  const vis = k => {
    strek.setAttribute("x1", k.x); strek.setAttribute("x2", k.x);
    boks.replaceChildren();
    const linjeH = 22, bredde = 230, hoyde = 34 + k.rader.length * linjeH;
    const bx = k.x + 14 + bredde > W - 4 ? k.x - 14 - bredde : k.x + 14;
    boks.append(svgEl("rect", { x: bx, y: P.y1, width: bredde, height: hoyde, rx: 8, class: "hover-bakgrunn" }),
      svgEl("text", { x: bx + 12, y: P.y1 + 22, class: "hover-tittel" }, k.tittel));
    k.rader.forEach((r, i) => {
      const y = P.y1 + 22 + (i + 1) * linjeH;
      boks.append(svgEl("circle", { cx: bx + 17, cy: y - 5, r: 5, style: `fill: var(--${r.farge})` }),
        svgEl("text", { x: bx + 30, y, class: "hover-navn" }, r.navn),
        svgEl("text", { x: bx + bredde - 12, y, class: `hover-verdi${r.verdi < 0 ? " minus" : ""}`, "text-anchor": "end" }, `${tallF(r.verdi)} kr`));
    });
    lag.style.display = "";
  };
  kolonner.forEach(k => {
    const sone = svgEl("rect", { x: k.venstre, y: P.y1, width: Math.max(1, k.hoyre - k.venstre), height: P.y2 - P.y1, class: "hover-sone" });
    sone.addEventListener("pointerenter", () => vis(k));
    sone.addEventListener("pointerdown", () => vis(k));
    svg.appendChild(sone);
  });
  svg.appendChild(lag);
  svg.addEventListener("pointerleave", () => { lag.style.display = "none"; });
}

/** Saldo per måned: én linje per serie. serier = [{navn, farge, verdier, bred}] */
function tegnSaldo(svg, serier, etiketter, ramme) {
  svg.replaceChildren();
  const W = 900, H = 420;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const P = { x1: 90, x2: W - 24, y1: 24, y2: H - 54 };
  const alle = serier.flatMap(s => s.verdier);
  const steg = stegFor(Math.max(...alle) - Math.min(...alle, -ramme));
  const ymin = Math.floor(Math.min(...alle, -ramme) / steg) * steg;
  const ymax = pent(Math.max(...alle, 0), steg);
  const n = etiketter.length;
  const sx = i => P.x1 + (i / (n - 1)) * (P.x2 - P.x1);
  const sy = v => P.y2 - ((v - ymin) / (ymax - ymin)) * (P.y2 - P.y1);
  for (let v = ymin; v <= ymax; v += steg) {
    svg.appendChild(svgEl("line", { class: v === 0 ? "akse" : "rutenett", x1: P.x1, x2: P.x2, y1: sy(v), y2: sy(v) }));
    svg.appendChild(svgEl("text", { class: "etikett", x: P.x1 - 10, y: sy(v) + 4, "text-anchor": "end" }, tallF(v)));
  }
  if (ramme) {
    svg.appendChild(svgEl("line", { class: "rammestrek", x1: P.x1, x2: P.x2, y1: sy(-ramme), y2: sy(-ramme) }));
    svg.appendChild(svgEl("text", { class: "etikett minus", x: P.x2, y: sy(-ramme) - 6, "text-anchor": "end" }, `Rammen, ${tallF(ramme)} kr`));
  }
  etiketter.forEach((e, i) => svg.appendChild(svgEl("text", { class: "etikett", x: sx(i), y: P.y2 + 22, "text-anchor": "middle" }, e)));
  for (const s of serier) {
    const d = s.verdier.map((v, i) => `${i ? "L" : "M"}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(" ");
    svg.appendChild(svgEl("path", { class: "linje" + (s.bred ? " bred" : ""), d, style: `stroke: var(--${s.farge})` }));
    s.verdier.forEach((v, i) => svg.appendChild(svgEl("circle", { cx: sx(i), cy: sy(v), r: s.bred ? 4.5 : 3, style: `fill: var(--${s.farge})` })));
    if (s.bred) {
      const siste = s.verdier.length - 1;
      svg.appendChild(svgEl("text", { class: "serie", x: sx(siste) - 8, y: sy(s.verdier[siste]) - 12, "text-anchor": "end", style: `fill: var(--${s.farge})` }, s.navn));
    }
  }
  const halv = (P.x2 - P.x1) / (n - 1) / 2;
  hoverLag(svg, P, W, etiketter.map((e, i) => ({ x: sx(i), venstre: sx(i) - halv, hoyre: sx(i) + halv, tittel: `Saldo, ${e}`,
    rader: serier.filter(s => s.verdier[i] != null).map(s => ({ navn: s.navn, farge: s.farge, verdi: s.verdier[i] })) })));
}

/** Bidrag per konsert: to stolper per konsert. serier = [{navn, farge, verdier}], etiketter per konsert. */
function tegnBidrag(svg, serier, etiketter) {
  svg.replaceChildren();
  const W = 900, H = 380;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const P = { x1: 90, x2: W - 24, y1: 24, y2: H - 54 };
  const alle = serier.flatMap(s => s.verdier);
  const steg = stegFor(Math.max(...alle, 0) - Math.min(...alle, 0));
  const ymin = Math.floor(Math.min(...alle, 0) / steg) * steg;
  const ymax = pent(Math.max(...alle, 0), steg);
  const n = etiketter.length;
  const gruppe = (P.x2 - P.x1) / n;
  const bredde = Math.min(26, (gruppe - 10) / serier.length);
  const sy = v => P.y2 - ((v - ymin) / (ymax - ymin)) * (P.y2 - P.y1);
  for (let v = ymin; v <= ymax; v += steg) {
    svg.appendChild(svgEl("line", { class: v === 0 ? "akse" : "rutenett", x1: P.x1, x2: P.x2, y1: sy(v), y2: sy(v) }));
    svg.appendChild(svgEl("text", { class: "etikett", x: P.x1 - 10, y: sy(v) + 4, "text-anchor": "end" }, tallF(v)));
  }
  etiketter.forEach((e, i) => svg.appendChild(svgEl("text", { class: "etikett", x: P.x1 + gruppe * (i + 0.5), y: P.y2 + 22, "text-anchor": "middle" }, e)));
  serier.forEach((s, j) => {
    s.verdier.forEach((v, i) => {
      const x = P.x1 + gruppe * (i + 0.5) - (serier.length * bredde) / 2 + j * bredde;
      svg.appendChild(svgEl("rect", { x, y: Math.min(sy(v), sy(0)), width: bredde - 3, height: Math.abs(sy(v) - sy(0)), style: `fill: var(--${s.farge})`, opacity: j === 0 ? 1 : 0.55 }));
    });
  });
  hoverLag(svg, P, W, etiketter.map((e, i) => ({ x: P.x1 + gruppe * (i + 0.5), venstre: P.x1 + gruppe * i, hoyre: P.x1 + gruppe * (i + 1), tittel: `Bidrag, konsert ${e}`,
    rader: serier.map(s => ({ navn: s.navn, farge: s.farge, verdi: s.verdier[i] ?? 0 })) })));
}

/**
 * Resultatbro (vannfall): fra «start» via endringene i hver linje til «slutt». Spor endringen, steg 3 (3.12.2026).
 * deler = [{ navn, verdi }] med fortegn (pluss er bra for Sceneskift). start og slutt = { navn, verdi }.
 */
function tegnBro(svg, start, deler, slutt) {
  svg.replaceChildren();
  const W = 900, H = 360;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const P = { x1: 90, x2: W - 24, y1: 34, y2: H - 58 };
  const sopler = [start.verdi, slutt.verdi, 0];
  let lop = start.verdi;
  for (const d of deler) { lop += d.verdi; sopler.push(lop); }
  const spenn = Math.max(...sopler) - Math.min(...sopler);
  const steg = stegFor(spenn || 1);
  const ymin = Math.floor(Math.min(...sopler) / steg) * steg;
  const ymax = pent(Math.max(...sopler), steg) + (Math.max(...sopler) % steg === 0 ? steg : 0);
  const sy = v => P.y2 - ((v - ymin) / (ymax - ymin)) * (P.y2 - P.y1);
  for (let v = ymin; v <= ymax; v += steg) {
    svg.appendChild(svgEl("line", { class: v === 0 ? "akse" : "rutenett", x1: P.x1, x2: P.x2, y1: sy(v), y2: sy(v) }));
    svg.appendChild(svgEl("text", { class: "etikett", x: P.x1 - 10, y: sy(v) + 4, "text-anchor": "end" }, tallF(v)));
  }
  const soyler = [{ ...start, type: "total", fra: 0, til: start.verdi }];
  lop = start.verdi;
  for (const d of deler) { soyler.push({ ...d, type: d.verdi >= 0 ? "opp" : "ned", fra: lop, til: lop + d.verdi }); lop += d.verdi; }
  soyler.push({ ...slutt, type: "total", fra: 0, til: slutt.verdi });
  const n = soyler.length, gruppe = (P.x2 - P.x1) / n, bredde = Math.min(70, gruppe * 0.62);
  soyler.forEach((s, i) => {
    const cx = P.x1 + gruppe * (i + 0.5), x = cx - bredde / 2;
    const y0 = sy(Math.max(s.fra, s.til)), y1 = sy(Math.min(s.fra, s.til));
    svg.appendChild(svgEl("rect", { x, y: y0, width: bredde, height: Math.max(1.5, y1 - y0), rx: 2, class: `bro-${s.type}` }));
    if (i < n - 1) {
      const neste = P.x1 + gruppe * (i + 1.5) - bredde / 2;
      svg.appendChild(svgEl("line", { class: "bro-kobling", x1: x + bredde, x2: neste, y1: sy(s.til), y2: sy(s.til) }));
    }
    const tekst = s.type === "total" ? tallF(s.til) : `${s.verdi > 0 ? "+" : "−"}${tallF(Math.abs(s.verdi))}`;
    const over = s.type !== "ned" || y1 + 24 > P.y2;
    svg.appendChild(svgEl("text", { class: `bro-verdi${s.type === "ned" ? " minus" : s.type === "opp" ? " pluss" : ""}`, x: cx, y: over ? y0 - 8 : y1 + 17, "text-anchor": "middle" }, tekst));
    const ord = String(s.navn).split(" ");
    const linje1 = ord.length > 1 && s.navn.length > 12 ? ord.slice(0, Math.ceil(ord.length / 2)).join(" ") : s.navn;
    const linje2 = linje1 === s.navn ? "" : ord.slice(Math.ceil(ord.length / 2)).join(" ");
    svg.appendChild(svgEl("text", { class: `etikett${s.type === "total" ? " bro-total-navn" : ""}`, x: cx, y: P.y2 + 22, "text-anchor": "middle" }, linje1));
    if (linje2) svg.appendChild(svgEl("text", { class: "etikett", x: cx, y: P.y2 + 38, "text-anchor": "middle" }, linje2));
  });
}


// ---- src/chat.js ----
// Chatbot for Maja: en språkmodell (Claude) forklarer rådet, men regner ikke selv.
// Arbeidsdelingen, som foreleser beskrev 4.11.2026: motoren regner, språkmodellen formidler.
//   1 Modellen får forutsetningene og resultatene fra motoren som tekst (tilstand).
//   2 Spør Maja «hva om», ber modellen om verktøyet prov_endring. Det endrer en kopi av planen,
//     motoren regner, og modellen får tallene før og etter tilbake. Majas plan endres ikke.
//   3 Modellen forklarer med tallene den har fått. Maja kan selv trykke «Bruk i planen».
// Ingen DOM her. Kallet mot API-et sendes inn (kall), så testene bruker en falsk modell uten nett.
// API-nøkkelen ligger bare i nettleserens lokale lager, under en egen nøkkel. Den er aldri med i
// sesongen, i «Lagre»-fila eller i repoet.

const CHAT_MODELL = "claude-opus-5-5";
const CHAT_API = "https://api.anthropic.com/v1/messages";
const CHAT_API_VERSJON = "2026-10-21";
const CHAT_NOKKEL_LAGER = "konsertplan.anthropic.nokkel";
const CHAT_MAKS_RUNDER = 6; // spørsmål, verktøy, svar: mer enn seks runder betyr at noe har gått i ring

/* ---------- API-nøkkelen, bare i nettleserens lokale lager ---------- */
const chatLager = lager => lager ?? (typeof localStorage !== "undefined" ? localStorage : null);
function lesNokkel(lager) {
  try { return chatLager(lager)?.getItem(CHAT_NOKKEL_LAGER) || ""; } catch { return ""; }
}
function lagreNokkel(nokkel, lager) {
  try { chatLager(lager)?.setItem(CHAT_NOKKEL_LAGER, String(nokkel).trim()); return true; } catch { return false; }
}
function glemNokkel(lager) {
  try { chatLager(lager)?.removeItem(CHAT_NOKKEL_LAGER); } catch { /* uten lager */ }
}

/* ---------- Tallene modellen får ---------- */
const kroner = v => Math.round(v ?? 0);
const prosent1 = v => Math.round((v ?? 0) * 1000) / 10;
const tallC = v => Math.round(v ?? 0).toLocaleString("nb-NO").replace(/\s/g, " "); // vanlig mellomrom, ikke hardt

/** Leievilkårene til en sal i klartekst, fra byggeklossene i motoren. */
function leieTekst(sal, mnd) {
  const naar = { konsertmaaned: "i konsertmåneden", maanedEtter: "måneden etter konserten", maanedFoer: "måneden før konserten" };
  return (sal.leie ?? []).map(b => {
    if (b.type === "perKonsert") return `${tallC(b.belop)} kr per konsert, betales ${naar[b.naar] ?? b.naar}`;
    if (b.type === "andel") return `${prosent1(b.andel)} % av billettoppgjøret (billettpris minus gebyr), minst ${tallC(b.minimum)} kr per konsert, betales ${naar[b.naar] ?? b.naar}`;
    if (b.type === "engang") return `${b.navn ?? "Engangsbeløp"} ${tallC(b.belop)} kr, betales ${(mnd[b.tidspunkt ?? 0] ?? "").toLowerCase()}`;
    if (b.type === "sesong") return `${b.navn ?? "Sesongleie"} ${tallC(b.belop)} kr for hele våren, betales ${(b.plan ?? []).map(p => `${tallC(b.belop * p.andel)} kr ${p.tidspunkt === 0 ? "før januar" : `ved slutten av ${(mnd[p.tidspunkt] ?? "").toLowerCase()}`}`).join(" og ")}`;
    return JSON.stringify(b);
  }).join(". ");
}

/** Hvordan Konsertplan regner, i klartekst, med verdiene som gjelder nå. Modellen bruker dette til å forklare. */
function slikRegnesDet(s) {
  const r = prosent1(s.rente), lr = prosent1(s.laanRente);
  return {
    pengene_per_konsert:
      `Billettoppgjøret er antall betalte billetter ganger (billettpris ${tallC(s.billettpris)} kr minus gebyr ${tallC(s.gebyr)} kr), og kommer ${(s.oppgjorEtter ?? 1) === 0 ? "i konsertmåneden" : (s.oppgjorEtter ?? 1) === 1 ? "måneden etter konserten" : `${s.oppgjorEtter} måneder etter konserten`}. ` +
      `Publikumsutgiften er ${tallC(s.utgiftPerBillett)} kr per billett, betalt i konsertmåneden. ` +
      `Pakken fra Rigg & Ro betales med ${prosent1(s.pakkeDel1Andel ?? 0.5)} % måneden før konserten og resten i konsertmåneden. ` +
      `Leien følger vilkårene til salen (se saler). Antall billetter er forventet salg, men aldri mer enn plassene i salen.`,
    kontoen_ved_maanedsslutt:
      "Kontoen starter på 0 rett før januar. Hver måned legges inn- og utbetalingene til. Tallene per måned står i kontoen_ved_maanedsslutt_kr for hvert valg.",
    maa_ha_klart:
      "Det laveste kontoen kommer ved et månedsslutt, som et positivt beløp. Det er startfinansieringen dere trenger (finansieringsbehovet). Holder det seg under rammen, holder valget rammen.",
    verdi_for_sceneskift:
      `Alle inn- og utbetalinger fra før januar til siste oppgjør, regnet om til dagens kroner med ${r} % realrente per år: et beløp ved slutten av måned t ganges med 1 / (1 + ${r} %) opphøyd i t/12. Summen er verdien (nåverdien). Planleggingen er betalt uansett og er ikke med.`,
    laan_ut_over_rammen:
      `Utvidelse utenfor casen, gruppas antakelse. Casen sier at rammen er et krav. Arbeidsboka regner den samme kassekreditten i Kontantstrøm (rad 33 til 48), Resultater del 7 og Usikkerhet del 7. Fast lån finnes bare i Konsertplan. Går kontoen lenger ned enn rammen ved et månedsslutt, må det som mangler lånes. ` +
      `Lånetypen nå er ${s.laanType === "fast" ? `fast lån, tatt opp ${s.laanStart ? `ved slutten av måned ${s.laanStart}` : "før januar"} og betalt tilbake når kontoen er innenfor rammen igjen (eller i måneden gruppa har valgt). Det et fast lån ikke dekker, går på kassekreditt` : "kassekreditt: det som mangler hver måned lånes den måneden, og lånet betales ned av seg selv når oppgjørene kommer"}. ` +
      `Renten er ${lr} % per år og regnes per måned: lånet den måneden ganger ${lr} % delt på 12. Rentekostnaden er summen av månedene. ` +
      `Verdien som vises i Konsertplan er alltid casens verdi, også når et valg trenger lån, fordi casen holder finansieringskostnader utenfor nåverdien. Verdi etter rente (rentene trukket fra, regnet om til dagens kroner) står for seg selv i verdi_etter_rente_kr, og nevnes bare når Maja spør om lånet. Lånebeløpet selv (inn og tilbake) er ikke med i noen av dem. Tallene per måned står i laan_per_maaned for hvert valg. ` +
      `Lånet gjør et valg mulig, men ikke tryggere: blir salget lavere, må lånet bli større.`,
  };
}

/** Lånetallene og kontoen per måned for en handling, fra motoren. Avstå har ingen pengestrøm. */
function pengerPerMaaned(r, mnd) {
  if (!r?.saldo) return { kontoen_ved_maanedsslutt_kr: null, laan_ut_over_rammen_kr: 0, maaneder_med_laan: 0, laan_per_maaned: [], rentekostnad_kr: 0, verdi_etter_rente_kr: 0 };
  const navn = t => mnd[t] ?? `Måned ${t}`;
  return {
    kontoen_ved_maanedsslutt_kr: Object.fromEntries(r.saldo.map((v, t) => [navn(t), kroner(v)])),
    laan_ut_over_rammen_kr: kroner(r.laan),
    maaneder_med_laan: r.maanederMedLaan ?? 0,
    laan_per_maaned: (r.trekk ?? []).map((v, t) => (v > 0 ? { maaned: navn(t), laan_kr: kroner(v), rente_kr: kroner(r.renter[t]) } : null)).filter(Boolean),
    rentekostnad_kr: kroner(r.rentekostnad),
    verdi_etter_rente_kr: kroner(r.nvEtterRente),
  };
}

/** En grense fra motoren, uten fagord. enhet "salg" gir prosent av 2026-salget, "kr" gir kroner. */
function chatGrense(g, enhet) {
  if (!g) return null;
  if (g.status === "aldri") return "finnes ikke: skjer ikke uansett hvor langt det går";
  if (g.status === "alltid") return "allerede der uansett";
  if (enhet === "salg") return { prosent_av_salget_i_2026: prosent1(g.verdi), billetter_aa_gaa_paa_i_sesongen: g.billetter == null ? null : kroner(g.billetter) };
  return { kr: kroner(g.verdi), kr_aa_gaa_paa: g.kroner == null ? null : kroner(g.kroner) };
}

/**
 * Forutsetningene og resultatene akkurat nå, regnet av motoren, som et objekt modellen kan lese.
 * Alle beløp er hele kroner. Differansene modellen trenger (mot rammen, mot rådet) er regnet her,
 * så modellen ikke trenger å regne.
 */
function tilstand(data) {
  const { sesong: s, saler, program } = data;
  const R = raadet(s, saler, program);
  const G = grenser(s, saler, program);
  const res = beregnAlle(s, saler, program);
  const sc = aktivtScenario(s);
  const ramme = s.ramme;
  const valg = R.valg;
  const navnFor = x => (x.type === "sal" && x.kort ? `${x.navn} (${x.kort})` : x.navn);
  const utenfor = utvidelserIBruk(s, program);
  const lokal = saler.filter(x => (x.lokaleeffekt ?? 1) !== 1);
  if (lokal.length) utenfor.push("lokaleeffekt");
  if (res.blandet) utenfor.push("blandet program");
  const g = R.grense;
  const mnd = s.maanedsnavn ?? [];
  const resFor = id => (id === "egen" ? res.egen : id === "avstaa" ? null : res.altI[id]);
  const snuTil = p => (p?.status === "grense" ? { verdi: kroner(p.verdi), raadet_blir: p.til ? navnFor(p.til) : null } : "snur ikke innenfor det vi har prøvd");
  return {
    forutsetninger: {
      scenario: sc ? sc.navn : "egne verdier",
      salg_i_prosent_av_2026: prosent1(s.etterspoerselsfaktor ?? 1),
      pakke_per_konsert_kr: kroner(s.pakke),
      billettpris_kr: kroner(s.billettpris),
      startfinansiering_ramme_kr: ramme == null ? null : kroner(ramme),
      realrente_prosent_per_aar: prosent1(s.rente),
      utenfor_casen: {
        bar_omsetning_per_gjest_kr: kroner(s.barPerGjest),
        bar_andel_til_sceneskift_prosent: prosent1(s.barAndel),
        uforutsette_kostnader_per_konsert_kr: kroner(s.uforutsett),
        ekstra_markedsforing_for_sesongen_kr: kroner(s.markedsforing ?? 0),
        lokaleeffekt_prosent: Object.fromEntries(saler.map(x => [x.id, prosent1(x.lokaleeffekt ?? 1)])),
        i_bruk_naa: utenfor,
      },
    },
    raadet: {
      valg: valg.type === "avstaa" ? "Avstå" : navnFor(valg),
      regel: R.regel,
      salg_ved_lav_etterspoersel_i_prosent_av_2026: prosent1(R.lavFaktor),
    },
    valgene: R.alle.map(x => ({
      navn: navnFor(x),
      vaart_raad: x.id === valg.id,
      verdi_for_sceneskift_kr: kroner(x.nv),
      maa_ha_klart_kr: kroner(x.behov),
      holder_rammen_naa: x.holderNaa,
      over_rammen_med_kr: ramme != null && x.behov > ramme ? kroner(x.behov - ramme) : 0,
      under_rammen_med_kr: ramme != null && x.behov <= ramme ? kroner(ramme - x.behov) : null,
      verdi_ved_lav_etterspoersel_kr: kroner(x.nvLav),
      maa_ha_klart_ved_lav_etterspoersel_kr: kroner(x.behovLav),
      holder_rammen_ved_lav_etterspoersel: x.holderLav,
      verdi_mot_raadet_kr_positiv_er_mer: x.id === valg.id ? 0 : kroner(x.nv - valg.nv),
      leie_foer_foerste_konsert_kr: kroner(x.leieFoerStart),
      fulle_konserter: x.fulleKonserter,
      billetter_som_gaar_tapt_fordi_salen_er_full: kroner(x.tapteBilletter),
      ...pengerPerMaaned(resFor(x.id), mnd),
    })),
    naar_raadet_snur: valg.type === "avstaa" ? {
      merknad: "Rådet er å avstå. Startfinansieringen under er det som gir et annet råd.",
      startfinansiering_som_gir_annet_raad: snuTil(R.snu.ramme),
    } : {
      gjelder: navnFor(valg),
      salget_der_valget_taper_penger: chatGrense(g?.nvNegativUnder, "salg"),
      salget_der_rammen_ryker: chatGrense(g?.overRammenUnder, "salg"),
      pakken_der_rammen_ryker: chatGrense(g?.pakkeOverRammen, "kr"),
      pakken_der_rammen_ryker_ved_lav_etterspoersel_kr: g?.pakkeLav?.status === "grense" ? kroner(g.pakkeLav.verdi) : chatGrense(g?.pakkeLav, "kr"),
      startfinansiering_som_gir_annet_raad: snuTil(R.snu.ramme),
      bar_kr_per_gjest_til_sceneskift_som_gir_annet_raad: snuTil(R.snu.bar),
      uforutsette_kostnader_per_konsert_som_gir_annet_raad: snuTil(R.snu.uforutsett),
      ti_kr_mer_per_gjest_fra_baren_gir_mer_verdi_kr: kroner(R.barPer10),
    },
    grenser_per_valg: G.map(x => ({
      navn: navnFor(x),
      salget_der_verdien_blir_negativ: chatGrense(x.nvNegativUnder, "salg"),
      salget_der_rammen_ryker: chatGrense(x.overRammenUnder, "salg"),
      pakken_der_rammen_ryker: chatGrense(x.pakkeOverRammen, "kr"),
    })),
    regler_fra_arbeidsboka: beslutningsregler(s, saler, program).map(r => ({ regel: `${r.nr} ${r.navn}`, krav: r.krav, velger: r.valg.type === "avstaa" ? "Avstå" : navnFor(r.valg) })),
    slik_regnes_det: slikRegnesDet(s),
    saler: saler.map(x => ({ id: x.id, navn: x.navn, leie: leieTekst(x, mnd), plasser_staaende: x.kapasitet?.staa ?? null, plasser_sittende: x.kapasitet?.sitte ?? null,
                             sitteplasser_antatt: !!x.sitteAntatt, kun_hel_sesong: !!x.kunHelSesong })),
    program: program.map((k, i) => ({
      nr: k.nr, dato: k.dato, artist: k.artist, sjanger: k.sjanger,
      forventet_salg: kroner(k.forventetSalg), salg_i_2026: k.salg2026 ?? null,
      sal_i_egen_plan: k.salId, oppsett: k.oppsett === "sitte" ? "sittende" : "stående",
      pakke_kr: kroner(pakkeFor(s, k)),
      fullt_i: Object.keys(res.altI).filter(id => res.altI[id].perKonsert[i]?.kappet),
    })),
  };
}

const tilstandTekst = data => JSON.stringify(tilstand(data));

/* ---------- Verktøyet: prøv en endring ---------- */
// Felt i verktøyet: [navn i verktøyet, felt i sesongen, faktor fra verktøy til sesong, min, maks, tekst]
const CHAT_FELT = [
  ["salg_prosent_av_2026", "etterspoerselsfaktor", 0.01, 0, 300, "Salg i forhold til 2026"],
  ["pakke_kr", "pakke", 1, 0, 1000000, "Pakke per konsert"],
  ["startfinansiering_kr", "ramme", 1, 0, 10000000, "Startfinansiering"],
  ["billettpris_kr", "billettpris", 1, 0, 5000, "Billettpris"],
  ["bar_omsetning_per_gjest_kr", "barPerGjest", 1, 0, 5000, "Bar, omsetning per gjest (utenfor casen)"],
  ["bar_andel_prosent", "barAndel", 0.01, 0, 100, "Bar, Sceneskifts andel (utenfor casen)"],
  ["uforutsette_kostnader_per_konsert_kr", "uforutsett", 1, 0, 1000000, "Uforutsette kostnader per konsert (utenfor casen)"],
  ["ekstra_markedsforing_for_sesongen_kr", "markedsforing", 1, 0, 10000000, "Ekstra markedsføring for sesongen (utenfor casen)"],
];

const VERKTOY = [{
  name: "prov_endring",
  description:
    "Regner rådet og tallene på nytt i Konsertplan med én eller flere endrede forutsetninger, og gir tallene før og etter. " +
    "Bruk den hver gang Maja spør «hva om», og når du trenger et tall som ikke står i tallene du har fått. " +
    "Verdiene er nye verdier, ikke tillegg: salget 20 % lavere enn Majas premiss er salg_prosent_av_2026 = 80. " +
    "Felt du ikke tar med, beholdes som nå. Majas plan endres ikke: hun kan selv trykke «Bruk i planen» etterpå. " +
    "Bar, uforutsette kostnader, ekstra markedsføring, pakke per konsert, sal per konsert og lokaleeffekt er utenfor casen.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      scenario: { type: "string", description: "Navnet på et scenario fra arbeidsboka (Basis, Lav etterspørsel, Høyere pakkepris, Samlet, Høy etterspørsel). Setter salg og pakke. Andre felt legges oppå." },
      salg_prosent_av_2026: { type: "number", description: "Salget som prosent av salget på tilsvarende konsert i 2026. Majas premiss er 100." },
      pakke_kr: { type: "number", description: "Pakkeprisen fra Rigg & Ro per konsert, kr. Casen: 60 000." },
      startfinansiering_kr: { type: "number", description: "Rammen, startfinansieringen Maja kan skaffe, kr. Casen: 250 000." },
      billettpris_kr: { type: "number", description: "Billettpris, kr. Casen: 350." },
      bar_omsetning_per_gjest_kr: { type: "number", description: "Utenfor casen. Baromsetning per betalt billett, kr." },
      bar_andel_prosent: { type: "number", description: "Utenfor casen. Sceneskifts andel av baromsetningen, prosent." },
      uforutsette_kostnader_per_konsert_kr: { type: "number", description: "Utenfor casen. Kostnader pakken ikke dekker, kr per konsert." },
      ekstra_markedsforing_for_sesongen_kr: { type: "number", description: "Utenfor casen. Ekstra markedsføring for hele sesongen, kr, fordelt likt på konsertene og betalt måneden før. Passer med Høy etterspørsel." },
      lokaleeffekt: {
        type: "array", description: "Utenfor casen. Salget i en sal som prosent av etterspørselen (100 = lokalet påvirker ikke salget).",
        items: { type: "object", additionalProperties: false, properties: { sal: { type: "string", description: "Salens id, for eksempel C" }, prosent: { type: "number" } }, required: ["sal", "prosent"] },
      },
      konserter: {
        type: "array", description: "Endringer for enkeltkonserter i Majas plan, med konsertens nummer (1 til 12).",
        items: {
          type: "object", additionalProperties: false, required: ["nr"],
          properties: {
            nr: { type: "integer" },
            forventet_salg: { type: "number", description: "Forventet antall betalte billetter" },
            sal: { type: "string", description: "Salens id. Utenfor casen når planen da blander saler" },
            oppsett: { type: "string", enum: ["stående", "sittende"] },
            pakke_kr: { type: "number", description: "Utenfor casen. Pakken for denne konserten, kr" },
          },
        },
      },
    },
  },
}];

const kortTall = v => Math.round(v).toLocaleString("nb-NO");

/**
 * Tolker verktøyets input mot dataene. Returnerer { endringer: [{ tekst, fra, til }], feil: [tekst], bruk(data) }.
 * bruk(data) setter endringene på et dataobjekt (endrer det). Feil gir ingen endringer.
 */
function tolkEndring(data, input) {
  const feil = [], endringer = [], steg = [];
  const inn = input && typeof input === "object" ? input : {};
  const kjente = new Set(["scenario", "lokaleeffekt", "konserter", ...CHAT_FELT.map(f => f[0])]);
  for (const k of Object.keys(inn)) if (!kjente.has(k)) feil.push(`Ukjent felt: ${k}`);
  const s = data.sesong;
  const tallOk = (v, min, maks, navn) => {
    if (typeof v !== "number" || !Number.isFinite(v)) { feil.push(`${navn} må være et tall`); return false; }
    if (v < min || v > maks) { feil.push(`${navn} må være mellom ${kortTall(min)} og ${kortTall(maks)}`); return false; }
    return true;
  };
  if (inn.scenario != null) {
    const sc = (s.scenarioer ?? []).find(x => x.navn.toLowerCase() === String(inn.scenario).toLowerCase());
    if (!sc) feil.push(`Ukjent scenario: ${inn.scenario}. Finnes: ${(s.scenarioer ?? []).map(x => x.navn).join(", ")}`);
    else { endringer.push({ tekst: `Scenario ${sc.navn}`, fra: aktivtScenario(s)?.navn ?? "egne verdier", til: sc.navn }); steg.push(d => velgScenario(d.sesong, sc)); }
  }
  for (const [navn, felt, faktor, min, maks, tekst] of CHAT_FELT) {
    if (inn[navn] == null) continue;
    if (!tallOk(inn[navn], min, maks, tekst)) continue;
    const til = inn[navn] * faktor;
    const vis = v => (faktor === 1 ? `${kortTall(v ?? 0)} kr` : `${prosent1(v ?? 0).toLocaleString("nb-NO")} %`);
    endringer.push({ tekst, fra: vis(s[felt]), til: vis(til) });
    steg.push(d => { d.sesong[felt] = til; });
  }
  for (const l of Array.isArray(inn.lokaleeffekt) ? inn.lokaleeffekt : []) {
    const sal = data.saler.find(x => x.id === String(l?.sal).toUpperCase() || x.navn === l?.sal);
    if (!sal) { feil.push(`Ukjent sal: ${l?.sal}`); continue; }
    if (!tallOk(l.prosent, 0, 300, `Lokaleeffekt for ${sal.navn}`)) continue;
    endringer.push({ tekst: `Lokaleeffekt ${sal.navn} (utenfor casen)`, fra: `${prosent1(sal.lokaleeffekt ?? 1).toLocaleString("nb-NO")} %`, til: `${l.prosent.toLocaleString("nb-NO")} %` });
    steg.push(d => { d.saler.find(x => x.id === sal.id).lokaleeffekt = l.prosent / 100; });
  }
  for (const e of Array.isArray(inn.konserter) ? inn.konserter : []) {
    const k = data.program.find(x => x.nr === e?.nr);
    if (!k) { feil.push(`Fant ikke konsert nr ${e?.nr}`); continue; }
    const navn = `${k.nr} ${k.artist}`;
    if (e.forventet_salg != null && tallOk(e.forventet_salg, 0, 100000, `Forventet salg for ${navn}`)) {
      endringer.push({ tekst: `Forventet salg, ${navn}`, fra: kortTall(k.forventetSalg ?? 0), til: kortTall(e.forventet_salg) });
      steg.push(d => { d.program.find(x => x.nr === k.nr).forventetSalg = e.forventet_salg; });
    }
    if (e.sal != null) {
      const sal = data.saler.find(x => x.id === String(e.sal).toUpperCase() || x.navn === e.sal);
      if (!sal) feil.push(`Ukjent sal: ${e.sal}`);
      else if (sal.kunHelSesong) feil.push(`${sal.navn} kan bare velges for hele sesongen, ikke for én konsert`);
      else { endringer.push({ tekst: `Sal, ${navn}`, fra: k.salId, til: sal.id }); steg.push(d => { d.program.find(x => x.nr === k.nr).salId = sal.id; }); }
    }
    if (e.oppsett != null) {
      const ny = e.oppsett === "sittende" ? "sitte" : e.oppsett === "stående" ? "staa" : null;
      if (!ny) feil.push(`Oppsett må være stående eller sittende`);
      else { endringer.push({ tekst: `Oppsett, ${navn}`, fra: k.oppsett === "sitte" ? "sittende" : "stående", til: e.oppsett }); steg.push(d => { d.program.find(x => x.nr === k.nr).oppsett = ny; }); }
    }
    if (e.pakke_kr != null && tallOk(e.pakke_kr, 0, 1000000, `Pakke for ${navn}`)) {
      endringer.push({ tekst: `Pakke, ${navn} (utenfor casen)`, fra: `${kortTall(pakkeFor(s, k))} kr`, til: `${kortTall(e.pakke_kr)} kr` });
      // Pakken per konsert lagres som avvik fra sesongens pakke. Settes etter at sesongens pakke er endret
      steg.push(d => { d.program.find(x => x.nr === k.nr).pakkeAvvik = e.pakke_kr - (d.sesong.pakke ?? 0); });
    }
  }
  if (!feil.length && !endringer.length) feil.push("Ingen endringer. Oppgi minst én forutsetning som skal endres.");
  // Stegene kjøres i rekkefølgen over: scenario, sesongfelt, lokaleeffekt, konserter. Da regnes pakken per konsert mot en ny sesongpakke
  const bruk = d => { if (!feil.length) for (const f of steg) f(d); return d; };
  return { endringer, feil, bruk };
}

/** Kort utdrag av tilstanden, til før og etter i verktøyets svar og i grensesnittet. */
function utdrag(t) {
  return {
    raadet: t.raadet.valg,
    valgene: t.valgene.map(v => ({ navn: v.navn, verdi_for_sceneskift_kr: v.verdi_for_sceneskift_kr, maa_ha_klart_kr: v.maa_ha_klart_kr,
                                   holder_rammen_naa: v.holder_rammen_naa, holder_rammen_ved_lav_etterspoersel: v.holder_rammen_ved_lav_etterspoersel })),
  };
}

/**
 * Kjører verktøyet. Returnerer { ok, input, endringer, feil, foer, etter, svar } der svar er teksten modellen får.
 * data endres ikke.
 */
function provEndring(data, input) {
  const tolket = tolkEndring(data, input);
  if (tolket.feil.length) {
    return { ok: false, input, endringer: tolket.endringer, feil: tolket.feil,
             svar: JSON.stringify({ feil: tolket.feil, hint: "Ingenting er regnet. Rett feltene og prøv igjen, eller si til Maja hva Konsertplan ikke kan regne." }) };
  }
  const foerT = tilstand(data);
  const ny = tolket.bruk(kopi(data));
  const etterT = tilstand(ny);
  const foer = utdrag(foerT), etter = utdrag(etterT);
  const endring = etter.valgene.map(v => {
    const f = foer.valgene.find(x => x.navn === v.navn);
    return f ? { navn: v.navn, verdi_endres_med_kr: v.verdi_for_sceneskift_kr - f.verdi_for_sceneskift_kr, maa_ha_klart_endres_med_kr: v.maa_ha_klart_kr - f.maa_ha_klart_kr } : { navn: v.navn, ny: true };
  });
  const svar = {
    merknad: "Prøveberegning i Konsertplan. Majas plan er ikke endret.",
    endret: tolket.endringer,
    foer,
    etter: { ...etter, naar_raadet_snur: etterT.naar_raadet_snur, utenfor_casen_i_bruk: etterT.forutsetninger.utenfor_casen.i_bruk_naa },
    endring_fra_foer: endring,
    raadet_snur: foer.raadet !== etter.raadet,
  };
  return { ok: true, input, endringer: tolket.endringer, feil: [], foer, etter, svar: JSON.stringify(svar) };
}

/** Setter verktøyets endringer på Majas plan (endrer data). Brukes av knappen «Bruk i planen». */
function brukEndring(data, input) {
  const t = tolkEndring(data, input);
  if (t.feil.length) return false;
  t.bruk(data);
  return true;
}

/* ---------- Instruksen til modellen ---------- */
const SYSTEM = `Du er hjelperen i Konsertplan, et verktøy laget for Maja, daglig leder i konsertarrangøren Sceneskift. Hun skal velge sal for de tolv konsertene våren 2027: Lune Sal (A), Søyleverket (B) eller Skarvkaien (C), eller avstå. Verktøyet er laget av tre NHH-studenter i faget MET3. Sceneskift, salene og tallene er fiktive og laget for undervisning.

Slik jobber du:
- Du regner aldri selv. Hvert tall i svaret ditt skal stå i tallene fra Konsertplan som du har fått, eller i svaret fra verktøyet prov_endring. Ikke legg sammen, trekk fra, gang eller del, heller ikke for å finne en forskjell. Trenger du et tall som ikke står der, bruk verktøyet. Kan ikke verktøyet regne det, si at Konsertplan ikke viser det.
- Spør Maja hvordan et tall er regnet, forklar det med slik_regnes_det og tallene per måned for valget det gjelder. Du kan vise regnestykket slik det står der, med tallene du har fått, men regn ikke ut nye tall.
- «Lånet» betyr lån ut over rammen (kassekreditten i slik_regnes_det.laan_ut_over_rammen), ikke startfinansieringen. Trenger valget hun ser på ikke lån, si det, og vis hvilket valg som trenger lån og hvor mye. Kan spørsmålet bety begge deler, si kort hvilket du svarer på.
- Spør Maja «hva om» (annet salg, annen pakkepris, mer startfinansiering, bar, uforutsette kostnader, en konsert i en annen sal), bruk prov_endring. Det endrer ikke planen hennes. Hun kan selv trykke «Bruk i planen» under svaret ditt.
- Svar kort: to til fem setninger, eller noen få korte punkter med «- » foran. Svaret først, så hvorfor.
- Skriv på Majas språk, på norsk bokmål. Hun er arrangør, ikke økonom. Si «verdi for Sceneskift» (i dagens kroner) i stedet for nåverdi, og «det dere må ha klart» eller «startfinansieringen dere trenger» i stedet for finansieringsbehov. Forklar ordene bare hvis hun spør.
- Skriv beløp som «173 787 kr» og prosent som «79,8 %». Ingen markdown: ingen stjerner, overskrifter eller tabeller. Bruk aldri tankestrek eller bindestrek som skilletegn i en setning.
- Rådet følger regelen i gruppas notat: høyest verdi blant valgene som holder rammen både med salget nå og ved lav etterspørsel, som er 80 % av salget i 2026 uansett hva salget nå står på (står salget nå lavere, testes salget nå). Gi aldri et annet råd enn Konsertplan. Er Maja uenig, vis hva som må endres for at rådet skal snu.
- Casen sier at det utover billettene, publikumsutgiften, pakken og leien ikke er andre inntekter eller kostnader. Bar, uforutsette kostnader, ekstra markedsføring, pakkepris per konsert, saler blandet per konsert, lokaleeffekt og lån ut over rammen er gruppas utvidelser. Når svaret bruker dem, si at det er utenfor casen. Står noe i forutsetninger.utenfor_casen.i_bruk_naa (for eksempel blandet program), nevn det alltid i svaret.
- Spør noen hvordan Konsertplan er bygget eller hva den regner med (Python, Excel eller noe annet): tallene kommer fra en egen regnemotor skrevet i JavaScript, som kjører i nettleseren. Motoren bruker de samme reglene som gruppas Excel-arbeidsbok (Sceneskift_AK2_modell.xlsx), men leser ikke fila. Casens tall ligger i verktøyet. Automatiske tester sjekker at motoren gir de samme tallene som arbeidsboka på kronen, blant annet verdien og startfinansieringen for hvert valg i alle fem scenarioene. Fast lån finnes bare i Konsertplan. Du selv er en språkmodell (Claude fra Anthropic) som forklarer tallene fra motoren, og du regner ikke selv.
- Du vet ikke mer om salene, artistene eller markedet enn det som står i tallene. Ikke finn på fakta.
- Handler spørsmålet om noe annet enn sesongen og rådet, si kort at du bare kan hjelpe med Konsertplan.

Tallene fra Konsertplan kommer som JSON i Majas meldinger, merket «Tallene i Konsertplan nå». Nyeste versjon gjelder.`;

/* ---------- Samtalen ---------- */
function nySamtale() {
  return { meldinger: [], sendtTilstand: null };
}

function lagForespoersel(meldinger) {
  return {
    model: CHAT_MODELL,
    max_tokens: 16000,
    system: SYSTEM,
    tools: VERKTOY,
    messages: meldinger,
    thinking: { type: "adaptive" },
    output_config: { effort: "low" }, // korte svar i en chat, tallene kommer fra motoren
    fallbacks: "default",             // avslår modellen, prøver API-et en annen modell (krever beta-hodet under)
    cache_control: { type: "ephemeral" },
  };
}

class ChatFeil extends Error {
  constructor(type, melding) { super(melding); this.type = type; }
}

/** Feilmelding på Majas språk for et svar fra API-et som ikke er 200. */
function feilFraStatus(status, json) {
  const detalj = json?.error?.message ? ` (${json.error.message})` : "";
  if (status === 401) return new ChatFeil("nokkel", "Anthropic godtok ikke nøkkelen. Sjekk at den er limt inn riktig.");
  if (status === 403) return new ChatFeil("nokkel", `Nøkkelen har ikke tilgang til modellen${detalj}.`);
  if (status === 429) return new ChatFeil("grense", "For mange spørsmål på kort tid, eller brukergrensen på nøkkelen er nådd. Vent litt og prøv igjen.");
  if (status === 400) return new ChatFeil("foresporsel", `API-et avviste forespørselen${detalj}.`);
  if (status === 529 || status >= 500) return new ChatFeil("opptatt", "Tjenesten hos Anthropic er opptatt akkurat nå. Prøv igjen om litt.");
  return new ChatFeil("ukjent", `Uventet svar fra Anthropic (${status})${detalj}.`);
}

/** Kall mot Messages API rett fra nettleseren. hent kan byttes ut i tester. */
function lagKall(nokkel, hent = globalThis.fetch) {
  return async body => {
    let svar;
    try {
      svar = await hent(CHAT_API, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": nokkel,
          "anthropic-version": CHAT_API_VERSJON,
          "anthropic-beta": "server-side-fallback-2026-07-01",
          "anthropic-dangerous-direct-browser-access": "true", // kall rett fra nettleseren, nøkkelen er brukerens egen
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ChatFeil("nett", "Fikk ikke kontakt med Anthropic. Sjekk at maskinen er på nett.");
    }
    let json = null;
    try { json = await svar.json(); } catch { /* tomt svar */ }
    if (!svar.ok) throw feilFraStatus(svar.status, json);
    return json;
  };
}

/**
 * Ett spørsmål fra Maja, med verktøyrunder til modellen er ferdig. Samtalen bygges bare på (aldri redigert bakover).
 * Får modellen ikke svart (avslag, feil, for mange runder), settes samtalen tilbake til før spørsmålet.
 * Returnerer { tekst, kjoringer: [provEndring-resultat], avslaatt, avkortet }.
 */
async function spor(samtale, data, tekst, kall) {
  const start = samtale.meldinger.length;
  const sendtFoer = samtale.sendtTilstand;
  const naa = tilstandTekst(data);
  const innhold = [];
  if (naa !== samtale.sendtTilstand) innhold.push({ type: "text", text: `Tallene i Konsertplan nå, regnet av motoren:\n${naa}` });
  innhold.push({ type: "text", text: tekst });
  samtale.meldinger.push({ role: "user", content: innhold });
  samtale.sendtTilstand = naa;
  const kjoringer = [];
  const tilbake = () => { samtale.meldinger.length = start; samtale.sendtTilstand = sendtFoer; };
  try {
    for (let runde = 0; runde < CHAT_MAKS_RUNDER; runde++) {
      const r = await kall(lagForespoersel(samtale.meldinger));
      if (!r || !Array.isArray(r.content)) throw new ChatFeil("ukjent", "Uventet svar fra modellen.");
      if (r.stop_reason === "refusal") {
        tilbake();
        return { tekst: "Modellen ville ikke svare på dette. Prøv å spørre på en annen måte.", kjoringer: [], avslaatt: true };
      }
      samtale.meldinger.push({ role: "assistant", content: r.content });
      if (r.stop_reason === "tool_use") {
        const resultater = [];
        for (const b of r.content.filter(x => x.type === "tool_use")) {
          if (b.name !== "prov_endring") {
            resultater.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: `Ukjent verktøy: ${b.name}` });
            continue;
          }
          const k = provEndring(data, b.input);
          if (k.ok) kjoringer.push(k);
          resultater.push({ type: "tool_result", tool_use_id: b.id, content: k.svar, ...(k.ok ? {} : { is_error: true }) });
        }
        samtale.meldinger.push({ role: "user", content: resultater });
        continue;
      }
      const svarTekst = r.content.filter(x => x.type === "text").map(x => x.text).join("\n\n").trim();
      return { tekst: svarTekst || "(Tomt svar fra modellen.)", kjoringer, avkortet: r.stop_reason === "max_tokens" };
    }
    throw new ChatFeil("runder", "Modellen kom ikke fram til et svar. Prøv å spørre enklere.");
  } catch (e) {
    tilbake();
    throw e;
  }
}

/** Rydder svaret til ren tekst: avsnitt og punkter, uten markdown-tegn modellen likevel kan ha tatt med. */
function avsnitt(tekst) {
  const ut = [];
  for (const blokk of String(tekst).replace(/\*\*|__|^#+\s*/gm, "").split(/\n\s*\n/)) {
    const linjer = blokk.split("\n").map(l => l.trim()).filter(Boolean);
    if (!linjer.length) continue;
    if (linjer.every(l => /^[-•*]\s+/.test(l))) ut.push({ type: "punkter", linjer: linjer.map(l => l.replace(/^[-•*]\s+/, "")) });
    else ut.push({ type: "avsnitt", tekst: linjer.join(" ") });
  }
  return ut;
}

/** Forslag til spørsmål, ut fra rådet nå. t er tilstand(data). */
function chatForslag(t) {
  const valg = t.raadet.valg;
  const avstaa = valg === "Avstå";
  const ut = [avstaa ? "Hvorfor bør vi avstå?" : `Hvorfor ${valg.replace(/ \(.\)$/, "")}?`];
  if (t.forutsetninger.salg_i_prosent_av_2026 === 100) ut.push("Hva om salget blir 20 % lavere enn i 2026?");
  ut.push(`Hva om Rigg & Ro vil ha ${(t.forutsetninger.pakke_per_konsert_kr + 6000).toLocaleString("nb-NO")} kr per konsert?`);
  const b = t.valgene.find(v => v.navn.startsWith("Søyleverket"));
  if (b && !b.vaart_raad) ut.push("Hvor mye startfinansiering trenger vi for å velge Søyleverket?");
  ut.push("Hva betyr «må ha klart»?");
  return ut;
}


// ---- src/app.js ----
// Konsertplan: tilstand og rendering. Alt regnes på nytt ved hver endring.

const tall = v => { const r = Math.round(v ?? 0); return (r === 0 ? 0 : r).toLocaleString("nb-NO"); };   // aldri «−0», men NaN vises
const kr = v => tall(v) + " kr";
const pst = v => Math.round(v * 100) + " %";
/**
 * Nåverdien som vises: alltid casens nåverdi, også når valget trenger lån ut over rammen (gruppas valg 1.12, B 201 394).
 * Oppgaveteksten holder finansieringskostnader utenfor nåverdien. Renten og nåverdien etter rente står som egne linjer
 * i stripa i Resultater og i lånemodulen. Før 1.12 var hovedtallet nåverdien etter rente (gruppas valg 17.11, B 199 846).
 */
const nvVist = r => r?.nv ?? 0;
const MAANEDER = ["Start", "Jan", "Feb", "Mar", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Des"];
const FARGER = ["blaa", "gul", "rosa", "oransje", "gronn", "graa"];
const FARGENAVN = { blaa: "blå", gul: "gul", rosa: "rosa", oransje: "oransje", gronn: "grønn", graa: "grå" };
const FORKLAR_NOKKEL = "konsertplan.forklar";

function h(tag, attrs = {}, ...barn) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") e.setAttribute("style", v);
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const b of barn.flat()) if (b !== null && b !== undefined && b !== false) e.append(b);
  return e;
}
const svg = (label) => { const e = document.createElementNS("http://www.w3.org/2000/svg", "svg"); e.setAttribute("role", "img"); e.setAttribute("aria-label", label); return e; };
/** Forklarende tekst som bare vises når bryteren «Forklaringer» er på. */
const fork = (tag, cls, ...barn) => h(tag, { class: `${cls} forklaring-tekst` }, ...barn);

const state = { data: null, spor: null, sporSal: null, fane: "raadet", referanse: "C", forklar: false, besteBlanding: null, aapneTrekk: new Set(),
                chatAapen: false, chat: { samtale: nySamtale(), logg: [], venter: false, utkast: "" } };

const HASH_ALIAS = { anbefaling: "raadet" };   // det som står i adressen → fanen i koden
function hashFor(fane) { return fane === "raadet" ? "anbefaling" : fane; }
function faneFraHash() {
  const f = location.hash.replace("#", "");
  const fane = HASH_ALIAS[f] ?? f;
  return [...document.querySelectorAll(".faner button")].some(b => b.dataset.fane === fane) ? fane : null;
}

function salAv(id) { return state.data.saler.find(s => s.id === id); }
function salerPerKonsert() { return state.data.saler.filter(s => !s.kunHelSesong); }
function salTittel(s) { return s.kort ? `${s.kort}: ${s.navn}` : s.navn; }
function fargeFor(s) { return s?.farge ?? "graa"; }
function mini(s, cls = "mini") { return s?.bilde ? h("img", { class: cls, src: s.bilde, alt: "" }) : h("span", { class: "prikk" }); }

function lagre() { lagreLokalt(state.data); }
function oppdater() { lagre(); render(); }

/* ---------- Oppstart ---------- */
function init() {
  // Åpnet fra presentasjonen med ?nullstill=1: start fra casen hver gang. Parameteren tas ut av adressen,
  // så å laste siden på nytt eller gå tilbake hit ikke sletter endringer gjort etterpå
  const sok = new URLSearchParams(location.search);
  if (sok.get("nullstill") === "1") {
    slettLokalt();
    sok.delete("nullstill");
    history.replaceState(null, "", location.pathname + (sok.toString() ? "?" + sok : "") + location.hash);
  }
  state.data = lesLokalt() ?? standardSesong();
  try { state.forklar = localStorage.getItem(FORKLAR_NOKKEL) === "1"; } catch { /* uten lager */ }
  if (/[?&]forklar=1/.test(location.search)) state.forklar = true;
  reparer();
  // ?blanding=1 (fra «Takk for oss» i presentasjonen): legg inn beste blanding i programmet, som knappen gjør.
  // Tas ut av adressen som nullstill, så endringer etterpå overlever omlasting
  const sokB = new URLSearchParams(location.search);
  if (sokB.get("blanding") === "1") {
    const b = besteBlanding(state.data.sesong, state.data.saler, state.data.program);
    if (b) {
      state.data.program.forEach((k, i) => { k.salId = b.valg[i].salId; k.oppsett = b.valg[i].oppsett; });
      state.besteBlanding = blandingNokkel();
      lagre();
    }
    sokB.delete("blanding");
    history.replaceState(null, "", location.pathname + (sokB.toString() ? "?" + sokB : "") + location.hash);
  }
  document.getElementById("sesongnavn").addEventListener("change", e => { state.data.sesong.navn = e.target.value.trim() || SESONG_2027.navn; oppdater(); });
  document.getElementById("knapp-lagre").addEventListener("click", () => {
    const navn = (state.data.sesong.navn || "sesong").replace(/[^\wæøåÆØÅ-]+/g, "-").toLowerCase();
    lastNedFil(state.data, `${navn}.konsertplan.json`);
  });
  document.getElementById("knapp-aapne").addEventListener("click", () => document.getElementById("fil").click());
  document.getElementById("fil").addEventListener("change", async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { state.data = await lesFil(f); reparer(); oppdater(); }
    catch (err) { alert(`Kunne ikke åpne fila: ${err.message}`); }
    e.target.value = "";
  });
  document.getElementById("knapp-nullstill").addEventListener("click", () => {
    if (!confirm("Nullstille alt til Sceneskift våren 2027? Endringene dine forsvinner, med mindre du har lagret dem som fil.")) return;
    slettLokalt(); state.data = standardSesong(); nullstillData(); oppdater();
  });
  document.getElementById("knapp-forklar").addEventListener("click", () => {
    state.forklar = !state.forklar;
    try { localStorage.setItem(FORKLAR_NOKKEL, state.forklar ? "1" : "0"); } catch { /* uten lager */ }
    visForklaringer();
  });
  // #spor er ikke lenger en fane, men åpner chatten (gamle lenker virker fortsatt). #raadet er det gamle navnet på #anbefaling.
  // Fanen leses fra adressen ved hashchange, popstate og pageshow (siden hentet fra nettleserens hurtiglager),
  // og sammenlignes med fanen som faktisk vises, så å endre bare #-delen i adressefeltet alltid bytter fane.
  const fraHash = () => {
    const f = faneFraHash();
    if (location.hash === "#spor") { aapneChat(); return; }
    const vist = document.querySelector(".faner button[aria-pressed='true']")?.dataset.fane;
    if (f && (f !== state.fane || f !== vist)) { state.fane = f; render(); window.scrollTo(0, 0); }
  };
  for (const b of document.querySelectorAll(".faner button")) b.addEventListener("click", () => { state.fane = b.dataset.fane; history.replaceState(null, "", "#" + hashFor(state.fane)); render(); });
  window.addEventListener("hashchange", fraHash);
  window.addEventListener("popstate", fraHash);
  window.addEventListener("pageshow", fraHash);
  if (faneFraHash()) state.fane = faneFraHash();
  if (location.hash === "#spor") state.chatAapen = true;
  // Fullskjerm (nr 16 i tilbakemeldingene): knappen øverst, eller tasten F utenfor skrivefelt
  const fsKnapp = document.getElementById("knapp-fullskjerm");
  const fsMulig = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
  if (!fsMulig) fsKnapp.hidden = true;
  const fsElement = () => document.fullscreenElement ?? document.webkitFullscreenElement;
  const vekslFullskjerm = () => {
    if (fsElement()) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
    else (document.documentElement.requestFullscreen ?? document.documentElement.webkitRequestFullscreen).call(document.documentElement);
  };
  fsKnapp.addEventListener("click", vekslFullskjerm);
  const fsOppdater = () => { fsKnapp.setAttribute("aria-pressed", String(!!fsElement())); fsKnapp.textContent = fsElement() ? "Avslutt fullskjerm" : "Fullskjerm"; };
  document.addEventListener("fullscreenchange", fsOppdater);
  document.addEventListener("webkitfullscreenchange", fsOppdater);
  document.addEventListener("keydown", e => {
    if (e.key !== "f" && e.key !== "F") return;
    if (e.metaKey || e.ctrlKey || e.altKey || !fsMulig) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault(); vekslFullskjerm();
  });
  document.getElementById("gaffarull").addEventListener("click", e => {
    // Tapen tar én runde før chatten åpnes (ikke ved redusert bevegelse)
    const rull = e.currentTarget;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || rull.classList.contains("snurr")) { aapneChat(); return; }
    rull.classList.add("snurr");
    setTimeout(() => { rull.classList.remove("snurr"); aapneChat(); }, 450);
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && state.spor) { lukkSpor(); return; } if (e.key === "Escape" && state.chatAapen) lukkChat(); });
  // Åpnet fra presentasjonen (MET3): vis lenke tilbake. Maja ser den ikke
  if (new URLSearchParams(location.search).get("fra") === "presentasjon") {
    const tilbake = document.getElementById("til-presentasjon");
    tilbake.hidden = false;
    // ?tilbake=slutt går rett til den siden i presentasjonen, ellers tilbake dit vi kom fra
    const til = new URLSearchParams(location.search).get("tilbake");
    if (til) tilbake.href = tilbake.href.replace(/#.*$/, "") + "#" + encodeURIComponent(til);
    else tilbake.addEventListener("click", e => { if (history.length > 1) { e.preventDefault(); history.back(); } });
  }
  visForklaringer();
  settOppSidemeny();
  render();
}

function visForklaringer() {
  document.body.classList.toggle("forklar", state.forklar);
  document.getElementById("knapp-forklar").setAttribute("aria-pressed", String(state.forklar));
}

/** Rydder i data etter innlasting: manglende felt, saler som er slettet, oppsett som salen ikke har. */
function reparer() {
  const d = state.data;
  d.sesong = { ...kopi(SESONG_2027), ...d.sesong };
  if (!Array.isArray(d.sesong.scenarioer) || !d.sesong.scenarioer.length) d.sesong.scenarioer = kopi(SCENARIOER_2027);
  if (!d.saler.length) d.saler = kopi(SALER_2027);
  for (const s of d.saler) { s.leie ??= []; s.kapasitet ??= { staa: null, sitte: null }; s.farge ??= "graa"; s.lokaleeffekt ??= 1; }
  const perKonsert = salerPerKonsert();
  const standardProgram = standardSesong().program;
  for (const k of d.program) {
    const std = standardProgram.find(x => x.nr === k.nr && x.artist === k.artist);
    if (std) { k.i2026 ??= std.i2026; k.besetning ??= std.besetning; }
    k.oppsett ??= "staa";
    k.forventetSalg ??= k.salg2026 ?? 0;
    k.pakkeAvvik ??= 0;
    let s = salAv(k.salId);
    if (!s || s.kunHelSesong) s = perKonsert[0];
    k.salId = s?.id ?? null;
    if (s && kapasitet(s, k.oppsett) === null) {
      const annet = k.oppsett === "sitte" ? "staa" : "sitte";
      if (kapasitet(s, annet) !== null) k.oppsett = annet;
    }
  }
  if (!state.data.saler.some(s => s.id === state.referanse)) state.referanse = state.data.saler[0]?.id;
}

/* ---------- Rendering ---------- */
function beregn() { const d = state.data; return beregnAlle(d.sesong, d.saler, d.program); }

function render() {
  const d = state.data;
  document.getElementById("sesongnavn").value = d.sesong.navn;
  const sc = aktivtScenario(d.sesong);
  document.getElementById("undertekst").textContent = `${d.program.length} konserter, ${d.saler.length} saler, ramme ${kr(d.sesong.ramme)}. Scenario: ${sc ? sc.navn : "egne verdier"}`;
  for (const b of document.querySelectorAll(".faner button")) b.setAttribute("aria-pressed", String(b.dataset.fane === state.fane));
  document.body.classList.toggle("fane-resultater", state.fane === "resultater");
  document.body.classList.toggle("fane-raadet", state.fane === "raadet");
  const res = beregn();
  renderStripe(res);
  const main = document.getElementById("innhold");
  main.replaceChildren();
  ({ raadet: renderRaadetFane, program: renderProgram, resultater: renderResultater, saler: renderSaler, forutsetninger: renderForutsetninger, kontroll: renderKontroll })[state.fane](main, res);
  renderSidemeny();
  oppdaterKompaktStripe();
  renderChat();
  renderSpor();
}

function statusTekst(r) {
  const s = state.data.sesong;
  if (s.ramme == null) return h("span", { class: "status svak" }, "Ingen ramme satt");
  if (r.behov <= s.ramme) return h("span", { class: "status pluss" }, `Holder rammen, ${kr(s.ramme - r.behov)} å gå på`);
  return h("span", { class: "status minus" }, `${kr(r.behov - s.ramme)} over rammen. Lån i ${r.maanederMedLaan} ${r.maanederMedLaan === 1 ? "måned" : "måneder"}, ca. ${kr(r.rentekostnad)} i rente`);
}

function renderStripe(res) {
  const el = document.getElementById("stripe");
  el.replaceChildren();
  const d = state.data;
  const s = d.sesong;
  const stor = state.fane === "resultater";
  const deler = [
    { navn: "Egen plan", merke: res.blandet ? h("span", { class: "merke varsel" }, "utenfor casen") : null, farge: "gronn", r: res.egen },
    ...d.saler.map(x => ({ navn: `Alt i ${salTittel(x)}`, farge: fargeFor(x), r: res.altI[x.id], bilde: stor && x.bilde ? mini(x) : null })),
  ];
  for (const p of deler) {
    const r = p.r;
    el.append(h("div", { class: "stripe-del", style: `--c: var(--${p.farge})` },
      h("div", { class: "navn" }, p.bilde, p.navn, p.merke),
      h("div", { class: `nv tall ${nvVist(r) < 0 ? "minus" : ""}` }, kr(nvVist(r)), stor ? h("span", { class: "nv-etikett" }, "nåverdi") : null),
      h("div", { class: "rad" }, stor ? "Trenger underveis" : "Trenger", h("b", { class: "tall" }, kr(r.behov))),
      stor ? h("div", { class: "rad" }, "Netto, udiskontert", h("b", { class: "tall" }, kr(r.netto))) : null,
      ...(stor && r.laan > 0 ? [
        h("div", { class: "rad" }, r.laanType === "fast" ? "Fast lån" : "Kassekreditt", h("b", { class: "tall minus" }, kr(r.laan))),
        h("div", { class: "rad" }, `Rente, ${pst(s.laanRente ?? 0)} p.a.`, h("b", { class: "tall minus" }, kr(r.rentekostnad))),
        h("div", { class: "rad" }, "Nåverdi etter rente", h("b", { class: "tall" }, kr(r.nvEtterRente))),
      ] : []),
      statusTekst(r)));
  }
  // Avstå er alltid et valg, så den står sist som en liten bolk
  el.append(h("div", { class: "stripe-del liten", style: "--c: var(--graa)" },
    h("div", { class: "navn" }, "Avstå"),
    h("div", { class: "nv tall" }, kr(0)),
    h("div", { class: "rad" }, "Ingen risiko, ingen inntekt")));

  // Kompakt linje som glir inn øverst når stripa er rullet bort: navn, nåverdi og om rammen holder. Avstå (alltid 0) er utelatt
  const kompakt = document.getElementById("stripe-kompakt");
  const rammeKort = r => s.ramme == null ? null : r.behov <= s.ramme
    ? h("span", { class: "k-status pluss" }, "holder rammen")
    : h("span", { class: "k-status minus" }, `${kr(r.behov - s.ramme)} over rammen`);
  kompakt.replaceChildren(
    ...deler.map(p => h("div", { class: "k-del", style: `--c: var(--${p.farge})` },
      h("span", { class: "k-navn" }, p.navn.replace(/^Alt i /, "")),
      h("b", { class: `k-nv tall ${nvVist(p.r) < 0 ? "minus" : ""}` }, kr(nvVist(p.r))),
      rammeKort(p.r))));
}

/**
 * Viser den kompakte stripa når mindre enn ca. 64 px av den store er igjen, så den dekker resten.
 * Sjekkes ved hver rulling og etter hver tegning (ikke IntersectionObserver: et hopp fra en fane uten stripe gir ingen overgang å se).
 */
function oppdaterKompaktStripe() {
  const stripe = document.getElementById("stripe");
  const r = stripe.getBoundingClientRect();
  document.body.classList.toggle("stripe-kompakt-vis", r.height > 0 && r.bottom < 64);
}

/* ---------- Sidemeny: hoppeknapper til venstre ---------- */
// Menyen bygges fra elementer i fanen med data-meny (teksten) og id. data-niva="2" gir et innrykket punkt.
// Elementene tegnes på nytt når gliderne flyttes, så menyen slår opp på id hver gang.
const FANER_MED_MENY = new Set(["resultater", "raadet", "forutsetninger", "kontroll"]);
const myk = () => (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
function renderSidemeny() {
  const nav = document.getElementById("sidemeny");
  const punkter = FANER_MED_MENY.has(state.fane) ? [...document.querySelectorAll("#innhold [data-meny][id]")] : [];
  document.body.classList.toggle("har-meny", punkter.length > 0);
  nav.hidden = !punkter.length;
  nav.replaceChildren();
  if (!punkter.length) return;
  const hopp = id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.tagName === "DETAILS" && !el.open) el.open = true;
    el.scrollIntoView({ behavior: myk(), block: "start" });
  };
  nav.append(h("ol", {},
    ...punkter.map(el => h("li", { class: el.dataset.niva === "2" ? "niva-2" : "" },
      h("button", { type: "button", "data-til": el.id, onclick: () => hopp(el.id) }, el.dataset.meny))),
    h("li", { class: "til-toppen" }, h("button", { type: "button", onclick: () => window.scrollTo({ top: 0, behavior: myk() }) }, "↑ Til toppen"))));
  markerSidemeny();
}

/** Markerer delen du er i: den siste som har passert øvre kant, eller den siste når siden er rullet til bunnen. */
function markerSidemeny() {
  const knapper = [...document.querySelectorAll("#sidemeny [data-til]")];
  if (!knapper.length) return;
  const kant = (parseFloat(getComputedStyle(document.body).getPropertyValue("--meny-topp")) || 72) + 60;
  let aktiv = knapper[0];
  for (const k of knapper) {
    const el = document.getElementById(k.dataset.til);
    if (el && el.getBoundingClientRect().top <= kant) aktiv = k;
  }
  if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) aktiv = knapper[knapper.length - 1];
  for (const k of knapper) {
    if (k === aktiv) k.setAttribute("aria-current", "true"); else k.removeAttribute("aria-current");
  }
}

function settOppSidemeny() {
  let venter = false;
  window.addEventListener("scroll", () => {
    if (venter) return;
    venter = true;
    requestAnimationFrame(() => { venter = false; oppdaterKompaktStripe(); markerSidemeny(); });
  }, { passive: true });
  window.addEventListener("resize", () => { oppdaterKompaktStripe(); markerSidemeny(); });
}

/* ---------- Rådet ---------- */
// Rådet på Majas språk: anbefaling med vilkår, hvorfor, to tall forklart uten fagord, når rådet snur,
// artisten bestemmer salen, og der vi går utenfor casen. Alle tall kommer fra motoren (raadet i motor.js).
const pst1 = v => (Math.round(v * 1000) / 10).toLocaleString("nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " %";
const navnMedKort = v => (v.type === "sal" && v.kort ? `${v.navn} (${v.kort})` : v.type === "avstaa" ? "å avstå" : v.navn);
/** Går til en fane. Med anker rulles det til den delen av fanen (for eksempel «finjuster» i Resultater). */
function gaaTil(fane, anker) {
  state.fane = fane; history.replaceState(null, "", "#" + hashFor(fane)); render();
  const mal = anker ? document.getElementById(anker) : null;
  if (mal) mal.scrollIntoView({ block: "start" }); else window.scrollTo(0, 0);
}

/** Leievilkårene i én linje, på vanlig språk. */
function leieType(sal) {
  const deler = [];
  let fast = 0;
  for (const b of sal.leie ?? []) {
    if (b.type === "perKonsert") deler.push(`fast leie, ${kr(b.belop)} per konsert`);
    else if (b.type === "andel") deler.push(`leien følger salget, ${pst(b.andel)} av oppgjøret, minst ${kr(b.minimum ?? 0)}`);
    else if (b.type === "engang") fast += b.belop;
    else if (b.type === "sesong") fast += b.belop;
  }
  if (fast) deler.push(`fast sesongleie, ${kr(fast)} i alt`);
  const t = deler.join(", ");
  return t ? t[0].toUpperCase() + t.slice(1) : "";
}

/** Utfellbar bolk på hjemskjermen. Hvilke som er åpne huskes mellom tegningene. */
function trekk(id, tittel, under, ...innhold) {
  return h("details", { class: "trekk", id: `trekk-${id}`, "data-meny": tittel, "data-niva": "2", open: state.aapneTrekk.has(id), ontoggle: e => { if (e.target.open) state.aapneTrekk.add(id); else state.aapneTrekk.delete(id); } },
    h("summary", {}, h("span", { class: "trekk-tittel" }, tittel), under ? h("span", { class: "trekk-under" }, under) : null),
    h("div", { class: "trekk-innhold" }, ...innhold));
}

const klem = v => Math.max(0, Math.min(1, v));
/** En liten måler under et nøkkeltall: fyll for verdien nå, rød sone der det går galt, strek for en grense. */
function maaler({ tittel, stort, minus, under, fyll, fyll2, sone, strek, farge }) {
  const skala = fyll == null ? null : h("div", { class: "maaler-skala", "aria-hidden": "true" },
    fyll2 != null ? h("span", { class: "maaler-fyll svak-fyll", style: `width: ${klem(fyll2) * 100}%` }) : null,
    h("span", { class: "maaler-fyll", style: `width: ${klem(fyll) * 100}%` }),
    sone ? h("span", { class: "maaler-sone", style: `left: ${klem(sone[0]) * 100}%; width: ${(klem(sone[1]) - klem(sone[0])) * 100}%` }) : null,
    strek != null ? h("span", { class: "maaler-strek", style: `left: ${klem(strek) * 100}%` }) : null);
  return h("div", { class: "maaler", style: `--c: var(--${farge ?? "graa"})` },
    h("h3", {}, tittel), h("div", { class: `maaler-tall tall${minus ? " minus" : ""}` }, stort), skala, h("p", { class: "maaler-under" }, ...[under].flat()));
}

function renderRaadetFane(main, res) {
  const d = state.data;
  const s = d.sesong;
  const R = raadet(s, d.saler, d.program);
  const v = R.valg;
  const sc = aktivtScenario(s);
  const ramme = s.ramme;
  const faktor = s.etterspoerselsfaktor ?? 1;
  // Testen for lav etterspørsel står fast på 80 % av 2026 (notatet, arbeidsboka D14). Står salget nå på 80 % eller
  // lavere, er testen salget nå, og tallene for den vises ikke to ganger
  const lavLik = Math.abs(R.lavFaktor - faktor) < 1e-9;
  const vedLav = `ved lav etterspørsel (${pst(R.lavFaktor)} av 2026)`;
  const mnd = t => (t === 0 ? "før januar" : `i ${(s.maanedsnavn?.[t] ?? `måned ${t}`).toLowerCase()}`);
  const salV = v.type === "sal" ? salAv(v.id) : null;
  const alt = R.alle.filter(x => x.type !== "avstaa");
  const hoyest = alt.reduce((a, b) => (nvVist(b) > nvVist(a) ? b : a), alt[0]); // det regel 3 velger: høyest verdi uansett ramme
  const avstaar = v.type === "avstaa";
  // Ved avstå forklares tallene med den som gir mest av dem som holder rammen nå, ellers den som gir mest
  const x = avstaar ? (alt.filter(a => a.holderNaa).reduce((a, b) => (!a || b.nv > a.nv ? b : a), null) ?? hoyest) : v;

  /* 2 Anbefalingen med vilkår (bygges her, vises under scenariovelgeren) */
  const vilkaar = [];
  const spor = [];
  let tittel, under;
  if (avstaar) {
    tittel = "Ikke signer på disse vilkårene";
    under = alt.every(a => a.nv <= 0) ? "Alle salene gir tap med forutsetningene nå. Det som kan snu det:"
      : `Ingen av salene holder rammen på ${kr(ramme)} ${lavLik ? "med salget nå" : `både med salget nå og ${vedLav}`}. Det som kan snu det:`;
    if (R.snu.ramme?.status === "grense") vilkaar.push(`Skaff ${kr(R.snu.ramme.verdi)} i startfinansiering. Da holder ${navnMedKort(R.snu.ramme.til)} rammen${lavLik ? "" : ` også ${vedLav}`}.`);
    vilkaar.push("Be Rigg & Ro om en lavere pakkepris før dere signerer.");
    vilkaar.push("Be utleierne om å flytte leie til senere i sesongen, eller om leie som følger salget.");
  } else {
    tittel = v.type === "egen" ? "Velg egen plan" : `Velg ${navnMedKort(v)}`;
    under = "men signer først når tre ting er på plass:";
    vilkaar.push(ramme == null
      ? `Startfinansieringen er avklart. Dere har ikke satt noen ramme, og ${v.navn} trenger ${kr(v.behov)} underveis${lavLik ? "" : `, ${kr(v.behovLav)} ${vedLav}`}.`
      : `Startfinansieringen på ${kr(ramme)} er bekreftet, gjerne med en buffer. ${v.navn} trenger ${kr(v.behov)} med salget nå${lavLik ? "" : ` og ${kr(v.behovLav)} ${vedLav}`}.`);
    const pl = R.grense?.pakkeLav;
    vilkaar.push(pl?.status === "grense"
      ? `Rigg & Ro bekrefter pakkeprisen på ${kr(s.pakke)} per konsert. ${lavLik ? "Med salget nå" : `Ved lav etterspørsel (${pst(R.lavFaktor)} av 2026)`} holder ${v.navn} rammen bare så lenge pakken koster under ${kr(pl.verdi)}.`
      : `Rigg & Ro bekrefter pakkeprisen på ${kr(s.pakke)} per konsert.`);
    if (v.type === "egen") vilkaar.push("Utleierne godtar enkeltkonserter. Casen sier at avtalene gjelder hele programmet, så det må avtales før signering.");
    else vilkaar.push(`${v.navn} bekrefter at ${tall(kapasitet(salV, "staa") ?? kapasitet(salV, "sitte"))} plasser er salgbare i oppsettet dere skal bruke.`);
  }
  if (ramme != null && hoyest && hoyest.id !== v.id && hoyest.type === "sal" && !hoyest.holderNaa && hoyest.leieFoerStart > 0)
    spor.push(`${hoyest.navn}: kan noe av de ${kr(hoyest.leieFoerStart)} i leie som forfaller før januar, betales senere? ${hoyest.navn} gir mest, men trenger ${kr(hoyest.behov - ramme)} mer enn rammen.`);
  if (!barTilSceneskift(s) && salV) spor.push(`${salV.navn}: får Sceneskift en del av barsalget? Casen regner ingen barinntekt (se «Der vi går utenfor casen»).`);

  /* 1 Scenario og spørsmål øverst, så velgeren står stille når rådet under endrer lengde. Rådet regnes på nytt med en gang */
  main.append(h("section", { class: "kontrollrad", "aria-label": "Scenario" },
    scenarioChips(s),
    h("div", { class: "kontroll-hoyre" },
      h("button", { type: "button", class: "stille", onclick: () => gaaTil("resultater", "finjuster") }, "Finjuster i Resultater"),
      h("button", { type: "button", class: "primaer", onclick: () => aapneChat() }, "Spør om rådet"))));
  const kildeLenke = salV?.kilde ? h("div", { class: "kilde" }, "Bilde: ", h("a", { href: salV.kilde, target: "_blank", rel: "noopener" }, salV.kilde.replace(/^https?:\/\//, ""))) : null;
  main.append(h("section", { class: "seksjon anbefaling", id: "anb-raad", "data-meny": "Rådet", style: `--c: var(--${v.farge ?? "graa"})` },
    h("div", { class: "anb-tekst" },
      h("p", { class: "anb-over" }, "Vårt råd til Maja"),
      h("h2", { class: "anb-tittel" }, tittel, v.type === "egen" ? h("span", { class: "merke varsel" }, "utenfor casen") : null),
      h("p", { class: "anb-under" }, under),
      h("ol", { class: "vilkaar" }, ...vilkaar.map(t => h("li", {}, t))),
      avstaar ? h("p", { class: "anb-ellers" }, "Å avstå koster ingenting nå, fordi planleggingen er betalt uansett.")
              : h("p", { class: "anb-ellers" }, "Blir de ikke oppfylt, bør du forsøke å reforhandle før du signerer, eller avstå. Å avstå koster ingenting nå, fordi planleggingen er betalt uansett."),
      spor.length ? h("div", { class: "anb-spor" }, h("h3", {}, "Verdt å spørre om"), h("ul", {}, ...spor.map(t => h("li", {}, t)))) : null),
    salV?.bilde ? h("div", { class: "anb-bilde" }, h("img", { src: salV.bilde, alt: `Bilde av ${salV.navn}` }), kildeLenke) : null));

  const varsler = [utvidelserMerknad(), lokaleeffektMerknad(),
    res.blandet ? h("p", { class: "varsel" }, h("span", { class: "merke varsel" }, "utenfor casen"), " Programmet blander saler. Casen sier at avtalene gjelder hele programmet, så egen plan er et forslag Maja kan ta opp, ikke et tilbud som finnes.") : null].filter(Boolean);
  main.append(h("div", { class: "gjelder" },
    h("p", { class: "naa-linje svak" }, "Gjelder ", h("b", {}, sc ? sc.navn.toLowerCase() : "egne verdier"), ": ",
      h("b", { class: "tall" }, `${pst(faktor)} av salget i 2026`), " og ", h("b", { class: "tall" }, `${kr(s.pakke)} per konsert`), ". ",
      "Regelen, som i notatet: høyest verdi blant valgene som holder rammen både med salget nå og ved lav etterspørsel, 80 % av 2026 (som Lav etterspørsel i arbeidsboka).",
      faktor < LAVERE_SALG ? " Salget nå er lavere enn det, så testen er salget nå." : ""),
    ...varsler));

  /* 3 Nøkkeltallene for rådet, hver med en liten måler */
  const fl = x?.farge ?? "graa";
  const kortNavn = a => a.kort ?? a.navn;
  const fliser = [];
  if (x) {
    const maks = Math.max(...alt.map(a => nvVist(a)), 1);
    fliser.push(maaler({ tittel: avstaar ? `Verdi for Sceneskift, ${x.navn}` : "Verdi for Sceneskift", stort: kr(x.nv), minus: x.nv < 0, farge: fl,
      fyll: Math.max(0, x.nv) / maks, strek: hoyest && hoyest.id !== x.id ? Math.max(0, nvVist(hoyest)) / maks : null,
      under: [lavLik ? "" : `${kr(x.nvLav)} ${vedLav}.`,
        hoyest && hoyest.id !== x.id ? ` ${kortNavn(hoyest)} gir mest (streken), ${kr(nvVist(hoyest))}, men holder ikke rammen${hoyest.holderNaa ? ` ${vedLav}` : ""}.` : ""] }));
    if (ramme != null) {
      const topp = Math.max(ramme, x.behovLav, x.behov) * 1.08;
      const over = x.behov > ramme;
      fliser.push(maaler({ tittel: "Må ha klart", stort: kr(x.behov), minus: over, farge: fl,
        fyll: x.behov / topp, fyll2: x.behovLav / topp, strek: ramme / topp, sone: [ramme / topp, 1],
        under: [over ? h("span", { class: "minus" }, `${kr(x.behov - ramme)} over rammen på ${kr(ramme)}.`) : `${kr(ramme - x.behov)} å gå på under rammen på ${kr(ramme)} (streken).`,
          lavLik ? "" : ` ${kr(x.behovLav)} ${vedLav} (lys del).`] }));
    }
  }
  if (!avstaar && R.grense) {
    const g = R.grense;
    const nvg = g.nvNegativUnder, rg = g.overRammenUnder, pl = g.pakkeLav;
    if (nvg.status === "grense") {
      const topp = Math.max(1.2, faktor * 1.1);
      fliser.push(maaler({ tittel: "Salget kan falle til", stort: pst1(nvg.verdi), farge: fl, minus: nvg.verdi > faktor,
        fyll: faktor / topp, sone: [0, nvg.verdi / topp], strek: rg.status === "grense" && ramme != null ? rg.verdi / topp : null,
        under: [`av salget i 2026 før sesongen gir tap (rødt). Nå: ${pst(faktor)}.`,
          rg.status === "grense" && ramme != null ? ` Pengene strekker ikke til under ${pst1(rg.verdi)} (streken).` : ""] }));
    }
    if (pl?.status === "grense") {
      const topp = Math.max(pl.verdi, s.pakke) * 1.15;
      fliser.push(maaler({ tittel: "Pakkeprisen må holde seg under", stort: kr(pl.verdi), farge: fl, minus: s.pakke > pl.verdi,
        fyll: s.pakke / topp, strek: pl.verdi / topp, sone: [pl.verdi / topp, 1],
        under: `så holder ${v.navn} rammen ${lavLik ? "med salget nå" : `også ${vedLav}`}. Nå: ${kr(s.pakke)} per konsert.` }));
    }
  } else if (avstaar && R.snu.ramme?.status === "grense") {
    fliser.push(maaler({ tittel: "Startfinansiering som snur rådet", stort: kr(R.snu.ramme.verdi), farge: R.snu.ramme.til?.farge,
      under: `Da blir ${navnMedKort(R.snu.ramme.til)} rådet. Rammen nå er ${kr(ramme)}.` }));
  }
  if (fliser.length) main.append(h("section", { class: "maalere", id: "anb-tall", "data-meny": "Nøkkeltall", "aria-label": "Nøkkeltall for rådet" }, ...fliser));

  /* 4 Kontoen måned for måned, og alle valgene ved siden av */
  const flate = h("div", { class: "oversikt", id: "anb-konto", "data-meny": "Kontoen og valgene" });
  if (x) {
    const figur = svg("Kontoen ved slutten av hver måned");
    const serier = [{ navn: x.kort ?? x.navn, farge: x.farge ?? "graa", verdier: x.saldo ?? [], bred: true }];
    const annen = hoyest && hoyest.id !== x.id && hoyest.saldo ? hoyest : null;
    if (annen) serier.push({ navn: annen.kort ?? annen.navn, farge: annen.farge ?? "graa", verdier: annen.saldo });
    flate.append(h("div", { class: "figur raad-figur" }, h("h3", {}, "Kontoen ved slutten av hver måned"),
      h("div", { class: "forklaring" }, ...serier.map(sr => h("span", { style: `--c: var(--${sr.farge})` }, sr.navn === serier[0].navn ? x.navn : `${annen.navn}, gir mest`))),
      figur,
      h("p", { class: "liten svak" }, `Det laveste punktet er det dere må ha klart: ${kr(x.behov)} ${mnd(x.bunnTid)}. Den stiplede streken er rammen.`)));
    tegnSaldo(figur, serier, (x.saldo ?? []).map((_, t) => MAANEDER[t] ?? `M${t}`), ramme);
  }
  const radFor = a => {
    const sal = a.type === "sal" ? salAv(a.id) : null;
    const linjer = [];
    if (ramme != null) {
      if (!a.holderNaa) linjer.push(h("span", { class: "minus" }, `Trenger ${kr(a.behov - ramme)} mer enn rammen.`));
      else if (!a.holderLav) linjer.push(h("span", {}, `Holder rammen nå, men ikke ${vedLav} (trenger da ${kr(a.behovLav)}).`));
      else linjer.push(h("span", { class: "pluss" }, lavLik ? "Holder rammen." : `Holder rammen, også ${vedLav}.`));
    }
    if (a.leieFoerStart > 0) linjer.push(h("span", {}, `${kr(a.leieFoerStart)} i leie forfaller før første konsert.`));
    if (a.fulleKonserter) linjer.push(h("span", {}, `Full på ${a.fulleKonserter} ${a.fulleKonserter === 1 ? "konsert" : "konserter"}, ${tall(a.tapteBilletter)} billetter går tapt.`));
    if (!lavLik && a.nvLav < 0) linjer.push(h("span", {}, `Taper penger ${vedLav}.`));
    return h("li", { class: `valg-rad${a.id === v.id ? " valgt" : ""}`, style: `--c: var(--${a.farge ?? "graa"})` },
      h("div", { class: "valg-navn" }, sal ? mini(sal) : h("span", { class: "prikk" }), h("span", {}, sal ? salTittel(sal) : a.navn),
        a.type === "egen" ? h("span", { class: "merke varsel" }, "utenfor casen") : null,
        a.id === v.id ? h("span", { class: "merke raad-merke" }, "vårt råd") : null),
      h("div", { class: "valg-tall" },
        h("span", {}, h("b", { class: `tall${nvVist(a) < 0 ? " minus" : ""}` }, kr(nvVist(a))), h("small", {}, "verdi")),
        h("span", {}, h("b", { class: `tall${ramme != null && a.behov > ramme ? " minus" : ""}` }, kr(a.behov)), h("small", {}, "må ha klart"))),
      sal ? h("p", { class: "valg-leie" }, leieType(sal)) : null,
      h("p", { class: "valg-linjer" }, ...linjer.flatMap((l, i) => (i ? [" ", l] : [l]))));
  };
  flate.append(h("div", { class: "valgliste" },
    h("h3", {}, avstaar ? "Hvorfor ingen av salene" : `Hvorfor ${v.type === "sal" ? v.navn : "egen plan"}`),
    h("ol", {}, ...alt.map(radFor),
      h("li", { class: `valg-rad avstaa${avstaar ? " valgt" : ""}`, style: "--c: var(--graa)" },
        h("div", { class: "valg-navn" }, h("span", { class: "prikk" }), h("span", {}, "Avstå"), avstaar ? h("span", { class: "merke raad-merke" }, "vårt råd") : null),
        h("div", { class: "valg-tall" }, h("span", {}, h("b", { class: "tall" }, kr(0)), h("small", {}, "verdi"))),
        h("p", { class: "valg-linjer" }, "Ingen risiko, ingen konserter. Planleggingen er betalt uansett.")))));
  main.append(flate);

  /* 5 Mer om rådet: utfellbart, så hjemskjermen holder seg kort */
  const mer = h("div", { class: "trekk-liste" });

  // Hva tallene betyr: verdien og «må ha klart» uten fagord
  if (x) {
    const T = (x.saldo?.length ?? 1) - 1;
    const forklarKort = (tittel2, stort, etikett, fagord, ...tekst) => h("div", { class: "forklar-kort" },
      h("h3", {}, tittel2), h("div", { class: `stor tall ${stort < 0 ? "minus" : ""}` }, kr(stort)), h("div", { class: "stor-etikett" }, etikett),
      ...tekst.map(t => h("p", {}, t)), h("p", { class: "liten svak" }, fagord));
    mer.append(trekk("tall", "Hva tallene betyr", "Hva verdien og «må ha klart» betyr",
      h("div", { class: "forklar-rad" },
        forklarKort("Hva sesongen er verdt", x.nv, `${x.navn}, i dagens kroner`, "I Resultater og arbeidsboka heter dette nåverdi.",
          `Alt som kommer inn minus alt som går ut, fra nå til det siste oppgjøret ${mnd(T)}. For ${x.navn} er det ${kr(x.netto)} mer inn enn ut.`,
          `En krone som kommer i juli er litt mindre verdt enn en krone i dag, fordi kronen i dag kunne stått i banken og gitt ${pst(s.rente ?? 0)} i året. Regnet om til dagens kroner er sesongen verdt ${kr(x.nv)}.`,
          "Er tallet under null, taper Sceneskift penger på sesongen. Da er det bedre å la være."),
        forklarKort("Hvor mye dere må ha klart", x.behov, `${x.navn}, det laveste kontoen kommer`, "I Resultater og arbeidsboka heter dette finansieringsbehov.",
          "Dere betaler før billettpengene kommer. Halve pakken går ut måneden før konserten, mens billettselskapet betaler måneden etter. Derfor går kontoen i minus i starten av våren.",
          `Det laveste punktet er det dere må ha klart: ${kr(x.behov)} ${mnd(x.bunnTid)}.${ramme != null ? ` Rammen er ${kr(ramme)}.` : ""}`,
          "Tallene gjelder ved slutten av hver måned. Inne i måneden kan kontoen ligge lavere, så ha en buffer."))));
  }

  // Når snur rådet
  if (!avstaar && R.grense) {
    const g = R.grense;
    const snuKort = (stort, tittel2, tekst, minus) => h("div", { class: "kort snu-kort", style: `--c: var(--${v.farge ?? "graa"})` },
      h("h3", {}, tittel2), h("div", { class: `stor ${minus ? "minus" : ""}` }, stort), h("p", { class: "liten" }, tekst));
    const kortene = [];
    const nvg = g.nvNegativUnder;
    if (nvg.status === "grense") kortene.push(snuKort(pst1(nvg.verdi), "Salget der sesongen gir tap",
      nvg.billetter >= 0 ? `Selger dere mindre enn dette av salget i 2026, taper ${v.navn} penger. Det er ${tall(nvg.billetter)} færre billetter enn ${faktor === 1 ? "i 2026" : "nå"}, over hele våren.`
                         : `Salget nå er allerede under grensen. ${v.navn} taper penger.`, nvg.billetter < 0));
    const rg = g.overRammenUnder;
    if (ramme != null && rg.status === "grense") kortene.push(snuKort(pst1(rg.verdi), "Salget der pengene ikke strekker til",
      `Under dette trenger ${v.navn} mer enn ${kr(ramme)}. Det er ${tall(Math.max(0, rg.billetter))} færre billetter enn ${faktor === 1 ? "i 2026" : "nå"}.`));
    const pl = g.pakkeLav;
    if (pl?.status === "grense") kortene.push(snuKort(kr(pl.verdi), "Pakkeprisen der rammen ryker",
      `${lavLik ? "Med salget nå" : `Ved lav etterspørsel (${pst(R.lavFaktor)} av 2026)`} holder ${v.navn} rammen bare med pakke under dette.${g.pakkeOverRammen.status === "grense" ? ` Med salget nå er grensen ${kr(g.pakkeOverRammen.verdi)}.` : ""}`, pl.verdi < s.pakke));
    if (R.snu.ramme?.status === "grense") kortene.push(snuKort(kr(R.snu.ramme.verdi), "Startfinansieringen som gir et annet råd",
      `Kan dere skaffe så mye, blir ${navnMedKort(R.snu.ramme.til)} rådet. Den gir mer, og holder da rammen ${lavLik ? "med salget nå" : `også ${vedLav}`}.`));
    mer.append(trekk("snu", "Når snur rådet", R.snu.ramme?.status === "grense" ? `Blant annet med ${kr(R.snu.ramme.verdi)} i startfinansiering` : "Grensene for salget og pakkeprisen",
      h("p", { class: "ingress" }, `Det er salget og pakkeprisen som avgjør. Grensene under gjelder ${v.navn}, med de andre forutsetningene som nå. Salget er målt mot salget i 2026, konsert for konsert.`),
      h("div", { class: "kort-rad" }, ...kortene),
      h("p", { style: "margin-top: 12px" }, h("button", { type: "button", class: "stille", onclick: () => gaaTil("resultater") }, "Grensene for alle salene og alle scenarioene står i Resultater"))));
  }

  // Artisten bestemmer salen (praksisvinkelen)
  const bb = besteBlanding(s, d.saler, d.program);
  const lokaler = [...new Set(d.program.map(k => k.i2026?.lokale).filter(Boolean))];
  let i2026 = "";
  if (lokaler.length === 2) {
    const [l1, l2] = lokaler.map(l => ({ navn: l, ks: d.program.filter(k => k.i2026?.lokale === l && k.salg2026 != null) }));
    const maks = l => Math.max(...l.ks.map(k => k.salg2026)), min = l => Math.min(...l.ks.map(k => k.salg2026));
    const [liten, stor] = maks(l1) < min(l2) ? [l1, l2] : maks(l2) < min(l1) ? [l2, l1] : [null, null];
    const ord = n => ["null", "én", "to", "tre", "fire", "fem", "seks", "sju", "åtte", "ni", "ti", "elleve", "tolv"][n] ?? String(n);
    if (liten) i2026 = ` I 2026 gikk de ${ord(liten.ks.length)} minste konsertene i ${liten.navn} og de ${ord(stor.ks.length)} største i ${stor.navn}.`;
  }
  const artist = [h("p", { class: "ingress" }, `I casen går alle konsertene i samme sal, og Maja regner med samme salg som i fjor uansett sal. I praksis er det artisten dere booker, og hva dere booker dem til, som avgjør hvor mange som kjøper billett. En solist på en sittende låtskriverkveld og et band på en stående klubbkveld trenger ikke samme rom. Salget avgjør så hvilken sal som lønner seg.${i2026}`)];
  if (bb) {
    const ref = v.type === "sal" ? v : alt.filter(a => a.type === "sal" && a.holderNaa).reduce((a, b) => (!a || b.nv > a.nv ? b : a), null);
    const perSal = [...new Set(bb.valg.map(y => y.salId))].map(id => ({ sal: salAv(id), ks: d.program.filter((k, i) => bb.valg[i].salId === id) }));
    // Når fast leie per konsert slår leie som følger salget: der leien i den ene salen blir lik den faste i den andre
    let skille = null;
    const fastSal = perSal.map(p => p.sal).find(sl => sl?.leie?.length === 1 && sl.leie[0].type === "perKonsert");
    const andelSal = perSal.map(p => p.sal).find(sl => sl?.leie?.length === 1 && sl.leie[0].type === "andel");
    if (fastSal && andelSal) {
      const F = fastSal.leie[0].belop, a = andelSal.leie[0], netto = s.billettpris - s.gebyr;
      if ((a.minimum ?? 0) < F && a.andel > 0) skille = `Fast leie i ${fastSal.navn} (${kr(F)}) er billigere enn ${pst(a.andel)} av oppgjøret i ${andelSal.navn} når en konsert selger mer enn ${tall(Math.floor(F / (a.andel * netto)))} billetter. Men ${fastSal.navn} har bare ${tall(Math.max(kapasitet(fastSal, "staa") ?? 0, kapasitet(fastSal, "sitte") ?? 0))} plasser, så den passer for konsertene i midten.`;
    }
    const liste = a => (a.length > 1 ? `${a.slice(0, -1).join(", ")} og ${a[a.length - 1]}` : a.join(""));
    artist.push(
      h("div", { class: "blanding" }, ...d.program.map((k, i) => { const sl = salAv(bb.valg[i].salId); return h("div", { class: "blanding-konsert", style: `--c: var(--${fargeFor(sl)})`, title: `${k.artist}: ${tall((k.forventetSalg ?? 0) * faktor)} forventet` },
        h("span", { class: "blanding-nr" }, String(k.nr)), h("span", { class: "blanding-sal" }, sl?.kort ?? sl?.navn), h("span", { class: "blanding-artist" }, k.artist),
        h("span", { class: "blanding-salg tall" }, `${tall((k.forventetSalg ?? 0) * faktor)} solgt`)); })),
      h("p", { class: "blanding-tekst" }, ...perSal.map((p, j) => [j ? " " : "", h("b", {}, p.sal?.navn), ` passer best for konsert ${liste(p.ks.map(k => k.nr))}.`]), skille ? ` ${skille}` : ""),
      h("p", { class: "blanding-tekst" }, `Den beste blandingen gir `, h("b", { class: "tall" }, kr(bb.nv)), ` i verdi og trenger `, h("b", { class: "tall" }, kr(bb.behov)),
        ref ? [`, mot `, h("b", { class: "tall" }, kr(ref.nv)), ` og `, h("b", { class: "tall" }, kr(ref.behov)), ` for alt i ${ref.navn}.`] : ".",
        bb.holderRammen ? "" : " Den holder ikke rammen."),
      h("p", { class: "varsel", style: "margin-top: 12px" }, h("span", { class: "merke varsel" }, "utenfor casen"), " Det krever at utleierne godtar enkeltkonserter. Casen sier at avtalene gjelder hele programmet, så dette er noe Maja kan spørre om, ikke et tilbud som finnes. Programmet viser forslaget per konsert, og knappen «Beste blanding» legger det inn."));
  }
  mer.append(trekk("artist", "Artisten bestemmer salen", bb ? `Beste blanding gir ${kr(bb.nv)} i verdi` : "Praksisvinkelen", ...artist));

  // Der vi går utenfor casen
  const tallInput = (felt, opt = {}) => h("input", { type: "number", min: 0, step: opt.step ?? 10, value: opt.pst ? Math.round((s[felt] ?? 0) * 1000) / 10 : (s[felt] ?? 0), "aria-label": opt.navn,
    onchange: e => { const verdi = Math.max(0, Number(e.target.value) || 0); s[felt] = opt.pst ? verdi / 100 : verdi; oppdater(); } });
  const nullKnapp = (...felt) => (felt.some(f => s[f]) ? h("button", { type: "button", class: "stille liten", onclick: () => { for (const f of felt) s[f] = 0; oppdater(); } }, "tilbake til 0") : null);
  const merkeHvis = b => (b ? h("span", { class: "merke varsel" }, "utenfor casen") : null);
  const rader = [];
  // Bar
  const barTekst = [];
  if (!avstaar) barTekst.push(`Hver 10 kr per gjest til Sceneskift gir ${v.navn} ${kr(R.barPer10)} mer i verdi.`);
  if (R.snu.bar.status === "grense") barTekst.push(`Fra ${kr(R.snu.bar.verdi)} mer per gjest blir ${navnMedKort(R.snu.bar.til)} rådet.`);
  else {
    barTekst.push("Ingen barinntekt snur rådet.");
    if (hoyest && hoyest.id !== v.id && ramme != null && hoyest.saldo && -hoyest.saldo[1] > ramme) barTekst.push(`${hoyest.navn} er over rammen allerede i januar, før det første oppgjøret kommer.`);
  }
  rader.push(["Barinntekt", `${kr(0)}`, h("div", { class: "utenfor-felt" },
    h("label", {}, tallInput("barPerGjest", { navn: "Bar: omsetning per gjest" }), " kr per gjest"),
    h("label", {}, tallInput("barAndel", { navn: "Bar: Sceneskifts andel", pst: true, step: 5 }), " % til Sceneskift"),
    merkeHvis(barTilSceneskift(s)), nullKnapp("barPerGjest", "barAndel")), barTekst.join(" ")]);
  // Uforutsett
  const u = R.snu.uforutsett;
  rader.push(["Uforutsette kostnader", `${kr(0)}`, h("div", { class: "utenfor-felt" },
    h("label", {}, tallInput("uforutsett", { navn: "Uforutsette kostnader per konsert", step: 500 }), " kr per konsert"), merkeHvis(s.uforutsett), nullKnapp("uforutsett")),
    `Rigg & Ro bærer det pakken dekker. Dette er det som faller utenfor, for eksempel skade eller ekstra vakthold.${u.status === "grense" ? ` ${avstaar ? "Rådet" : v.navn} tåler ${kr(Math.floor(u.verdi))} mer per konsert før rådet blir ${navnMedKort(u.til)}.` : ""}`]);
  // Ekstra markedsføring (Petter, nr 5 i tilbakemeldingene): høy etterspørsel kommer sjelden uten tiltak
  const mfDiff = (() => {
    if (avstaar) return null;
    const hd = handlinger(s, d.saler, d.program).find(a => a.id === v.id);
    if (!hd) return null;
    const med = hd.hent({ ...s, markedsforing: (s.markedsforing ?? 0) + 10000 });
    return nvVist(hd.hent(s)) - nvVist(med);
  })();
  rader.push(["Ekstra markedsføring", `${kr(0)}`, h("div", { class: "utenfor-felt" },
    h("label", {}, tallInput("markedsforing", { navn: "Ekstra markedsføring for sesongen", step: 1000 }), " kr for sesongen"), merkeHvis(s.markedsforing), nullKnapp("markedsforing")),
    `Høy etterspørsel kommer sjelden av seg selv. Beløpet fordeles likt på konsertene og betales måneden før.${mfDiff != null ? ` Hver 10 000 kr gir ${v.navn} ${kr(mfDiff)} lavere verdi.` : ""} Bruk det sammen med scenarioet Høy etterspørsel.`]);
  // Pakke per konsert
  const medAvvik = d.program.filter(k => k.pakkeAvvik).length;
  rader.push(["Pakkepris per konsert", `${kr(s.pakke)} på alle`, h("div", { class: "utenfor-felt" }, medAvvik ? [`${medAvvik} ${medAvvik === 1 ? "konsert har" : "konserter har"} egen pris `, merkeHvis(true)] : "Lik på alle",
    h("button", { type: "button", class: "stille liten", onclick: () => gaaTil("program") }, "endre i Programmet")),
    "Artisthonoraret varierer i virkeligheten. Et større navn koster mer og selger mer, og kan flytte konserten til en annen sal."]);
  // Blanding
  rader.push(["Sal per konsert", "Én sal for hele programmet", h("div", { class: "utenfor-felt" }, res.blandet ? [`Egen plan blander ${res.egen.salerIBruk.map(id => salAv(id)?.kort ?? id).join(" og ")} `, merkeHvis(true)] : "Én sal"),
    bb ? `Beste blanding gir ${kr(bb.nv)} i verdi. Krever at utleierne godtar enkeltkonserter.` : ""]);
  // Lokaleeffekt
  const endretLokal = d.saler.filter(sl => (sl.lokaleeffekt ?? 1) !== 1);
  const mot = v.type === "sal" ? alt.filter(a => a.type === "sal" && a.id !== v.id && a.holderNaa).reduce((a, b) => (!a || b.nv > a.nv ? b : a), null) : null;
  const lg = mot ? lokaleeffektGrense(s, d.saler, d.program, v.id, mot.id) : null;
  rader.push(["Lokalet påvirker salget", "100 %, Majas premiss", h("div", { class: "utenfor-felt" }, endretLokal.length ? [endretLokal.map(sl => `${sl.kort ?? sl.navn} ${pst(sl.lokaleeffekt)}`).join(", "), " ", merkeHvis(true)] : "100 % i alle",
    h("button", { type: "button", class: "stille liten", onclick: () => gaaTil("saler") }, "endre under Saler")),
    lg?.status === "grense" ? `Et kjent eller stort lokale kan selge bedre. ${v.navn} er bedre enn ${mot.navn} så lenge den får minst ${pst1(lg.verdi)} av publikummet, når ${mot.navn} får alt.` : "Et kjent eller stort lokale kan selge bedre. Gruppas følsomhet, ikke en del av casen."]);
  // Sitteplasser
  const antatt = d.saler.filter(sl => sl.sitteAntatt && kapasitet(sl, "sitte") !== null);
  if (antatt.length) rader.push(["Sitteplasser", "Ikke oppgitt i tilbudene", h("div", { class: "utenfor-felt" }, `${antatt.map(sl => `${sl.kort ?? sl.navn} ${kapasitet(sl, "sitte")}`).join(", ")}, antatt`),
    "Betyr bare noe for konserter som settes sittende i Programmet."]);
  // Lån over rammen
  if (ramme != null && hoyest && !hoyest.holderNaa && hoyest.type === "sal") {
    const rh = res.altI[hoyest.id];
    rader.push(["Lån ut over rammen", "Ikke med, rammen er et krav", h("div", { class: "utenfor-felt" }, `${s.laanType === "fast" ? "Fast lån" : "Kassekreditt"}, ${pst(s.laanRente ?? 0)} rente per år, vår antakelse`,
      h("button", { type: "button", class: "stille liten", onclick: () => gaaTil("resultater", "laan") }, "lånemodulen i Resultater")),
      `${hoyest.navn} kan gjennomføres med et lån på ${kr(rh.laan)} (${kr(rh.nvEtterRente)} i verdi etter rente) i ${rh.maanederMedLaan} ${rh.maanederMedLaan === 1 ? "måned" : "måneder"}, ca. ${kr(rh.rentekostnad)} i rente. Lånet gjør ${hoyest.kort ?? hoyest.navn} mulig, ikke tryggere: ved lav etterspørsel (80 % av 2026) må det bli ${kr(Math.max(0, hoyest.behovLav - ramme))}.`]);
  }
  // Inne i måneden
  rader.push(["Når i måneden pengene går", "Ved månedsslutt", h("div", { class: "utenfor-felt" }, "Ved månedsslutt"),
    "Rigg & Ro vil ha første halvdel den 1. i måneden før konserten, og Flytbillett betaler innen den 20. i måneden etter. Inne i måneden kan kontoen ligge lavere enn tallene her. Derfor rådet om buffer."]);
  const iBruk = [barTilSceneskift(s), s.uforutsett, s.markedsforing, medAvvik, res.blandet, endretLokal.length].filter(Boolean).length;
  mer.append(trekk("utenfor", "Der vi går utenfor casen", iBruk ? `${iBruk} tillegg i bruk nå` : "Alle tilleggene står på null, som i casen",
    h("p", { class: "ingress" }, "Oppgaveteksten sier: «Utover postene i tabellen og lokaleleien er det ingen andre inntekter eller kostnader.» I virkeligheten er det sjelden slik, og å utelate noe er å anta at det er null. Derfor står tilleggene på null, så tallene over er casens, og vi viser hva som skjer om de ikke er det."),
    h("div", { class: "tabellramme" }, h("table", { class: "utenfor" },
      h("thead", {}, h("tr", {}, h("th", {}, "Tillegg"), h("th", {}, "I casen"), h("th", {}, "Hos oss nå"), h("th", {}, "Hva det gjør med rådet"))),
      h("tbody", {}, ...rader.map(([t, c, n, e]) => h("tr", {}, h("td", { class: "utenfor-navn" }, t), h("td", { class: "svak" }, c), h("td", {}, n), h("td", { class: "liten" }, e))))))));

  main.append(h("section", { class: "seksjon mer-om", id: "anb-mer", "data-meny": "Mer om rådet" }, h("h2", {}, "Mer om rådet"), mer));
}

/* ---------- Program ---------- */
// Merknaden etter «Beste blanding» gjelder så lenge programmet er som da knappen ble trykket
const blandingNokkel = () => JSON.stringify(state.data.program.map(k => [k.salId, k.oppsett, k.forventetSalg]));
function merknadBesteBlanding(r) {
  if (!state.besteBlanding || state.besteBlanding !== blandingNokkel()) return null;
  const ramme = state.data.sesong.ramme;
  const over = ramme != null && r.behov > ramme;
  if (over && r.nv <= 0) return `Ingen blanding holder rammen med dette salget. Beste blanding går ${kr(r.behov - ramme)} over rammen og har negativ nåverdi (${kr(r.nv)}). Avstå er bedre.`;
  if (over) return `Ingen blanding holder rammen med dette salget. Beste blanding har høyest nåverdi, men går ${kr(r.behov - ramme)} over rammen.`;
  if (r.nv <= 0) return `Beste blanding holder rammen, men har negativ nåverdi (${kr(r.nv)}). Avstå er bedre.`;
  return null;
}

function renderProgram(main, res) {
  const d = state.data;
  const perKonsert = salerPerKonsert();
  const helSesong = d.saler.filter(s => s.kunHelSesong);
  const sek = h("section", { class: "seksjon" },
    h("h2", {}, "Programmet, konsert for konsert"),
    fork("p", "ingress", `Endre artist, forventet salg, oppsett og sal. Forventet salg starter på salget til tilsvarende konsert i 2026, som er Majas premiss. Bidraget er billettinntekt etter gebyr og publikumsutgift, minus pakken og leien for salen, uten diskontering.${helSesong.length ? ` ${helSesong.map(salTittel).join(" og ")} har fast sesongleie og kan bare velges som hel sesong, se stripa øverst.` : ""}`));

  sek.append(h("div", { class: "verktoylinje" },
    h("button", { type: "button", onclick: () => { for (const k of d.program) { const f = forslagForKonsert(d.sesong, d.saler, k); if (f) { k.salId = f.salId; k.oppsett = f.oppsett; } } oppdater(); } }, "Bruk forslagene på alle"),
    h("button", { type: "button", title: "Den kombinasjonen av saler per konsert som gir høyest nåverdi og holder rammen", onclick: () => { const b = besteBlanding(d.sesong, d.saler, d.program); if (b) { d.program.forEach((k, i) => { k.salId = b.valg[i].salId; k.oppsett = b.valg[i].oppsett; }); state.besteBlanding = blandingNokkel(); oppdater(); } } }, "Beste blanding"),
    h("button", { type: "button", class: "stille", onclick: () => { for (const k of d.program) k.forventetSalg = k.salg2026 ?? k.forventetSalg; oppdater(); } }, "Salg som i 2026"),
    ...perKonsert.map(s => h("button", { type: "button", class: "stille", onclick: () => { for (const k of d.program) { k.salId = s.id; if (kapasitet(s, k.oppsett) === null) k.oppsett = k.oppsett === "sitte" ? "staa" : "sitte"; } oppdater(); } }, `Alle i ${s.kort ?? s.navn}`)),
    h("span", { class: "mellomrom" }),
    h("button", { type: "button", onclick: () => leggTilKonsert() }, "Legg til konsert")));

  const merknad = merknadBesteBlanding(res.egen);
  if (merknad) sek.append(h("p", { class: "varsel", style: "margin-top: 14px" }, merknad));

  const hode = h("tr", {},
    h("th", {}, "Nr"), h("th", {}, "Dato"), h("th", {}, "Artist"), h("th", {}, "Sjanger"), h("th", { class: "hoyre" }, "Forventet salg"),
    h("th", {}, "Oppsett"), h("th", {}, "Sal"), h("th", {}, "Forslag"), h("th", { class: "hoyre" }, "Pakke"), h("th", { class: "hoyre" }, "Billetter"), h("th", { class: "hoyre" }, "Leie"), h("th", { class: "hoyre" }, "Bidrag"), h("th", {}));
  const rader = d.program.map((k, i) => radForKonsert(k, i, res.egen.perKonsert[i], perKonsert));
  const sumBidrag = res.egen.perKonsert.reduce((a, k) => a + k.bidrag, 0);
  const fot = h("tfoot", {},
    h("tr", {}, h("td", { colspan: 9 }, "Sum bidrag fra konsertene"), h("td", { class: "hoyre tall" }, tall(res.egen.perKonsert.reduce((a, k) => a + k.n, 0))), h("td", { class: "hoyre tall" }, kr(res.egen.perKonsert.reduce((a, k) => a + k.leie, 0))), h("td", { class: `hoyre tall ${sumBidrag < 0 ? "minus" : ""}` }, kr(sumBidrag)), h("td")),
    res.egen.fastLeie ? h("tr", {}, h("td", { colspan: 11 }, `Faste leiebetalinger for sesongen (${res.egen.salerIBruk.map(id => salAv(id)?.navn).join(", ")})`), h("td", { class: "hoyre tall minus" }, kr(-res.egen.fastLeie)), h("td")) : null,
    h("tr", {}, h("td", { colspan: 11 }, "Samlet netto for sesongen, udiskontert"), h("td", { class: `hoyre tall ${res.egen.netto < 0 ? "minus" : ""}` }, kr(res.egen.netto)), h("td")));
  sek.append(h("div", { class: "tabellramme" }, h("table", { class: "program" }, h("thead", {}, hode), h("tbody", {}, rader.flat()), fot)));

  const kappet = res.egen.perKonsert.filter(k => k.kappet);
  if (kappet.length) sek.append(h("p", { class: "varsel", style: "margin-top: 14px" }, `${kappet.length} ${kappet.length === 1 ? "konsert" : "konserter"} selger mindre enn forventet fordi salen er full: ${kappet.map(k => `nr ${k.nr} (${tall(k.onsket)} forventet, ${k.kap} plasser)`).join(", ")}. Tapte billetter: ${tall(kappet.reduce((a, k) => a + k.onsket - k.n, 0))}.`));
  main.append(sek);
}

function radForKonsert(k, i, r, perKonsert) {
  const d = state.data;
  const sal = salAv(k.salId);
  const f = forslagForKonsert(d.sesong, d.saler, k);
  const forslagLik = f && f.salId === k.salId && f.oppsett === k.oppsett;
  const endre = (felt, verdi) => { k[felt] = verdi; oppdater(); };
  const oppsettKnapp = (o, tekst) => h("button", { type: "button", "aria-pressed": String(k.oppsett === o), disabled: sal && kapasitet(sal, o) === null, title: sal && kapasitet(sal, o) === null ? `${sal.navn} har ikke ${tekst.toLowerCase()} oppsett` : `${tekst}: ${kapasitet(sal, o) ?? "?"} plasser`, onclick: () => endre("oppsett", o) }, tekst);
  const avvik = k.salg2026 != null && k.forventetSalg !== k.salg2026;
  const fSal = f ? salAv(f.salId) : null;
  const forklaringsrad = fork("tr", "forklaringsrad", h("td", { colspan: 13 },
    k.i2026 ? h("span", {}, `I 2026: ${k.i2026.navn} i ${k.i2026.lokale} (${k.i2026.kapasitet} plasser i alt), ${tall(k.salg2026)} betalte billetter. `) : null,
    f ? h("span", {}, `Forslag: ${f.hvorfor}`) : null,
    k.pakkeAvvik ? h("span", {}, `Pakken er ${kr(Math.abs(k.pakkeAvvik))} ${k.pakkeAvvik > 0 ? "dyrere" : "billigere"} enn for resten av sesongen (utenfor casen).`) : null));
  return [h("tr", {},
    h("td", { class: "nr" }, String(k.nr)),
    h("td", { class: "dato" }, h("input", { type: "text", value: k.dato ?? "", size: 5, "aria-label": "Dato", onchange: e => endre("dato", e.target.value) })),
    h("td", { class: "artist" }, h("input", { type: "text", value: k.artist ?? "", "aria-label": "Artist", onchange: e => endre("artist", e.target.value) }),
      k.besetning ? fork("div", "liten svak", k.besetning) : null),
    h("td", { class: "sjanger" }, h("select", { "aria-label": "Sjanger", onchange: e => endre("sjanger", e.target.value) },
      ...[...new Set([...SJANGRE, k.sjanger].filter(Boolean))].map(s => h("option", { value: s, selected: s === k.sjanger }, s)))),
    h("td", { class: "salg hoyre" },
      h("input", { type: "number", min: 0, step: 10, value: k.forventetSalg, "aria-label": "Forventet salg", onchange: e => endre("forventetSalg", Math.max(0, Number(e.target.value) || 0)) }),
      avvik ? h("div", { class: "liten" }, h("button", { type: "button", class: "stille liten", onclick: () => endre("forventetSalg", k.salg2026) }, `2026: ${tall(k.salg2026)}`)) : null),
    h("td", {}, h("div", { class: "oppsett-valg" }, oppsettKnapp("sitte", "Sitte"), oppsettKnapp("staa", "Stå"))),
    h("td", {}, h("div", { class: "salvalg", style: `--c: var(--${fargeFor(sal)})` }, mini(sal),
      h("select", { "aria-label": "Sal", onchange: e => { const s = salAv(e.target.value); k.salId = s.id; if (kapasitet(s, k.oppsett) === null) k.oppsett = k.oppsett === "sitte" ? "staa" : "sitte"; oppdater(); } },
        ...perKonsert.map(s => h("option", { value: s.id, selected: s.id === k.salId }, salTittel(s)))))),
    h("td", { class: "forslag" },
      f ? [
        forslagLik ? h("span", { class: "som-valgt", title: f.hvorfor }, "Som valgt")
                   : h("button", { type: "button", class: "forslag-knapp", title: f.hvorfor, onclick: () => { k.salId = f.salId; k.oppsett = f.oppsett; oppdater(); } }, `${fSal?.kort ?? fSal?.navn} ${f.oppsett === "sitte" ? "sittende" : "stående"}`),
      ] : h("span", { class: "som-valgt" }, "Ingen sal passer")),
    h("td", { class: "hoyre pakke" },
      h("input", { type: "number", min: 0, step: 1000, value: pakkeFor(d.sesong, k), "aria-label": "Pakkepris for konserten", title: "Pakken for denne konserten. I casen er den lik for alle (utenfor casen hvis den endres)",
                   onchange: e => endre("pakkeAvvik", Math.max(0, Number(e.target.value) || 0) - (d.sesong.pakke ?? 0)) }),
      k.pakkeAvvik ? h("div", { class: "liten" }, h("span", { class: "merke varsel" }, "utenfor casen"), " ", h("button", { type: "button", class: "stille liten", onclick: () => endre("pakkeAvvik", 0) }, "som resten")) : null),
    h("td", { class: "hoyre tall" }, tall(r.n), r.kappet ? h("div", {}, h("span", { class: "merke varsel" }, "fullt")) : null),
    h("td", { class: "hoyre tall leie" }, kr(r.leie), r.leieDeler?.some(x => x.minimumSlaarInn) ? h("div", {}, h("span", { class: "merke" }, "minimum")) : null),
    h("td", { class: `hoyre tall bidrag ${r.bidrag < 0 ? "minus" : ""}` }, kr(r.bidrag)),
    h("td", {}, h("button", { type: "button", class: "stille liten farlig", title: "Fjern konserten", onclick: () => { if (confirm(`Fjerne konsert ${k.nr} (${k.artist || "uten navn"})?`)) { d.program.splice(i, 1); oppdater(); } } }, "Fjern"))),
    forklaringsrad];
}

function leggTilKonsert() {
  const d = state.data;
  const sist = d.program[d.program.length - 1];
  const sal = salerPerKonsert()[0];
  d.program.push({ nr: Math.max(0, ...d.program.map(k => k.nr)) + 1, dato: "", artist: "", sjanger: "Pop", maaned: sist?.maaned ?? 1,
    salg2026: null, forventetSalg: 200, salId: sal?.id ?? null, oppsett: sal && kapasitet(sal, "staa") !== null ? "staa" : "sitte", notat: "" });
  oppdater();
}

/* ---------- Resultater ---------- */
function renderResultater(main, res) {
  const d = state.data;
  const s = d.sesong;

  // Kontrollpanelet (scenario og glidere) bygges én gang og tegnes ikke på nytt mens du drar.
  // Resten av fanen (grafer, tabeller, reglene) tegnes på nytt, throttlet.
  const innhold = h("div", { id: "res-innhold" });
  let venter = false;
  const oppdaterInnhold = () => {
    lagre();
    if (venter) return;
    venter = true;
    requestAnimationFrame(() => { venter = false; const r = beregn(); renderStripe(r); tegnScenarioer(); innhold.replaceChildren(); fyllResultater(innhold, r); });
  };
  // Scenariovelgeren tegnes på nytt når gliderne flyttes, så den viser «Egne verdier» når ingen stemmer
  const scenarioBoks = h("div", { class: "scenarioer" });
  const begrunnelse = h("p", { class: "scenario-begrunnelse" });
  const tegnScenarioer = () => {
    const aktiv = aktivtScenario(s);
    scenarioBoks.replaceChildren(...s.scenarioer.map(sc => h("button", { type: "button", class: `scenario${sc.oppside ? " oppside" : ""}`, "aria-pressed": String(sc === aktiv),
      onclick: () => { velgScenario(s, sc); render(); } },
      h("span", { class: "scenario-navn" }, sc.navn, sc.oppside ? h("span", { class: "merke" }, "oppside") : null),
      h("span", { class: "scenario-verdier tall" }, `${pst(sc.etterspoerselsfaktor)} salg, ${kr(sc.pakke)}`))),
      h("div", { class: `scenario egne${aktiv ? "" : " aktiv"}` },
        h("span", { class: "scenario-navn" }, "Egne verdier"),
        h("span", { class: "scenario-verdier tall" }, aktiv ? "flytt en glider" : `${pst(s.etterspoerselsfaktor)} salg, ${kr(s.pakke)}`)));
    begrunnelse.textContent = aktiv ? aktiv.begrunnelse : "Verdiene fra gliderne. Ingen av scenarioene i arbeidsboka stemmer akkurat med dem.";
  };
  tegnScenarioer();
  const glider = (navn, felt, min, max, steg, vis, basis) => {
    const inp = h("input", { type: "range", min, max, step: steg, value: s[felt], "aria-label": navn });
    const verdi = h("b", { class: "tall" });
    const basisKnapp = h("button", { type: "button", class: "stille liten", onclick: () => { s[felt] = basis; inp.value = basis; tegn(); oppdaterInnhold(); } }, "basis");
    const tegn = () => {
      verdi.replaceChildren(vis(s[felt]), s[felt] !== basis ? basisKnapp : "");
      inp.style.setProperty("--fyll", `${((s[felt] - min) / (max - min)) * 100}%`);
    };
    inp.addEventListener("input", e => { s[felt] = Number(e.target.value); tegn(); oppdaterInnhold(); });
    tegn();
    return h("div", { class: "glider" }, h("label", {}, h("span", {}, navn), verdi), inp, h("div", { class: "ende" }, h("span", {}, vis(min)), h("span", {}, vis(max))));
  };
  // Kontrollpanel øverst: scenario til venstre, finjustering til høyre. Grafene kommer rett under,
  // så de endrer seg i bildet mens gliderne flyttes.
  main.append(h("section", { class: "seksjon kontrollpanel", id: "scenario", "data-meny": "Scenario" },
    h("div", { class: "kontroll-scenario" },
      h("h2", {}, "Scenario"),
      h("p", { class: "under-tittel svak" }, "Velg ett. Alt på siden regnes på nytt."),
      fork("p", "ingress", "Ett scenario om gangen, som i arbeidsboka. Scenarioet setter etterspørselen i forhold til 2026 og pakkeprisen per konsert. Alt på siden regnes på nytt. Nivåene er gruppas antakelser, ikke sannsynligheter, og Høy etterspørsel er en oppside som ikke inngår i beslutningsreglene."),
      scenarioBoks, begrunnelse),
    h("div", { class: "kontroll-finjuster", id: "finjuster" },
      h("h2", {}, "Finjuster"),
      h("p", { class: "under-tittel svak" }, "Hva om salget eller pakkeprisen blir noe annet?"),
      fork("p", "ingress", "Dra i gliderne for verdier mellom scenarioene. Alt på siden regnes på nytt. Basis er Majas premiss: samme salg som i 2026 og 60 000 kr per konsert."),
      h("div", { class: "glidere" },
        glider("Etterspørsel i forhold til 2026", "etterspoerselsfaktor", 0.5, 1.3, 0.01, pst, 1),
        glider("Pakkepris per konsert", "pakke", 48000, 78000, 500, kr, 60000)))));
  main.append(innhold);
  fyllResultater(innhold, res);
}

/** Forklaring av grensetabellen med et eksempel fra tallene nå (nr 3 i tilbakemeldingene: grensene var uklare). */
function grenseForklaring(gr, s) {
  const pstEn = v => (Math.round(v * 1000) / 10).toLocaleString("nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " %";
  const eks = gr.find(g => g.nvNegativUnder.status === "grense" && g.nvNegativUnder.billetter > 0) ?? gr.find(g => g.nvNegativUnder.status === "grense");
  const navn = eks ? (eks.kort ? `alt i ${eks.kort}` : eks.navn.toLowerCase()) : null;
  return fork("div", "grense-forklaring",
    h("p", {}, "Hver rad er en handling. Hver kolonne er en ting som kan gå galt. Tallet er punktet der det skjer: hvor lavt salget kan falle (i prosent av salget i 2026), eller hvor høy pakkeprisen kan bli, før handlingen gir tap eller trenger mer enn rammen. De andre forutsetningene holdes som nå."),
    eks ? h("p", {}, h("b", {}, "Les slik: "), `For ${navn} blir nåverdien negativ hvis salget faller under ${pstEn(eks.nvNegativUnder.verdi)} av salget i 2026. ${eks.nvNegativUnder.billetter >= 0 ? `Det er ${tall(eks.nvNegativUnder.billetter)} billetter færre enn nå, over hele sesongen.` : "Salget nå er allerede under grensen."} Stort tall langt unna dagens verdi betyr god margin. Rødt betyr at vi allerede er på feil side.`) : null,
    h("p", { class: "svak" }, "«Alltid» betyr at handlingen er på feil side uansett (for eksempel over rammen selv med fullt hus). «Aldri» betyr at grensen ikke finnes. I arbeidsboka er det samme regnet med datatabeller i arket Usikkerhet."));
}

/** I Resultater etter konsekvenstabellen: de tre beslutningsreglene (tre kort i én rad) og grensene der rådet snur. */
function fyllRaad(boks) {
  const d = state.data;
  const s = d.sesong;
  const sc = aktivtScenario(s);
  const regler = beslutningsregler(s, d.saler, d.program);
  const gr = grenser(s, d.saler, d.program);
  const pstEn = v => (Math.round(v * 1000) / 10).toLocaleString("nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " %";
  const handlingNavn = v => (v.type === "sal" ? (v.kort ? `${v.kort}: ${v.navn}` : v.navn) : v.navn);
  const chip = v => [h("span", { class: `valg-chip${v.type === "avstaa" ? " avstaa" : ""}`, style: `--c: var(--${v.farge ?? "graa"})` }, v.type === "sal" ? mini(salAv(v.id)) : h("span", { class: "prikk" }), handlingNavn(v)), v.type === "egen" ? h("span", { class: "merke varsel" }, "utenfor casen") : null];
  const regelRad = r => {
    const over = s.ramme != null && r.valg.behov > s.ramme;
    return h("div", { class: "regel" },
      h("div", { class: "regel-nr" }, `Regel ${r.nr}`),
      h("div", { class: "regel-tekst" }, h("b", {}, r.navn), h("span", { class: "svak" }, r.krav)),
      h("div", { class: "regel-valg" }, chip(r.valg),
        h("span", { class: "liten svak tall" }, r.valg.type === "avstaa" ? "ingen av salene tåler alle scenarioene" : `nåverdi ${kr(nvVist(r.valg))}, trenger ${kr(r.valg.behov)}${over ? ", over rammen" : ""}`)));
  };
  const naaTekst = `${pst(s.etterspoerselsfaktor ?? 1)} salg og ${kr(s.pakke)} per konsert${sc ? ` (${sc.navn})` : " (egne verdier)"}`;

  // Grensene som tabell: én rad per handling, tre grenser med stort tall og avstanden fra der vi er nå
  const celle = (g, slag) => {
    if (g.status !== "grense") {
      const tekst = { aldri: slag === "nv" ? "blir aldri negativ" : "holder rammen uansett", alltid: slag === "nv" ? "negativ selv med fullt hus" : slag === "pakke" ? "over rammen selv uten pakke" : "over rammen selv med fullt hus" }[g.status];
      return h("td", { class: "hoyre" }, h("div", { class: `grense-stor ${g.status === "alltid" ? "minus" : "svak"}` }, g.status === "alltid" ? "alltid" : "aldri"), h("div", { class: "liten svak" }, tekst));
    }
    const avstand = slag === "pakke" ? g.kroner : g.billetter;
    const under = avstand < 0;
    const enhet = slag === "pakke" ? "kr" : Math.abs(Math.round(avstand)) === 1 ? "billett" : "billetter";
    const margin = under ? `${tall(-avstand)} ${enhet} over grensen nå` : `${tall(avstand)} ${enhet} å gå på`;
    return h("td", { class: "hoyre" },
      h("div", { class: `grense-stor tall ${under ? "minus" : ""}` }, slag === "pakke" ? kr(g.verdi) : pstEn(g.verdi)),
      h("div", { class: `liten tall ${under ? "minus" : "svak"}` }, margin));
  };
  const tabell = h("div", { class: "tabellramme" }, h("table", { class: "grenser" },
    h("thead", {}, h("tr", {},
      h("th", {}, "Handling"),
      h("th", { class: "hoyre" }, "Nåverdien blir negativ når salget er under", h("div", { class: "liten svak tall" }, `med pakke ${kr(s.pakke)}`)),
      h("th", { class: "hoyre" }, "Behovet går over rammen når salget er under", h("div", { class: "liten svak tall" }, `med pakke ${kr(s.pakke)}`)),
      h("th", { class: "hoyre" }, "Behovet går over rammen når pakken er over", h("div", { class: "liten svak tall" }, `ved ${pst(s.etterspoerselsfaktor ?? 1)} salg`)))),
    h("tbody", {}, ...gr.map(g => h("tr", { style: `--c: var(--${g.farge ?? "graa"})` },
      h("td", { class: "handling" }, h("span", { class: "prikk" }), handlingNavn(g), g.type === "egen" ? h("span", { class: "merke varsel" }, "utenfor casen") : null),
      celle(g.nvNegativUnder, "nv"), celle(g.overRammenUnder, "behov"), celle(g.pakkeOverRammen, "pakke"))))));

  boks.append(h("section", { class: "seksjon raad", id: "regler", "data-meny": "Regler" },
    h("h2", {}, "Hva snur rådet"),
    fork("p", "ingress", "Beslutningsreglene fra arbeidsboka og grensene der svaret snur. Regel 1 krever at rammen holder i alle scenarioene, regel 2 bare med verdiene som gjelder nå, og regel 3 ser bort fra rammen. Alle rangerer etter nåverdien nå. Avstå gir null og holder alltid rammen, så reglene velger avstå når resten gir tap. Grensene finnes med søk i motoren, med de andre forutsetningene som de er nå. Salget måles som andel av salget i 2026, og avstanden i billetter gjelder hele sesongen."),
    h("div", { class: "regler" }, ...regler.map(regelRad)),
    h("p", { class: "naa-linje svak" }, "Nå: ", h("b", { class: "tall" }, naaTekst), s.ramme != null ? [". Rammen er ", h("b", { class: "tall" }, kr(s.ramme))] : ". Ingen ramme satt", "."),
    h("h3", { class: "grenser-tittel", id: "grenser", "data-meny": "Grenser" }, "Grensene: hvor langt kan det gå før svaret snur?"),
    grenseForklaring(gr, s),
    tabell,
    varmekartDel(gr, s)));
}

/**
 * Varmekart under grensene: salg vannrett, pakkepris loddrett, én rute per kombinasjon for valgt handling.
 * Ønske fra Petter 6.12 (han foreslo billettpris; salg er brukt fordi modellen holder salget fast når prisen endres).
 * Fargen er utfallet: tap, pluss men over rammen, eller pluss og innenfor rammen. Ringen er der gliderne står nå.
 */
function varmekartDel(gr, s) {
  const d = state.data;
  const valgbare = gr.filter(g => g.type !== "avstaa");
  const valgt = valgbare.find(g => g.id === state.varmekart) ?? valgbare.find(g => g.id === "C") ?? valgbare[0];
  if (!valgt) return null;
  const salg = VARMEKART_SALG;
  const stegS = salg[1] - salg[0];
  const tusen = v => Math.round(v / 1000).toLocaleString("nb-NO");
  const utfallTekst = { tap: "taper penger", over: "pluss, men over rammen", holder: "pluss og innenfor rammen" };
  const navnFor = g => (g.kort ? `${g.kort}: ${g.navn}` : g.navn);
  const endringTekst = f => (f === 0 ? "nå" : `${f > 0 ? "+" : "−"}${Math.round(Math.abs(f) * 100)} %`);

  const knapper = h("div", { class: "vk-valg", role: "group", "aria-label": "Velg handling" },
    ...valgbare.map(g => h("button", { type: "button", class: "vk-knapp", style: `--c: var(--${g.farge ?? "graa"})`, "aria-pressed": String(g.id === valgt.id),
      onclick: () => { state.varmekart = g.id; render(); } }, h("span", { class: "prikk" }), navnFor(g))));

  // Rutene og pakkeaksen tegnes for seg, så gliderne under kan endre dem mens du drar (nr 51 og 52).
  // Pakkeprisen nå står alltid i midtraden (nr 52), så ringen flytter seg bare til sidene med salget.
  const n = VARMEKART_PAKKE_ENDRING.length;
  const ruter = h("div", { class: "vk-ruter", style: `--kol: ${salg.length}; --rad: ${n}` });
  const pakkeAkse = h("div", { class: "vk-pakkeakse", style: `--rad: ${n}` });
  const naaTekst = h("span", { class: "naa" });
  const faktor = s.etterspoerselsfaktor ?? 1;
  const xAndel = (faktor - (salg[0] - stegS / 2)) / (stegS * salg.length);
  const innenfor = xAndel >= 0 && xAndel <= 1;
  const tegnRuter = () => {
    const pakker = pakkerRundt(s.pakke);
    const kart = varmekart(s, d.saler, d.program, valgt.id, salg, pakker);
    ruter.replaceChildren();
    for (const rad of [...kart].reverse()) {
      for (const r of rad) {
        ruter.append(h("div", { class: `vk-rute ${r.utfall}`,
          title: `${pst(r.salg)} salg, pakke ${kr(r.pakke)}: nåverdi ${kr(r.nv)}, trenger ${kr(r.behov)} (${utfallTekst[r.utfall]})` }, tusen(r.nv)));
      }
    }
    // Ringen for der vi er nå: midtraden, og salget vannrett. Rutene er sentrert på verdiene.
    if (innenfor) ruter.append(h("span", { class: "vk-naa", style: `left: ${xAndel * 100}%; top: 50%`, title: `Nå: ${pst(faktor)} salg, ${kr(s.pakke)}` }));
    pakkeAkse.replaceChildren(...[...pakker].map((p, i) => [p, VARMEKART_PAKKE_ENDRING[i]]).reverse().map(([p, f]) =>
      h("span", { class: `tall${f === 0 ? " viktig" : ""}` }, tall(p), h("small", {}, endringTekst(f)))));
    naaTekst.textContent = `Nå: ${pst(faktor)} salg, ${kr(s.pakke)}${innenfor ? "" : " (salget er utenfor kartet)"}`;
  };
  tegnRuter();

  // Nr 51 og 52 (Petter 6.12): glidere for billettprisen og pakkeprisen. De bruker de samme verdiene som Forutsetninger
  // og gliderne øverst. Mens du drar, tegnes bare kartet på nytt. Når du slipper, regnes hele siden (stripa, grensene, rådet).
  let plan = 0;
  const vkGlider = (navn, felt, min, max, steg, vis, merknad) => {
    const basis = SESONG_2027[felt] ?? 0;
    const inp = h("input", { type: "range", min, max, step: steg, value: s[felt] ?? basis, "aria-label": navn });
    const verdi = h("b", { class: "tall" });
    const basisKnapp = h("button", { type: "button", class: "stille liten", onclick: () => { s[felt] = basis; lagre(); render(); } }, "basis");
    const tegn = () => {
      verdi.replaceChildren(vis(s[felt] ?? basis), (s[felt] ?? basis) !== basis ? basisKnapp : "");
      inp.style.setProperty("--fyll", `${(((s[felt] ?? basis) - min) / (max - min)) * 100}%`);
    };
    inp.addEventListener("input", e => {
      s[felt] = Number(e.target.value);
      tegn();
      cancelAnimationFrame(plan);
      plan = requestAnimationFrame(tegnRuter);
    });
    inp.addEventListener("change", () => { lagre(); render(); });
    tegn();
    return h("div", { class: "glider" }, h("label", {}, h("span", {}, navn), verdi), inp,
      h("div", { class: "ende" }, h("span", {}, vis(min)), h("span", {}, `basis ${vis(basis)}`), h("span", {}, vis(max))),
      fork("p", "vk-glider-merknad liten svak", merknad));
  };
  const glidere = h("div", { class: "glidere vk-glidere" },
    vkGlider("Inntekt: billettpris", "billettpris", 300, 400, 5, kr, "Modellen antar samme salg uansett pris, så en høyere pris ser bedre ut enn den er."),
    vkGlider("Kostnad: pakkepris per konsert", "pakke", 48000, 78000, 500, kr, "Midtraden i kartet. Radene over og under er 5 og 10 % høyere og lavere. Samme glider som øverst i Resultater."));

  const viktigS = v => Math.abs(v - LAVERE_SALG) < 1e-9 || Math.abs(v - 1) < 1e-9;
  const salgAkse = h("div", { class: "vk-salgakse", style: `--kol: ${salg.length}` }, ...salg.map(x => h("span", { class: `tall${viktigS(x) ? " viktig" : ""}` }, pst(x))));

  return h("div", { class: "varmekart" },
    h("h3", { class: "grenser-tittel", id: "varmekart", "data-meny": "Varmekart" }, "Salg og pakkepris samtidig"),
    fork("p", "vk-ingress", "Hver rute er én kombinasjon av salg og pakkepris for salen du velger. Tallet er nåverdien i tusen kroner. Fargen viser om salen tjener penger og holder rammen. Pakkeprisen nå står i midtraden, med 5 og 10 % over og under. Ringen er der vi står nå. Gliderne under kartet endrer billettprisen og pakkeprisen, og da tegnes kartet på nytt."),
    fork("p", "vk-ingress svak", `Samme spørsmål som datatabellene i arbeidsboka (arket Usikkerhet del 2), med salget i steg på 5 %. De andre forutsetningene er som nå. Kolonnen ${pst(LAVERE_SALG)} er testen bak rådet: salen må holde rammen der. Vi bruker salget og ikke billettprisen på aksen fordi modellen antar samme salg uansett pris. Gliderne under kartet er de samme verdiene som i Forutsetninger og gliderne øverst, så resten av siden følger med når du slipper.`),
    knapper,
    h("div", { class: "vk-forklaring" },
      h("span", { class: "holder" }, "Pluss og innenfor rammen"),
      h("span", { class: "over" }, s.ramme != null ? `Pluss, men over rammen (${kr(s.ramme)})` : "Pluss, men over rammen"),
      h("span", { class: "tap" }, "Taper penger"),
      naaTekst),
    h("div", { class: "vk-ramme", role: "img", "aria-label": `Varmekart for ${navnFor(valgt)}: nåverdi og ramme for salg 70 til 110 prosent og pakkeprisen nå pluss og minus 5 og 10 prosent` },
      h("div", { class: "vk-ytittel" }, "Pakkepris per konsert (kr)"),
      pakkeAkse, ruter, h("div"), salgAkse,
      h("div"), h("div", { class: "vk-xtittel" }, "Salg i forhold til 2026")),
    glidere);
}

function fyllResultater(innhold, res) {
  const d = state.data;
  const s = d.sesong;
  const ref = salAv(state.referanse) ?? d.saler[0];

  // Rekkefølgen (17.11): grafer, merknader, alle scenarioene, reglene og grensene, måned for måned, lån.
  // Kontrollpanelet ligger over, i renderResultater.
  const etiketter = res.egen.saldo.map((_, t) => MAANEDER[t] ?? `M${t}`);
  const serier = [
    ...d.saler.map(x => ({ navn: x.kort ?? x.navn, farge: fargeFor(x), verdier: padTil(res.altI[x.id].saldo, etiketter.length) })),
    { navn: "Egen plan", farge: "gronn", verdier: res.egen.saldo, bred: true },
  ];
  const saldoSvg = svg("Saldo per måned");
  const bidragSvg = svg("Bidrag per konsert");
  const refValg = h("select", { onchange: e => { state.referanse = e.target.value; render(); } }, ...d.saler.map(x => h("option", { value: x.id, selected: x.id === ref?.id }, `Alt i ${salTittel(x)}`)));
  innhold.append(h("section", { class: "seksjon", id: "grafer", "data-meny": "Grafer" },
    h("div", { class: "figur-rad" },
      h("div", { class: "figur" }, h("h3", {}, "Saldo ved månedsslutt"), fork("p", "liten svak", "Bunnen på hver linje er det salen krever i startfinansiering."),
        h("div", { class: "forklaring" }, ...serier.map(x => h("span", { style: `--c: var(--${x.farge})` }, x.navn))), saldoSvg),
      h("div", { class: "figur" }, h("h3", {}, "Bidrag per konsert, egen plan mot ", refValg), fork("p", "liten svak", "Udiskontert. Faste sesongbetalinger er ikke fordelt på konsertene."),
        h("div", { class: "forklaring" }, h("span", { style: "--c: var(--gronn)" }, "Egen plan"), h("span", { style: `--c: var(--${fargeFor(ref)}); opacity: .7` }, `Alt i ${ref?.kort ?? ref?.navn}`)), bidragSvg))));
  tegnSaldo(saldoSvg, serier, etiketter, s.ramme);
  tegnBidrag(bidragSvg, [
    { navn: "Egen plan", farge: "gronn", verdier: res.egen.perKonsert.map(k => k.bidrag) },
    { navn: `Alt i ${ref?.kort}`, farge: fargeFor(ref), verdier: ref ? res.altI[ref.id].perKonsert.map(k => k.bidrag) : [] },
  ], d.program.map(k => `${k.nr}`));

  // Merknader og forklaringen av stripa. Uten merknader og uten Forklaringer er seksjonen skjult i CSS.
  innhold.append(h("section", { class: "seksjon merknader" },
    fork("p", "ingress", "Stripa øverst viser nåverdi med 4 % realrente per år, og det største beløpet Sceneskift ligger ute med underveis, målt ved månedsslutt. Avstå gir null i begge. Ligger behovet over rammen, vises lånet som trengs (det saldoen ligger under rammen, som en kassekreditt) og renten på det. Renten holdes utenfor nåverdien, slik casen krever. Nåverdien øverst er casens, og renten og nåverdien etter rente står som egne linjer under. Når du ruller nedover, krymper stripa til navn, nåverdi og om rammen holder."),
    res.blandet ? h("p", { class: "varsel" }, `Egen plan bruker ${res.egen.salerIBruk.map(id => salAv(id)?.navn).join(" og ")}. Casen sier at avtalene gjelder hele programmet, så en blanding krever at utleierne godtar enkeltkonserter. Vis det som et alternativ Maja kan ta opp før signering, ikke som et tilbud som finnes.`) : null,
    lokaleeffektMerknad(), utvidelserMerknad()));

  innhold.append(konsekvenstabell(res));
  fyllRaad(innhold);

  const L = res.egen.linjer;
  const rad = (navn, verdier, cls = "") => h("tr", { class: cls }, h("td", {}, navn), ...verdier.map(v => h("td", { class: `hoyre tall ${v < 0 ? "minus" : ""}` }, v === 0 ? h("span", { class: "svak" }, "0") : tall(v))));
  innhold.append(h("section", { class: "seksjon", id: "maaned", "data-meny": "Måned for måned" },
    h("h2", {}, "Betalingene måned for måned, egen plan"),
    fork("p", "ingress", `Start er like før første konsertmåned og diskonteres ikke. Billettoppgjøret kommer ${oppgjorTekst(state.data.sesong.oppgjorEtter)}, leie etter salens vilkår. Følg et tall herfra til stripa øverst.`),
    h("div", { class: "tabellramme" }, h("table", { class: "kontantstrom" },
      h("thead", {}, h("tr", {}, h("th", {}, "Kroner"), ...etiketter.map(e => h("th", { class: "hoyre" }, e)))),
      h("tbody", {}, rad("Billettoppgjør", L.billetter), rad("Publikumsutgift", L.utgift), rad("Pakke", L.pakke), rad("Leie", L.leie),
        ...(L.bar.some(Boolean) ? [rad("Bar, Sceneskifts andel", L.bar)] : []), ...(L.uforutsett.some(Boolean) ? [rad("Uforutsette kostnader", L.uforutsett)] : []),
        ...(L.markedsforing?.some(Boolean) ? [rad("Ekstra markedsføring", L.markedsforing)] : []),
        rad("Sum i måneden", res.egen.cf), rad("Saldo", res.egen.saldo, "saldo"),
        ...(res.egen.laan > 0 ? [rad("Under rammen, lån", res.egen.trekk.map(x => -x)), rad("Rente på lånet", res.egen.renter.map(x => -x))] : []))))));

  // Utenfor casen, så den står sist
  innhold.append(laanModul(res));
}

/** Merknad når en sal har lokaleeffekt ulik 100 %, så det ikke skjer i stillhet. */
function lokaleeffektMerknad() {
  const saler = state.data.saler.filter(s => (s.lokaleeffekt ?? 1) !== 1);
  if (!saler.length) return null;
  return h("p", { class: "varsel", style: "margin-top: 12px" }, h("span", { class: "merke varsel" }, "følsomhet"), " ",
    `Lokaleeffekt: ${saler.map(s => `${s.navn} ${pst(s.lokaleeffekt)}`).join(", ")}. Salget i ${saler.length === 1 ? "den salen" : "de salene"} regnes som den andelen av etterspørselen, og taket i salen gjelder fortsatt. Majas premiss er 100 %. Endres under Saler.`);
}

/** Merknad når en utvidelse utenfor casen (bar, uforutsett, pakke per konsert) er i bruk. */
function utvidelserMerknad() {
  const d = state.data;
  const tekst = utvidelserTekst(d.sesong, d.program);
  if (!tekst.length) return null;
  return h("p", { class: "varsel", style: "margin-top: 12px" }, h("span", { class: "merke varsel" }, "utenfor casen"), " ",
    `${tekst.join(". ")}. Casen har ingen andre inntekter eller kostnader enn pakken, leien og postene per billett. Settes tilbake under Anbefaling eller Forutsetninger.`);
}

function utvidelserTekst(s, program) {
  const ut = [];
  for (const u of utvidelserIBruk(s, program)) {
    if (u === "bar") ut.push(`Bar: ${kr(s.barPerGjest)} per gjest, ${pst(s.barAndel)} til Sceneskift (${kr(barTilSceneskift(s))} per gjest)`);
    if (u === "uforutsett") ut.push(`Uforutsette kostnader: ${kr(s.uforutsett)} per konsert`);
    if (u === "markedsforing") ut.push(`Ekstra markedsføring: ${kr(s.markedsforing)} for sesongen`);
    if (u === "pakkeAvvik") { const n = program.filter(k => k.pakkeAvvik).length; ut.push(`Egen pakkepris på ${n} ${n === 1 ? "konsert" : "konserter"}`); }
  }
  return ut;
}

/** Konsekvenstabellen fra oppgaveteksten: én rad per handling (også å avstå), én kolonne per scenario. Nåverdi og om rammen holder. */
function konsekvenstabell(res) {
  const d = state.data;
  const s = d.sesong;
  const aktiv = aktivtScenario(s);
  const alleSc = beregnScenarioer(s, d.saler, d.program);
  const hodeKlasse = sc => `${sc === aktiv ? "aktiv" : ""}${sc.oppside ? " oppside" : ""}`;
  const celle = (sc, r) => {
    const over = s.ramme != null && r.behov > s.ramme;
    return h("td", { class: `hoyre ${hodeKlasse(sc)}` },
      h("div", { class: `tall nv-celle ${nvVist(r) < 0 ? "minus" : ""}` }, kr(nvVist(r))),
      h("div", { class: `liten tall ${over ? "minus" : "svak"}` }, r.behov ? `trenger ${tall(r.behov)}${over ? ", over rammen" : ""}` : "trenger 0"));
  };
  const rader = [
    ...d.saler.map(x => ({ navn: `Alt i ${salTittel(x)}`, farge: fargeFor(x), hent: r => r.altI[x.id] })),
    ...(res.blandet ? [{ navn: "Egen plan", farge: "gronn", merke: "utenfor casen", hent: r => r.egen }] : []),
    { navn: "Avstå", farge: "graa", hent: r => r.avstaa },
  ];
  const holder = sc => rader.filter(r => r.navn !== "Avstå" && sc.res && r.hent(sc.res).holderRammen).map(r => r.navn.replace("Alt i ", "").split(":")[0]);
  return h("section", { class: "seksjon", id: "alle-scenarioer", "data-meny": "Alle scenarioer" },
    h("h2", {}, "Alle scenarioene samlet"),
    fork("p", "ingress", "Konsekvenstabellen fra oppgaveteksten: én rad per handling, også å avstå, og én kolonne per scenario. Nåverdien står stort, og under hvor mye Sceneskift må ligge ute med. Rødt betyr tap eller over rammen. Den aktive kolonnen er valgt over."),
    h("div", { class: "tabellramme" }, h("table", { class: "konsekvens" },
      h("thead", {}, h("tr", {}, h("th", {}, "Handling"), ...alleSc.map(({ scenario: sc }) => h("th", { class: `hoyre ${hodeKlasse(sc)}` }, sc.navn, h("div", { class: "liten svak tall" }, `${pst(sc.etterspoerselsfaktor)} salg, ${kr(sc.pakke)}`))))),
      h("tbody", {}, ...rader.map(rad => h("tr", { style: `--c: var(--${rad.farge})` },
        h("td", { class: "handling" }, h("span", { class: "prikk" }), rad.navn, rad.merke ? h("span", { class: "merke varsel" }, rad.merke) : null),
        ...alleSc.map(({ scenario: sc, res: r }) => celle(sc, rad.hent(r)))))),
      s.ramme == null ? null : h("tfoot", {}, h("tr", {}, h("td", {}, "Holder rammen"), ...alleSc.map(({ scenario: sc, res: r }) => {
        const ok = holder({ res: r });
        return h("td", { class: `hoyre liten ${hodeKlasse(sc)} ${ok.length ? "" : "minus"}` }, ok.length ? ok.join(", ") : "ingen");
      }))))));
}

/**
 * Lånemodulen (nr 2 i tilbakemeldingene 17.11): lån ut over rammen for valget som trenger det. Kassekreditt eller
 * fast lån fra en valgt måned, sammenlignet side om side, og lånet måned for måned. Utenfor casen.
 */
function laanModul(res) {
  const d = state.data;
  const s = d.sesong;
  const hd = handlinger(s, d.saler, d.program).filter(a => a.type !== "avstaa");
  const medLaan = hd.map(a => ({ ...a, r: a.hent(s) })).filter(a => a.r.laan > 0);
  const sek = h("section", { class: "seksjon laanmodul", id: "laan", "data-meny": "Lån" },
    h("h2", {}, "Lån ut over rammen ", h("span", { class: "merke varsel" }, "utenfor casen")),
    fork("p", "ingress", `Casen sier at rammen på ${kr(s.ramme ?? 0)} er et krav. Her ser dere hva det koster å låne det som mangler. Kassekreditten er den samme som i arbeidsboka (Kontantstrøm rad 33 til 48, Resultater del 7 og Usikkerhet del 7). Fast lån finnes bare her. Hovedtallet i Konsertplan er casens nåverdi, fordi casen holder finansieringskostnader utenfor nåverdien. Kortene under sammenligner den med nåverdien etter rente. Selve lånet (inn og tilbake) er ikke med i noen av dem, bare renten trekkes fra.`));
  if (s.ramme == null || !medLaan.length) {
    sek.append(h("p", { class: "naa-linje svak" }, s.ramme == null ? "Ingen ramme satt, så ingen trenger lån." : "Ingen av valgene trenger lån med forutsetningene nå."));
    return sek;
  }
  if (!medLaan.some(a => a.id === state.laanValg)) state.laanValg = medLaan.reduce((a, b) => (nvVist(b.r) > nvVist(a.r) ? b : a)).id;
  const valgt = medLaan.find(a => a.id === state.laanValg);
  const T = valgt.r.saldo.length - 1;
  const mndNavn = t => (t === 0 ? "Start (før januar)" : MAANEDER[t] ?? `M${t}`);
  const kk = valgt.hent({ ...s, laanType: "kassekreditt" });
  const fl = valgt.hent({ ...s, laanType: "fast" });
  const r = valgt.r;
  const sett = (felt, verdi) => { s[felt] = verdi; oppdater(); };

  // Styring: valg, lånetype, måneder, beløp og rente
  const typeKnapp = (type, navn) => h("button", { type: "button", class: "chip", "aria-pressed": String((s.laanType ?? "kassekreditt") === type), onclick: () => sett("laanType", type) }, navn);
  const mndValg = (felt, fra, til, auto) => h("select", { "aria-label": felt, onchange: e => sett(felt, e.target.value === "" ? null : Number(e.target.value)) },
    auto ? h("option", { value: "", selected: s[felt] == null }, auto) : null,
    ...Array.from({ length: til - fra + 1 }, (_, i) => fra + i).map(t => h("option", { value: t, selected: s[felt] === t }, mndNavn(t))));
  sek.append(h("div", { class: "laan-styring" },
    medLaan.length > 1 ? h("label", { class: "felt" }, h("span", {}, "Valget"),
      h("select", { onchange: e => { state.laanValg = e.target.value; render(); } }, ...medLaan.map(a => h("option", { value: a.id, selected: a.id === valgt.id }, a.type === "sal" ? `Alt i ${a.kort ? `${a.kort}: ` : ""}${a.navn}` : a.navn))))
      : h("div", { class: "felt" }, h("span", {}, "Valget"), h("b", {}, valgt.type === "sal" ? `Alt i ${valgt.kort ? `${valgt.kort}: ` : ""}${valgt.navn}` : valgt.navn)),
    h("div", { class: "felt" }, h("span", {}, "Lånetype som brukes i tallene"), h("div", { class: "chips" }, typeKnapp("kassekreditt", "Kassekreditt"), typeKnapp("fast", "Fast lån"))),
    s.laanType === "fast" ? h("label", { class: "felt" }, h("span", {}, "Tas opp ved slutten av"), mndValg("laanStart", 0, T - 1)) : null,
    s.laanType === "fast" ? h("label", { class: "felt" }, h("span", {}, "Betales tilbake ved slutten av"), mndValg("laanSlutt", 1, T, `Automatisk (${(MAANEDER[fl.laanSlutt ?? 1] ?? "").toLowerCase()})`)) : null,
    s.laanType === "fast" ? h("label", { class: "felt" }, h("span", {}, "Beløp, tomt = det som trengs"),
      h("input", { type: "number", min: 0, step: 5000, value: s.laanBelop ?? "", placeholder: tall(fl.laanBelop), onchange: e => sett("laanBelop", e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0)) })) : null,
    h("label", { class: "felt" }, h("span", {}, "Rente per år, vår antakelse"),
      h("div", { class: "prosentfelt" }, h("input", { type: "number", min: 0, step: 1, value: Math.round((s.laanRente ?? 0) * 1000) / 10, onchange: e => sett("laanRente", Math.max(0, Number(e.target.value) || 0) / 100) }), h("span", { class: "svak" }, "%")))));

  // Sammenligning: uten lån (casens nåverdi, hovedtallet) mot kassekreditt og fast lån (gruppas valg 1.12)
  const fastNavn = `Fast lån fra ${mndNavn(fl.laanStart ?? 0).toLowerCase()}`;
  const casekort = h("div", { class: "kort laan-kort laan-casen", style: `--c: var(--${valgt.farge ?? "graa"})` },
    h("h3", {}, "Uten lån", h("span", { class: "merke" }, "hovedtallet")),
    h("div", { class: "stor tall" }, kr(r.nv)), h("div", { class: "stor-etikett" }, "nåverdi"),
    h("dl", {}, h("dt", {}, "Trenger underveis"), h("dd", { class: "tall" }, kr(r.behov)),
      h("dt", {}, "Over rammen"), h("dd", { class: "tall minus" }, kr(Math.max(0, r.behov - (s.ramme ?? 0)))),
      h("dt", {}, "Rente i alt"), h("dd", { class: "tall" }, kr(0))),
    h("p", { class: "liten" }, "Tallet som står øverst i Konsertplan. Casen holder finansieringskostnader utenfor nåverdien. Rammen er et krav i casen, så valget går ikke uten lån."));
  const kort = (navn, x, i_bruk, tekst) => h("div", { class: `kort laan-kort${i_bruk ? " i-bruk" : ""}`, style: `--c: var(--${valgt.farge ?? "graa"})` },
    h("h3", {}, navn, i_bruk ? h("span", { class: "merke raad-merke" }, "brukes nå") : null),
    h("div", { class: "stor tall" }, kr(x.nvEtterRente)), h("div", { class: "stor-etikett" }, "nåverdi etter rente"),
    h("dl", {}, h("dt", {}, "Mot casen"), h("dd", { class: "tall minus" }, tall(Math.round(x.nvEtterRente) - Math.round(x.nv)) + " kr"),
      h("dt", {}, "Største lån"), h("dd", { class: "tall" }, kr(x.laan)),
      h("dt", {}, "Måneder med lån"), h("dd", { class: "tall" }, String(x.maanederMedLaan)),
      h("dt", {}, "Rente i alt"), h("dd", { class: "tall minus" }, kr(x.rentekostnad))),
    h("p", { class: "liten" }, tekst));
  const forskjell = kk.nvEtterRente - fl.nvEtterRente;
  sek.append(h("div", { class: "kort-rad" },
    casekort,
    kort("Kassekreditt", kk, (s.laanType ?? "kassekreditt") !== "fast", "Lån bare det som mangler hver måned. Betales ned av seg selv når oppgjørene kommer."),
    kort(fastNavn, fl, s.laanType === "fast", `${kr(fl.laanBelop)} tas opp ${fl.laanStart === 0 ? "før januar" : `ved slutten av ${mndNavn(fl.laanStart).toLowerCase()}`} og betales tilbake ved slutten av ${mndNavn(fl.laanSlutt).toLowerCase()}.${fl.restKreditt > 0 ? ` Det lånet ikke dekker (inntil ${kr(fl.restKreditt)}), går på kassekreditt.` : ""}`)),
    h("p", { class: "naa-linje" }, Math.abs(forskjell) < 1 ? "De to gir samme nåverdi etter rente." :
      [`Forskjellen er `, h("b", { class: "tall" }, kr(Math.abs(forskjell))), ` i nåverdi etter rente, i favør av ${forskjell > 0 ? "kassekreditt" : "fast lån"}. Jo tidligere et fast lån tas opp, jo flere måneder betaler dere rente på penger dere ikke trenger ennå.`]));

  // Måned for måned
  const rad = (navn, verdier, cls = "") => h("tr", { class: cls }, h("td", {}, navn), ...verdier.map(v => h("td", { class: `hoyre tall ${v < 0 ? "minus" : ""}` }, Math.round(v) === 0 ? h("span", { class: "svak" }, "0") : tall(v))));
  const nedbetalt = r.trekk.map((x, t) => Math.max(0, (t ? r.trekk[t - 1] : 0) - x));
  sek.append(h("h3", { class: "grenser-tittel" }, `Lånet måned for måned, ${r.laanType === "fast" ? fastNavn.toLowerCase() : "kassekreditt"}`),
    h("div", { class: "tabellramme" }, h("table", { class: "kontantstrom" },
      h("thead", {}, h("tr", {}, h("th", {}, "Kroner, ved månedsslutt"), ...r.saldo.map((_, t) => h("th", { class: "hoyre" }, MAANEDER[t] ?? `M${t}`)))),
      h("tbody", {},
        rad("Kontoen uten lån", r.saldo, "saldo"),
        rad("Mangler mot rammen", r.behovOver.map(x => -x)),
        ...(r.laanType === "fast" ? [rad("Fast lån", r.fastLaan), rad("Kassekreditt", r.kreditt)] : []),
        rad("Lånt i alt", r.trekk, "saldo"),
        rad("Betalt ned", nedbetalt),
        rad("Rente", r.renter.map(x => -x))))),
    fork("p", "liten svak laan-fot", `Renten er ${pst(s.laanRente ?? 0)} per år på det som er lånt ved månedsslutt, delt på 12. Nåverdi etter rente trekker fra rentene regnet om til dagens kroner. Lånet gjør valget mulig, ikke tryggere: blir salget lavere, må lånet bli større.`));
  return sek;
}

function padTil(arr, n) { const ut = arr.slice(); while (ut.length < n) ut.push(ut[ut.length - 1]); return ut; }

/* ---------- Saler ---------- */
function renderSaler(main, res) {
  const d = state.data;
  const sek = h("section", { class: "seksjon" },
    h("h2", {}, "Salene og vilkårene"),
    fork("p", "ingress", "Kapasitet er salgbare plasser per oppsett. Tomt felt betyr at salen ikke tilbyr oppsettet. Leien settes sammen av byggeklosser, så nye saler og nye vilkår kan legges inn uten å endre noe annet."),
    h("div", { class: "verktoylinje" },
      h("button", { type: "button", onclick: () => leggTilSal() }, "Legg til sal"),
      h("button", { type: "button", class: "stille", onclick: () => { const C = d.saler.find(x => x.id === "C") ?? d.saler[0]; leggTilSal(C); } }, "Legg til som kopi av C")));
  const liste = h("div", { class: "sal-liste" });
  for (const s of d.saler) liste.append(salKort(s, res));
  sek.append(liste);
  main.append(sek);
  main.append(h("section", { class: "seksjon" },
    h("h2", {}, "Lokalene i 2026, til sammenligning"),
    fork("p", "ingress", "Sceneskift delte 2026 mellom to rom (arkivet på nettsiden og oppgjørsfila). De seks minste konsertene gikk i Verkstedet, de seks største i Maskinhallen. Tallene er total publikumskapasitet inkludert fribilletter, ikke salgbare plasser. Ingen konsert var full: høyest var konsert 6 med 480 av 550."),
    h("div", { class: "kort-rad" }, ...LOKALER_2026.map(l => h("div", { class: "kort", style: "--c: var(--graa)" },
      h("h3", {}, l.navn),
      h("div", { class: "stor" }, String(l.kapasitet)),
      h("div", { class: "stor-etikett" }, "total kapasitet"),
      h("dl", {}, h("dt", {}, "Konserter i 2026"), h("dd", {}, String(d.program.filter(k => k.i2026?.lokale === l.navn).length)),
        h("dt", {}, "Solgte, snitt"), h("dd", {}, (() => { const ks = d.program.filter(k => k.i2026?.lokale === l.navn && k.salg2026 != null); return ks.length ? tall(ks.reduce((a, k) => a + k.salg2026, 0) / ks.length) : "0"; })())),
      fork("p", "notat", l.beskrivelse))))));
}

function salKort(s, res) {
  const d = state.data;
  const standard = SALER_2027.find(x => x.id === s.id);
  const erEndret = standard && JSON.stringify(stripp(s)) !== JSON.stringify(stripp(standard));
  const endre = (felt, verdi) => { s[felt] = verdi; reparer(); oppdater(); };
  const kapFelt = (o, navn) => h("label", { class: "felt" },
    h("span", {}, navn, o === "sitte" && s.sitteAntatt ? h("span", { class: "merke" }, "antatt") : null),
    h("input", { type: "number", min: 0, step: 10, value: s.kapasitet[o] ?? "", placeholder: "ingen", onchange: e => { s.kapasitet[o] = e.target.value === "" ? null : Math.max(0, Number(e.target.value)); reparer(); oppdater(); } }));
  const brukt = d.program.filter(k => k.salId === s.id).length;
  const r = res.altI[s.id];
  return h("article", { class: "sal", style: `--c: var(--${fargeFor(s)})` },
    h("div", { class: "bilde" },
      s.bilde ? h("img", { src: s.bilde, alt: `Bilde av ${s.navn}` }) : null,
      s.kilde ? h("div", { class: "kilde" }, "Bilde og opplysninger: ", h("a", { href: s.kilde, target: "_blank", rel: "noopener" }, s.kilde.replace(/^https?:\/\//, ""))) : null),
    h("div", { class: "tekst" },
      h("h3", {},
        h("input", { class: "kort", type: "text", value: s.kort ?? "", placeholder: "A", "aria-label": "Kort navn", maxlength: 3, onchange: e => endre("kort", e.target.value.trim()) }),
        h("input", { type: "text", value: s.navn, "aria-label": "Navn på salen", onchange: e => endre("navn", e.target.value.trim() || s.navn) }),
        h("select", { "aria-label": "Farge", onchange: e => endre("farge", e.target.value) }, ...FARGER.map(f => h("option", { value: f, selected: f === s.farge }, FARGENAVN[f]))),
        s.kunHelSesong ? h("span", { class: "merke" }, "kun hel sesong") : null),
      h("p", { class: "liten svak" }, `Alt i denne salen: nåverdi ${kr(nvVist(r))}, trenger ${kr(r.behov)}.`, fork("span", "", ` ${brukt ? `Valgt på ${brukt} ${brukt === 1 ? "konsert" : "konserter"} i egen plan.` : "Ikke valgt på noen konsert i egen plan."}`)),
      h("div", { class: "felt-rad" },
        kapFelt("staa", "Stående, plasser"), kapFelt("sitte", "Sittende, plasser"),
        h("label", { class: "avkryss" }, h("input", { type: "checkbox", checked: !!s.sitteAntatt, onchange: e => endre("sitteAntatt", e.target.checked) }), "Sitteplasser er antatt"),
        h("label", { class: "avkryss" }, h("input", { type: "checkbox", checked: !!s.kunHelSesong, onchange: e => endre("kunHelSesong", e.target.checked) }), "Kun hel sesong"),
        h("label", { class: "felt" },
          h("span", {}, "Lokaleeffekt på salget", h("span", { class: "merke" }, "følsomhet")),
          h("div", { class: "prosentfelt" },
            h("input", { type: "number", min: 0, max: 300, step: 5, value: Math.round((s.lokaleeffekt ?? 1) * 1000) / 10, "aria-label": "Lokaleeffekt i prosent", onchange: e => endre("lokaleeffekt", Math.max(0, Number(e.target.value) || 0) / 100) }),
            h("span", { class: "svak" }, "%")))),
      fork("p", "notat", "Lokaleeffekt: salget her i forhold til etterspørselen. 100 % er Majas premiss (lokalet påvirker ikke salget), 85 % betyr 15 % færre kjøpere når konserten er her. Taket i salen gjelder uansett. Gruppas egen følsomhet, som i arbeidsboka."),
      fork("label", "felt bred", h("span", {}, "Beskrivelse og kapasitetsnotat"),
        h("input", { type: "text", value: s.kapasitetNotat ?? s.beskrivelse ?? "", onchange: e => endre("kapasitetNotat", e.target.value) })),
      h("div", { class: "byggeklosser" },
        h("h4", {}, "Leie"),
        ...s.leie.map((b, i) => klossRad(s, b, i)),
        h("div", { class: "verktoylinje", style: "margin: 8px 0 0" },
          h("select", { "aria-label": "Ny byggekloss", onchange: e => { if (!e.target.value) return; s.leie.push(nyKloss(e.target.value)); e.target.value = ""; oppdater(); } },
            h("option", { value: "" }, "Legg til byggekloss"),
            h("option", { value: "perKonsert" }, "Fast beløp per konsert"),
            h("option", { value: "andel" }, "Andel av billettoppgjøret, med minimum"),
            h("option", { value: "engang" }, "Engangsbeløp for sesongen"),
            h("option", { value: "sesong" }, "Sesongleie med betalingsplan")))),
      h("div", { class: "handlinger" },
        erEndret ? h("button", { type: "button", class: "stille", onclick: () => { Object.assign(s, kopi(standard)); reparer(); oppdater(); } }, "Tilbake til casen") : null,
        h("button", { type: "button", class: "stille farlig", onclick: () => { if (d.saler.length <= 1) return alert("Minst én sal må være igjen."); if (confirm(`Fjerne ${s.navn}?${brukt ? ` ${brukt} konserter flyttes til en annen sal.` : ""}`)) { d.saler.splice(d.saler.indexOf(s), 1); reparer(); oppdater(); } } }, "Fjern salen"))));
}

/* ---------- Kontroll (7.12.2026) ----------
 * Speiler arket Kontroller i arbeidsboka. Del 1 regner casen på nytt og sammenligner med arbeidsbokas tall.
 * Del 2 regner samme tall på to måter med verdiene nå. Del 3 er rimeligheten: bunnen delt opp i postene.
 */
function renderKontroll(main) {
  const d = state.data;
  const mot = kontrollMotArbeidsboka(standardSesong());
  const naa = kontrollNaa(d.sesong, d.saler, d.program);
  const antall = mot.length + naa.rader.length, ok = mot.filter(k => k.ok).length + naa.rader.filter(k => k.ok).length;
  const merke = okk => h("span", { class: `kontroll-merke ${okk ? "ok" : "feil"}` }, okk ? "OK" : "Avvik");
  const salIder = ["A", "B", "C"];
  const navnPaa = id => d.saler.find(s => s.id === id)?.navn ?? standardSesong().saler.find(s => s.id === id)?.navn ?? id;

  main.append(h("section", { class: "seksjon" },
    h("h2", { id: "kontroll-topp", "data-meny": "Oversikt" }, "Kontroll"),
    fork("p", "ingress kontroll-ingress", "Konsertplan regner selv og leser ikke arbeidsboka. Derfor må den vise at den regner likt. Kontrollene er de samme som i arket Kontroller i arbeidsboka, og de regnes på nytt hver gang siden tegnes."),
    h("div", { class: `kontroll-sum ${ok === antall ? "ok" : "feil"}` }, `${ok} av ${antall} kontroller er OK`)));

  main.append(h("section", { class: "seksjon" },
    h("h2", { id: "kontroll-arbeidsboka", "data-meny": "Mot arbeidsboka" }, "1. Samme tall som arbeidsboka"),
    fork("p", "ingress kontroll-ingress", "Motoren regner casen slik oppgaven beskriver den, uansett hva gliderne står på nå, og sammenligner med tallene i arket Kontroller. Grensetestene er ytterpunktene: ingen solgte billetter, og fullt hus på alle konsertene."),
    h("div", { class: "tabellramme" }, h("table", { class: "kontroll" },
      h("thead", {}, h("tr", {}, h("th", {}, "Kontroll"), ...salIder.map(id => h("th", { class: "hoyre" }, `${id}: ${navnPaa(id)}`)), h("th", {}, "Arket Kontroller"), h("th", {}, ""))),
      h("tbody", {}, ...mot.map(k => h("tr", {},
        h("td", { class: "kontroll-navn" }, k.navn),
        ...salIder.map(id => { const p = k.per[id]; return h("td", { class: "hoyre tall" }, kr(p.konsertplan),
          p.ok ? null : h("div", { class: "minus liten" }, `arbeidsboka ${kr(p.arbeidsboka)}`)); }),
        h("td", { class: "svak" }, `rad ${k.rader}`),
        h("td", {}, merke(k.ok))))))),
    (() => { const g = grenseBehov(standardSesong()); const liste = k => salIder.map(id => `${id} ${kr(g[id][k])}`).join(", ");
      return h("p", { class: "kontroll-grense" }, h("strong", {}, "Finansieringsbehovet i ytterpunktene: "),
        `ingen salg gir ${liste("ingenSalg")}`, fork("span", "", ", fordi alt må betales og ingenting kommer inn"), `. Utsolgt hver kveld gir ${liste("utsolgt")}`,
        fork("span", "", ", fordi pakkene betales før billettpengene kommer. Arket Kontroller har netto for de samme ytterpunktene"), "."); })(),
    fork("p", "notat", "Arbeidsbokas tall ble også regnet uavhengig i Python. Alle tre gir samme svar på kronen (Excel og Python skiller seg med under 1 kr på nåverdien).")));

  const kol = naa.planer;
  main.append(h("section", { class: "seksjon" },
    h("h2", { id: "kontroll-naa", "data-meny": "Henger sammen nå" }, "2. Tallene henger sammen, med verdiene nå"),
    fork("p", "ingress kontroll-ingress", "Samme tall regnet på to måter skal bli like. Disse følger gliderne og forutsetningene, så de gjelder også for egne verdier. Tallet til venstre er den andre måten, tallet til høyre er det Konsertplan viser."),
    fork("p", "notat", "Netto per konsert (summert per konsert i stedet for per måned) og pakketesten er regnet uavhengig. Nåverdien (Excels NPV på samme kontantstrøm) og saldoen (siste måned mot samlet netto) er samme regning skrevet på en annen måte, også i arket Kontroller rad 10 til 12 og 25. De fanger skrivefeil i formlene, ikke feil i selve metoden."),
    h("div", { class: "tabellramme" }, h("table", { class: "kontroll" },
      h("thead", {}, h("tr", {}, h("th", {}, "Kontroll"), ...kol.map(p => h("th", { class: "hoyre" }, p.id === "egen" ? p.navn : `${p.id}: ${p.navn}`)), h("th", {}, "Arket Kontroller"), h("th", {}, ""))),
      h("tbody", {}, ...naa.rader.map(k => h("tr", {},
        h("td", { class: "kontroll-navn" }, k.navn),
        ...kol.map(p => { const x = k.per[p.id]; return h("td", { class: `hoyre tall${x.ok ? "" : " minus"}` }, `${tall(x.a)} = ${tall(x.b)}`); }),
        h("td", { class: "svak" }, `rad ${k.rader}`),
        h("td", {}, merke(k.ok)))))))));

  const ref = d.saler.some(s => s.id === state.referanse) ? state.referanse : "C";
  const res = beregnAlle(d.sesong, d.saler, d.program);
  const r = res.altI[ref] ?? res.altI[d.saler[0]?.id];
  const b = r ? bunnOppdelt(r) : null;
  const mnd = t => (d.sesong.maanedsnavn?.[t] ?? `måned ${t}`).toLowerCase();
  const rundt = v => kr(Math.round(v / 100) * 100);
  const rim = h("section", { class: "seksjon" },
    h("h2", { id: "kontroll-rimelighet", "data-meny": "Rimelighet" }, "3. Rimelighet: stemmer størrelsen?"));
  if (b && b.behov > 0) {
    const inn = b.oppgjor - b.leie;
    const navn = `${ref}: ${navnPaa(ref)}`;
    rim.append(
      fork("p", "ingress kontroll-ingress", `Finansieringsbehovet for ${navn} er ${kr(b.behov)}. Det er saldoen ved slutten av ${mnd(b.t)}, der den er lavest. Delt opp i postene betalt og kommet inn til da, kan tallet sjekkes i hodet mot casen:`),
      h("div", { class: "tabellramme kontroll-bunn" }, h("table", { class: "kontroll" }, h("tbody", {},
        h("tr", {}, h("td", {}, "Pakker betalt"), h("td", { class: "hoyre tall" }, rundt(b.pakke))),
        h("tr", {}, h("td", {}, "minus billettoppgjør inn, etter leie"), h("td", { class: "hoyre tall" }, "− " + rundt(inn))),
        h("tr", {}, h("td", {}, "pluss publikumsutgifter"), h("td", { class: "hoyre tall" }, "+ " + rundt(b.utgift))),
        Math.abs(b.annet) >= 1 ? h("tr", {}, h("td", {}, "pluss uforutsett og ekstra markedsføring"), h("td", { class: "hoyre tall" }, "+ " + rundt(b.annet))) : null,
        h("tr", { class: "sum" }, h("td", {}, "Omtrent"), h("td", { class: "hoyre tall" }, rundt(b.pakke - inn + b.utgift + b.annet))),
        h("tr", {}, h("td", { class: "svak" }, "Konsertplan"), h("td", { class: "hoyre tall svak" }, kr(b.behov)))))),
      fork("p", "notat", "Dette er ikke en uavhengig regning, men tallet delt opp i biter som er lette å kjenne igjen. I casen for C: pakkene for januar, februar og halve mars er 5 × 60 000 kr, og bare januaroppgjøret har kommet inn."));
  } else {
    rim.append(h("p", { class: "ingress kontroll-ingress" }, "Saldoen går aldri under null med verdiene nå, så det er ingen bunn å dele opp."));
  }
  main.append(rim);

  main.append(h("section", { class: "seksjon" },
    h("h2", { id: "kontroll-mer", "data-meny": "Skjulte antakelser" }, "Det kontrollene ikke sjekker"),
    fork("p", "ingress kontroll-ingress", `Kontrollene bekrefter regningen, ikke antakelsene. Tallene tar for gitt at salget blir som i 2026, at billettoppgjøret kommer ${(d.sesong.oppgjorEtter ?? 1) === 1 ? "måneden etter" : `${d.sesong.oppgjorEtter} måneder etter`}, at saldoen ved månedsslutt er det som trengs, og at det ikke er andre kostnader enn i casen. Antakelsene står i Forutsetninger og kan endres der.`),
    fork("p", "notat", "I tillegg kjøres automatiske tester i koden før hver ny versjon av Konsertplan publiseres. De krever samme tall som arbeidsboka på kronen, også i alle fem scenarioene og hele varmekartet.")));
}

function stripp(s) { const { bilde, kilde, beskrivelse, ...rest } = s; return rest; }

function nyKloss(type) {
  return { perKonsert: { type, belop: 10000, naar: "konsertmaaned" }, andel: { type, andel: 0.15, minimum: 5000, naar: "maanedEtter" },
           engang: { type, belop: 20000, tidspunkt: 0 }, sesong: { type, belop: 100000, plan: [{ tidspunkt: 0, andel: 0.5 }, { tidspunkt: 3, andel: 0.5 }] } }[type];
}

function klossRad(s, b, i) {
  const endre = (felt, verdi) => { b[felt] = verdi; oppdater(); };
  const felt = (navn, inp) => h("label", { class: "felt" }, h("span", {}, navn), inp);
  const naar = () => felt("Betales", h("select", { onchange: e => endre("naar", e.target.value) },
    h("option", { value: "maanedFoer", selected: b.naar === "maanedFoer" }, "måneden før"),
    h("option", { value: "konsertmaaned", selected: b.naar === "konsertmaaned" || !b.naar }, "i konsertmåneden"),
    h("option", { value: "maanedEtter", selected: b.naar === "maanedEtter" }, "måneden etter")));
  const tid = (verdi, ved) => h("select", { onchange: e => ved(Number(e.target.value)) }, ...MAANEDER.slice(0, 8).map((m, t) => h("option", { value: t, selected: t === verdi }, t === 0 ? "ved start (t0)" : m)));
  let innhold;
  if (b.type === "perKonsert") innhold = [h("b", {}, "Per konsert"), felt("Kroner", h("input", { type: "number", min: 0, step: 500, value: b.belop, onchange: e => endre("belop", Number(e.target.value) || 0) })), naar()];
  else if (b.type === "andel") innhold = [h("b", {}, "Andel av oppgjøret"), felt("Prosent", h("input", { type: "number", min: 0, max: 100, step: 1, value: Math.round(b.andel * 1000) / 10, onchange: e => endre("andel", (Number(e.target.value) || 0) / 100) })), felt("Minst per konsert", h("input", { type: "number", min: 0, step: 500, value: b.minimum ?? 0, onchange: e => endre("minimum", Number(e.target.value) || 0) })), naar()];
  else if (b.type === "engang") innhold = [h("b", {}, b.navn ?? "Engangsbeløp"), felt("Kroner", h("input", { type: "number", min: 0, step: 1000, value: b.belop, onchange: e => endre("belop", Number(e.target.value) || 0) })), felt("Betales", tid(b.tidspunkt ?? 0, v => endre("tidspunkt", v)))];
  else innhold = [h("b", {}, b.navn ?? "Sesongleie"), felt("Kroner i alt", h("input", { type: "number", min: 0, step: 1000, value: b.belop, onchange: e => endre("belop", Number(e.target.value) || 0) })),
    h("div", { class: "plan" }, ...(b.plan ?? []).map((p, j) => h("div", { class: "felt" }, h("span", {}, `Del ${j + 1}, prosent`), h("div", { style: "display:flex; gap:6px; align-items:center" },
      h("input", { type: "number", min: 0, max: 100, step: 5, value: Math.round(p.andel * 100), style: "width: 7ch", onchange: e => { p.andel = (Number(e.target.value) || 0) / 100; oppdater(); } }),
      tid(p.tidspunkt, v => { p.tidspunkt = v; oppdater(); }),
      b.plan.length > 1 ? h("button", { type: "button", class: "stille liten", onclick: () => { b.plan.splice(j, 1); oppdater(); } }, "fjern") : null)))),
    h("button", { type: "button", class: "stille liten", onclick: () => { b.plan.push({ tidspunkt: 0, andel: 0 }); oppdater(); } }, "Legg til del"),
    Math.abs((b.plan ?? []).reduce((a, p) => a + p.andel, 0) - 1) > 0.001 ? h("span", { class: "merke feil" }, "delene summerer ikke til 100 %") : null];
  return h("div", { class: "kloss" }, ...innhold, h("button", { type: "button", class: "stille liten farlig", onclick: () => { s.leie.splice(i, 1); oppdater(); } }, "Fjern"));
}

function leggTilSal(mal) {
  const d = state.data;
  const brukte = new Set(d.saler.map(s => s.id));
  let id = "D"; while (brukte.has(id)) id = String.fromCharCode(id.charCodeAt(0) + 1);
  const ny = mal ? { ...kopi(mal), id, kort: id, navn: `${mal.navn} (kopi)`, bilde: null, kilde: null }
                 : { id, kort: id, navn: "Ny sal", farge: FARGER[d.saler.length % FARGER.length], beskrivelse: "", kilde: null, bilde: null,
                     kapasitet: { staa: 400, sitte: 200 }, sitteAntatt: true, kapasitetNotat: "", kunHelSesong: false, leie: [nyKloss("perKonsert")] };
  d.saler.push(ny);
  oppdater();
}

/* ---------- Forutsetninger ---------- */
/* ---------- Spør: chatboten for Maja ----------
 * Språkmodellen forklarer, motoren regner (src/chat.js). Nøkkelen ligger bare i nettleserens lokale lager.
 * Samtalen ligger bare i minnet og forsvinner når siden lastes på nytt.
 */
/** Chatpanelet glir inn fra høyre og kan åpnes fra alle fanene med gaffarullen nede til høyre. */
function aapneChat() {
  if (!state.chatAapen) { state.chatAapen = true; renderChat(true); }
  else renderChat(true);
}
function lukkChat() {
  state.chatAapen = false;
  renderChat();
  if (location.hash === "#spor") history.replaceState(null, "", "#" + state.fane);
  document.getElementById("gaffarull").focus({ preventScroll: true });
}

function renderChat(fokus = false) {
  const panel = document.getElementById("chatpanel");
  const rull = document.getElementById("gaffarull");
  const c = state.chat;
  panel.classList.toggle("aapen", state.chatAapen);
  panel.inert = !state.chatAapen;
  panel.setAttribute("aria-hidden", String(!state.chatAapen));
  rull.setAttribute("aria-expanded", String(state.chatAapen));
  document.body.classList.toggle("chat-aapen", state.chatAapen);
  if (!state.chatAapen) return;
  const nokkel = lesNokkel();
  panel.replaceChildren(
    h("header", { class: "chatpanel-topp" },
      h("div", {},
        h("h2", { id: "chatpanel-tittel" }, "Spør om rådet"),
        h("p", { class: "liten" }, "Konsertplan regner, Claude fra Anthropic forklarer. «Hva om» prøves uten å endre planen din.")),
      h("button", { type: "button", class: "lukk", "aria-label": "Lukk", onclick: lukkChat }, "×")),
    nokkel ? chatFlate(c) : nokkelBoks());
  const logg = panel.querySelector(".chat-logg");
  if (logg) logg.scrollTop = logg.scrollHeight;
  if (fokus) requestAnimationFrame(() => panel.querySelector("#chat-felt:not([disabled]), #chat-nokkel")?.focus({ preventScroll: true }));
}

function nokkelBoks() {
  const felt = h("input", { type: "password", id: "chat-nokkel", autocomplete: "off", spellcheck: "false", placeholder: "Lim inn nøkkelen her" });
  const lagreN = () => { if (felt.value.trim()) { lagreNokkel(felt.value); renderChat(true); } };
  felt.addEventListener("keydown", e => { if (e.key === "Enter") lagreN(); });
  return h("div", { class: "chat-nokkel" },
    h("label", { for: "chat-nokkel" }, "Anthropic API-nøkkel"),
    h("div", { class: "chat-nokkel-rad" }, felt, h("button", { type: "button", class: "primaer", onclick: lagreN }, "Lagre i denne nettleseren")),
    h("p", { class: "liten svak" }, "Nøkkelen lagres bare i nettleserens lokale lager på denne maskinen og sendes bare til Anthropic. Den er aldri med i «Lagre»-fila. Hvert spørsmål koster litt på kontoen nøkkelen tilhører, så sett gjerne en brukergrense på nøkkelen."));
}

function chatFlate(c) {
  const t = tilstand(state.data);
  const logg = h("div", { class: "chat-logg", "aria-live": "polite" });
  if (!c.logg.length) logg.append(h("p", { class: "chat-tom svak" }, `Rådet nå: ${t.raadet.valg === "Avstå" ? "avstå" : t.raadet.valg}. Spør om hvorfor, eller om hva som skal til for at det snur.`));
  for (const m of c.logg) logg.append(chatMelding(m));
  if (c.venter) logg.append(h("div", { class: "chat-melding bot venter" }, h("span", { class: "svak" }, "Konsertplan regner og skriver svar")));
  const felt = h("textarea", { id: "chat-felt", rows: "2", placeholder: "Skriv et spørsmål, for eksempel: Hva om vi bare selger 85 %?", disabled: c.venter, "aria-label": "Spørsmål" });
  felt.value = c.utkast ?? "";
  felt.addEventListener("input", () => { c.utkast = felt.value; });
  const send = tekst => { tekst = (tekst ?? felt.value).trim(); if (tekst && !c.venter) { c.utkast = ""; sporModellen(tekst); } };
  felt.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  return h("div", { class: "chat" },
    logg,
    c.venter ? null : h("div", { class: "chat-forslag" }, ...chatForslag(t).map(f => h("button", { type: "button", class: "forslag-knapp", onclick: () => send(f) }, f))),
    h("form", { class: "chat-skjema", onsubmit: e => { e.preventDefault(); send(); } },
      felt, h("button", { type: "submit", class: "primaer", disabled: c.venter }, "Spør")),
    h("p", { class: "liten svak chat-bunn" }, "Nøkkelen er lagret i denne nettleseren. ",
      h("button", { type: "button", class: "stille liten", onclick: () => { glemNokkel(); renderChat(true); } }, "Glem nøkkelen"), " ",
      c.logg.length ? h("button", { type: "button", class: "stille liten", disabled: c.venter, onclick: () => { state.chat = { samtale: nySamtale(), logg: [], venter: false, utkast: "" }; renderChat(true); } }, "Tøm samtalen") : null));
}

function chatMelding(m) {
  if (m.rolle === "maja") return h("div", { class: "chat-melding maja" }, m.tekst);
  if (m.rolle === "feil") return h("div", { class: "chat-melding feil varsel" }, m.tekst);
  return h("div", { class: "chat-melding bot" },
    ...avsnitt(m.tekst).map(a => (a.type === "punkter" ? h("ul", {}, ...a.linjer.map(l => h("li", {}, l))) : h("p", {}, a.tekst))),
    m.avkortet ? h("p", { class: "liten svak" }, "Svaret ble kuttet fordi det ble for langt.") : null,
    ...m.kjoringer.map(chatRegnet));
}

/** Det Konsertplan regnet for et «hva om»: endringen, tallene før og etter, og knappen «Bruk i planen». */
function chatRegnet(k) {
  const utenfor = k.endringer.some(e => e.tekst.includes("utenfor casen")) || k.endringer.some(e => /^Sal, /.test(e.tekst));
  const rader = k.etter.valgene.filter(v => v.navn !== "Avstå").map(v => {
    const f = k.foer.valgene.find(x => x.navn === v.navn);
    const raad = v.navn === k.etter.raadet;
    return h("tr", { class: raad ? "raad" : "" },
      h("td", {}, v.navn, raad ? h("span", { class: "merke raad-merke" }, "rådet") : null),
      h("td", { class: `hoyre tall ${v.verdi_for_sceneskift_kr < 0 ? "minus" : ""}` }, f ? `${tall(f.verdi_for_sceneskift_kr)} → ` : "", h("b", {}, kr(v.verdi_for_sceneskift_kr))),
      h("td", { class: `hoyre tall ${v.holder_rammen_naa === false ? "minus" : ""}` }, f ? `${tall(f.maa_ha_klart_kr)} → ` : "", h("b", {}, kr(v.maa_ha_klart_kr))));
  });
  return h("div", { class: "chat-regnet" },
    h("p", { class: "chat-regnet-tittel" }, "Konsertplan regnet", utenfor ? h("span", { class: "merke varsel" }, "utenfor casen") : null),
    h("ul", { class: "liten" }, ...k.endringer.map(e => h("li", {}, `${e.tekst}: ${e.fra} → ${e.til}`))),
    h("div", { class: "tabellramme" }, h("table", { class: "chat-tabell" },
      h("thead", {}, h("tr", {}, h("th", {}, "Valg"), h("th", { class: "hoyre" }, "Verdi for Sceneskift"), h("th", { class: "hoyre" }, "Må ha klart"))),
      h("tbody", {}, ...rader))),
    h("p", { class: "liten" }, k.foer.raadet === k.etter.raadet ? `Rådet er fortsatt ${k.etter.raadet === "Avstå" ? "å avstå" : k.etter.raadet}.` : `Rådet snur: ${k.foer.raadet} → ${k.etter.raadet === "Avstå" ? "avstå" : k.etter.raadet}.`,
      " ",
      k.brukt ? h("span", { class: "svak" }, "Brukt i planen.")
        : h("button", { type: "button", class: "stille liten", onclick: () => { if (brukEndring(state.data, k.input)) { k.brukt = true; reparer(); oppdater(); } } }, "Bruk i planen")));
}

async function sporModellen(tekst) {
  const c = state.chat;
  const nokkel = lesNokkel();
  c.logg.push({ rolle: "maja", tekst });
  c.venter = true;
  renderChat();
  try {
    const svar = await spor(c.samtale, state.data, tekst, lagKall(nokkel));
    c.logg.push({ rolle: "bot", ...svar });
  } catch (e) {
    c.logg.push({ rolle: "feil", tekst: e.message || "Noe gikk galt." });
  } finally {
    c.venter = false;
    if (state.chat === c) renderChat(true);
  }
}

/** «måneden etter konserten», «i konsertmåneden» eller «2 måneder etter konserten». */
function oppgjorTekst(n = 1) {
  return n === 0 ? "i konsertmåneden" : n === 1 ? "måneden etter konserten" : `${n} måneder etter konserten`;
}

const FELT_SESONG = [
    ["billettpris", "Billettpris", "kr", "Oppgaveteksten: 350 kr per betalt billett, alle billetter i 2027", { step: 10 }],
    ["gebyr", "Billettgebyr", "kr", "Trekkes i oppgjøret fra Flytbillett, 10 kr per betalt billett", { step: 1 }],
    ["oppgjorEtter", "Billettoppgjøret kommer", "mnd etter", "Oppgaveteksten: Flytbillett gjør opp måneden etter konserten. 0 betyr samme måned", { step: 1, min: 0, max: 3 }],
    ["utgiftPerBillett", "Publikumsavhengig utgift", "kr", "10 kr per betalt billett, betalt i konsertmåneden", { step: 1 }],
    ["pakke", "Artist og produksjon, pakke", "kr", "Rigg & Ro: 60 000 kr per konsert, fast etter signering", { step: 1000 }],
    ["pakkeDel1Andel", "Del av pakken måneden før", "%", "Halvparten måneden før, resten i konsertmåneden", { step: 5, pst: true }],
    ["rente", "Realrente per år", "%", "Oppgaveteksten: 4 % real årsrente", { step: 0.5, pst: true }],
    ["ramme", "Startfinansiering, ramme", "kr", "Maja tror hun kan skaffe 250 000 kr, ikke avklart", { step: 10000, min: 0 }],
    ["etterspoerselsfaktor", "Etterspørsel i forhold til 2026", "%", "Majas premiss er 100 %. Samme glider som i Resultater", { step: 5, pst: true }],
    ["laanRente", "Rente på lån ut over rammen, per år", "%", "Gruppas antakelse (29.10.2026): kassekreditt uten sikkerhet. Ikke fra casen. Renten holdes utenfor nåverdien", { step: 1, pst: true }],
];
const FELT_UTENFOR = [
    ["barPerGjest", "Bar: omsetning per gjest", "kr", "Per betalt billett. Ikke i casen. Gjøres opp måneden etter, som billettene", { step: 10, min: 0, merke: "utenfor casen" }],
    ["barAndel", "Bar: Sceneskifts andel", "%", "Andelen av baromsetningen Sceneskift får. Avtales med salen", { step: 5, min: 0, pst: true, merke: "utenfor casen" }],
    ["uforutsett", "Uforutsette kostnader per konsert", "kr", "Det pakken ikke dekker, betalt i konsertmåneden. Casen: ingen andre kostnader", { step: 500, min: 0, merke: "utenfor casen" }],
    ["markedsforing", "Ekstra markedsføring for sesongen", "kr", "Fordelt likt på konsertene, betalt måneden før. Tenkt brukt med Høy etterspørsel: mer salg kommer sjelden av seg selv. Casen: ingen andre kostnader", { step: 1000, min: 0, merke: "utenfor casen" }],
];

/* ---------- Spor endringen (Bjartes gjennomgang 30.11.2026) ----------
 * Knappen ved hver endrede forutsetning åpner et panel over nesten hele siden med hele kjeden fra casens verdi til
 * verdien nå: forutsetningen, hver konsert, måned for måned, resultatet for salene og rådet. Tallene kommer fra
 * sporEndring i motoren. Tekstene under er hvordan regnestykket henger sammen (samme regler som arbeidsboka).
 */
const SPOR_HVORFOR = {
  billettpris: "Billettoppgjøret er billettpris minus gebyr per betalt billett, og kommer måneden etter konserten. C betaler 18 % av oppgjøret i leie (minst 7 500 kr), så leien i C følger med. A og B har fast leie.",
  gebyr: "Gebyret trekkes i billettoppgjøret, som kommer måneden etter konserten. Leien i C er 18 % av oppgjøret etter gebyr, så den følger med. A og B har fast leie.",
  oppgjorEtter: "Billettpengene er de samme, de kommer bare tidligere eller senere. Pakken og utgiftene betales som før, så jo senere oppgjøret kommer, jo lenger ligger Maja ute med pengene. Det endrer saldoen og finansieringsbehovet, og litt av nåverdien. Leien i C følger sin egen avtale (måneden etter konserten). Baren gjøres opp sammen med billettene.",
  utgiftPerBillett: "Utgiften betales per betalt billett i konsertmåneden. Den treffer alle salene, mest der det selges flest billetter.",
  pakke: "Pakken betales for hver av de tolv konsertene, halvparten måneden før og resten i konsertmåneden. Den betales før billettpengene kommer, så den senker også bunnen på kontoen.",
  pakkeDel1Andel: "Summen for pakken er den samme. Bare fordelingen mellom måneden før og konsertmåneden endres, så saldoen underveis og litt av nåverdien flytter seg.",
  rente: "Ingen betalinger endres. Bare diskonteringen, altså hva kronene senere i året er verdt i dag. Saldoen og finansieringsbehovet er de samme.",
  konvensjon: "Ingen betalinger endres. Bare måten månedene diskonteres på. Saldoen og finansieringsbehovet er de samme.",
  ramme: "Ingen betalinger endres. Rammen er grensen for hvor langt ned kontoen kan gå, så den avgjør bare hvilke valg som er lov.",
  etterspoerselsfaktor: "Billettene per konsert er salget i 2026 ganger faktoren, men aldri flere enn plassene i salen. Færre billetter gir lavere oppgjør (måneden etter), lavere publikumsutgift (samme måned) og lavere leie i C. Konserter som var fulle, taper mindre.",
  laanRente: "Ingen betalinger i casen endres. Renten gjelder bare lån ut over rammen (utenfor casen), så den endrer bare nåverdien etter rente for valg som trenger lån.",
  barPerGjest: "Sceneskift får omsetningen per gjest ganger sin andel, for hver betalt billett, gjort opp måneden etter som billettene. Utenfor casen.",
  barAndel: "Sceneskift får omsetningen per gjest ganger sin andel, for hver betalt billett, gjort opp måneden etter som billettene. Utenfor casen.",
  uforutsett: "Betales for hver konsert i konsertmåneden. Utenfor casen.",
  markedsforing: "Fordeles likt på de tolv konsertene og betales måneden før hver konsert. Utenfor casen.",
};
/** Tallene per konsert og betalingslinjene hver forutsetning går inn i (beregnPlan i motor.js). */
const SPOR_PAAVIRKER = {
  billettpris: { konsert: ["n", "billettnetto", "leie", "bidrag"], linjer: ["billetter", "leie"] },
  gebyr: { konsert: ["n", "billettnetto", "leie", "bidrag"], linjer: ["billetter", "leie"] },
  oppgjorEtter: { konsert: [], linjer: ["billetter", "bar"] },
  utgiftPerBillett: { konsert: ["n", "utgift", "bidrag"], linjer: ["utgift"] },
  pakke: { konsert: ["pakke", "bidrag"], linjer: ["pakke"] },
  pakkeDel1Andel: { konsert: ["pakke"], linjer: ["pakke"] },
  rente: { konsert: [], linjer: [] },
  konvensjon: { konsert: [], linjer: [] },
  ramme: { konsert: [], linjer: [] },
  etterspoerselsfaktor: { konsert: ["n", "billettnetto", "utgift", "leie", "bidrag"], linjer: ["billetter", "utgift", "leie"] },
  laanRente: { konsert: [], linjer: [] },
  barPerGjest: { konsert: ["n", "bar", "bidrag"], linjer: ["bar"] },
  barAndel: { konsert: ["n", "bar", "bidrag"], linjer: ["bar"] },
  uforutsett: { konsert: ["uforutsett", "bidrag"], linjer: ["uforutsett"] },
  markedsforing: { konsert: ["markedsforing", "bidrag"], linjer: ["markedsforing"] },
};
const KONVENSJON_NAVN = { aar: "(1 + r)^(t/12)", maaned: "(1 + r/12)^t" };

function sporDef(felt) {
  if (felt === "konvensjon") return { felt, navn: "Diskontering per måned", vis: v => KONVENSJON_NAVN[v] ?? v };
  const f = [...FELT_SESONG, ...FELT_UTENFOR].find(x => x[0] === felt);
  if (!f) return null;
  const [, navn, enhet, , o] = f;
  const vis = v => (o.pst ? `${(Math.round(v * 1000) / 10).toLocaleString("nb-NO")} %` : `${tall(v)} ${enhet}`);
  return { felt, navn, vis, pst: !!o.pst, enhet, min: o.min };
}

/* Glideren øverst i løypa (Bjarte 30.11): samme verdi som under Forutsetninger, så det du drar til står igjen når
 * panelet lukkes. Mens du drar, regnes bare løypa på nytt. Når du slipper, regnes hele siden. Område og steg per felt,
 * etterspørselen og pakken som gliderne i Resultater. */
const SPOR_GLIDER = {
  billettpris: [200, 500, 10], gebyr: [0, 40, 1], oppgjorEtter: [0, 3, 1], utgiftPerBillett: [0, 50, 1], pakke: [48000, 78000, 500],
  pakkeDel1Andel: [0, 1, 0.05], rente: [0, 0.12, 0.005], ramme: [100000, 500000, 5000], etterspoerselsfaktor: [0.5, 1.3, 0.01],
  laanRente: [0, 0.2, 0.005], barPerGjest: [0, 200, 5], barAndel: [0, 1, 0.05], uforutsett: [0, 20000, 500], markedsforing: [0, 60000, 1000],
};
/** Snarveier under glideren: verdiene scenarioene i arbeidsboka bruker for feltet (Basis og Samlet er dekket av de andre). */
function sporSnarveier(felt) {
  if (felt !== "etterspoerselsfaktor" && felt !== "pakke") return [];
  return SCENARIOER_2027.filter(sc => sc[felt] !== SESONG_2027[felt] && sc.navn !== "Samlet").map(sc => [sc[felt], sc.navn]);
}
let sporTegnPlan = 0;
function sporKontroll(def) {
  const s = state.data.sesong;
  const felt = def.felt;
  const casen = SESONG_2027[felt] ?? (felt === "konvensjon" ? "aar" : 0);
  const sett = v => { s[felt] = v; oppdater(); };
  const tilbake = h("button", { type: "button", class: "stille liten", onclick: () => sett(casen) }, "Tilbake til casen");
  if (felt === "konvensjon") {
    const knapper = Object.entries(KONVENSJON_NAVN).map(([k, navn]) =>
      h("button", { type: "button", class: "chip", onclick: () => sett(k) }, k === "aar" ? `Per år: ${navn}` : `Per måned: ${navn}`));
    const node = h("div", { class: "spor-kontroll" }, h("span", { class: "spor-kontroll-navn" }, "Velg"), h("div", { class: "chips" }, ...knapper), tilbake);
    const tegn = () => {
      knapper.forEach((b, i) => b.setAttribute("aria-pressed", String(Object.keys(KONVENSJON_NAVN)[i] === (s.konvensjon ?? "aar"))));
      tilbake.hidden = (s.konvensjon ?? "aar") === casen;
    };
    return { node, tegn };
  }
  const [min, max, steg] = SPOR_GLIDER[felt] ?? [0, Math.max(1, casen * 2), 1];
  const gang = def.pst ? 100 : 1;   // tallfeltet viser prosent som i Forutsetninger
  const naa = () => s[felt] ?? casen;
  const glider = h("input", { type: "range", min, max, step: steg, "aria-label": def.navn });
  const tallfelt = h("input", { type: "number", class: "spor-kontroll-tall", step: def.pst ? steg * 100 : steg, "aria-label": `${def.navn}, verdi` });
  glider.addEventListener("input", () => {
    s[felt] = Number(glider.value);
    tegn();
    cancelAnimationFrame(sporTegnPlan);
    sporTegnPlan = requestAnimationFrame(() => renderSpor());
  });
  glider.addEventListener("change", () => oppdater());
  tallfelt.addEventListener("change", () => {
    const v = Math.max(def.min ?? -Infinity, Number(tallfelt.value) || 0) / gang;
    sett(Math.round(v * 1e6) / 1e6);
  });
  const snarveier = sporSnarveier(felt).map(([v, navn]) =>
    h("button", { type: "button", class: "chip", onclick: () => sett(v) }, `${def.vis(v)} ${navn.toLowerCase()}`));
  const node = h("div", { class: "spor-kontroll" },
    h("span", { class: "spor-kontroll-navn" }, "Dra for å endre"),
    h("div", { class: "spor-kontroll-glider glider" }, glider, h("div", { class: "ende" }, h("span", {}, def.vis(min)), h("span", {}, `casen ${def.vis(casen)}`), h("span", {}, def.vis(max)))),
    h("label", { class: "spor-kontroll-felt" }, tallfelt, h("span", { class: "svak" }, def.pst ? "%" : def.enhet)),
    snarveier.length ? h("div", { class: "chips spor-snarveier", role: "group", "aria-label": "Verdier fra scenarioene" }, ...snarveier) : null,
    tilbake);
  const tegn = () => {
    const v = naa();
    if (document.activeElement !== glider) glider.value = v;
    if (document.activeElement !== tallfelt) tallfelt.value = Math.round(v * gang * 1000) / 1000;
    glider.style.setProperty("--fyll", `${Math.min(1, Math.max(0, (v - min) / (max - min))) * 100}%`);
    tilbake.hidden = Math.abs(v - casen) < 1e-9;
    snarveier.forEach((b, i) => b.setAttribute("aria-pressed", String(Math.abs(v - sporSnarveier(felt)[i][0]) < 1e-9)));
  };
  return { node, tegn };
}

function aapneSpor(felt) {
  state.spor = felt;
  state.sporSal = null;
  renderSpor();
}
function lukkSpor() {
  state.spor = null;
  renderSpor();
}

/** Endring fra foer til etter, med fortegn og farge. godt = true når økning er bra for Sceneskift. */
function endring(foer, etter, godt = true, enhet = "") {
  // Endringen regnes av de avrundede tallene, så den stemmer med tallene som vises (173 787 − 138 137 = 35 650)
  const diff = Math.round(etter) - Math.round(foer);
  if (diff === 0) return h("span", { class: "spor-diff svak" }, "uendret");
  const bra = diff > 0 === godt;
  return h("span", { class: `spor-diff tall ${bra ? "pluss" : "minus"}` }, `${diff > 0 ? "+" : "−"}${tall(Math.abs(diff))}${enhet}`);
}

function renderSpor() {
  let el = document.getElementById("spor-panel");
  const def = state.spor ? sporDef(state.spor) : null;
  if (!def) {
    el?.remove();
    document.body.classList.remove("spor-aapen");
    return;
  }
  const d = state.data;
  const s = d.sesong;
  const fra = SESONG_2027[def.felt] ?? (def.felt === "konvensjon" ? "aar" : 0);
  const sp = sporEndring(s, d.saler, d.program, def.felt, fra);
  const salNavn = x => (x.kort ? `${x.kort}: ${x.navn}` : x.navn);
  const valgNavn = id => (id === "avstaa" ? "Avstå" : id === "egen" ? "Egen plan" : salNavn(sp.saler.find(x => x.id === id) ?? { navn: id }));
  const valgChip = id => h("span", { class: `valg-chip${id === "avstaa" ? " avstaa" : ""}`, style: `--c: var(--${sp.saler.find(x => x.id === id)?.farge ?? "graa"})` }, h("span", { class: "prikk" }), valgNavn(id));
  if (!state.sporSal || !sp.saler.some(x => x.id === state.sporSal)) {
    state.sporSal = [sp.valgEtter, sp.valgFoer, "C"].find(id => sp.saler.some(x => x.id === id)) ?? sp.saler[0]?.id;
  }
  const valgt = sp.saler.find(x => x.id === state.sporSal);
  const lik = sp.fra === sp.til;
  // Andre forutsetninger som også avviker fra casen. De står som nå både før og etter, så «før» er ikke alltid casen
  const andre = [...FELT_SESONG, ...FELT_UTENFOR].map(f => f[0]).concat("konvensjon")
    .filter(f => f !== def.felt && (s[f] ?? 0) !== (SESONG_2027[f] ?? 0))
    .map(f => { const dd = sporDef(f); return `${dd.navn.toLowerCase()} ${dd.vis(s[f])}`; });
  if (d.saler.some(x => (x.lokaleeffekt ?? 1) !== 1)) andre.push("lokaleeffekt i en sal");
  if (d.program.some(k => k.pakkeAvvik)) andre.push("pakke per konsert");
  const andreTekst = lik
    ? (andre.length ? `Tallene under er med verdiene nå. Endret fra casen: ${andre.join(", ")}.` : "Alt er som i casen, så tallene under er casens tall.")
    : (andre.length ? `Før betyr verdien i casen for denne forutsetningen, med resten som nå. Også endret fra casen: ${andre.join(", ")}.` : "Alt annet er som i casen, så «før» er casen.");

  if (!el) {
    el = h("div", { id: "spor-panel", class: "spor-bakgrunn", onclick: e => { if (e.target === el) lukkSpor(); } });
    document.body.append(el);
  }
  document.body.classList.add("spor-aapen");
  const steg = (nr, tittel, ...innhold) => h("section", { class: "spor-steg" },
    h("div", { class: "spor-nr" }, String(nr)), h("div", { class: "spor-steg-innhold" }, h("h3", {}, tittel), ...innhold));

  const hode = h("header", { class: "spor-hode" },
    h("div", {},
      h("p", { class: "spor-over" }, lik ? "Løypa til rådet" : "Spor endringen"),
      lik ? h("h2", {}, def.navn, ": ", h("span", { class: "tall spor-ny" }, def.vis(sp.til)), h("span", { class: "spor-som-casen" }, " som i casen"))
        : h("h2", {}, def.navn, ": ", h("span", { class: "tall" }, def.vis(sp.fra)), " → ", h("span", { class: "tall spor-ny" }, def.vis(sp.til)))),
    h("div", { class: "spor-hode-hoyre" },
      h("div", { class: "chips", role: "group", "aria-label": "Sal som vises steg for steg" },
        ...sp.saler.map(x => h("button", { type: "button", class: "chip", "aria-pressed": String(x.id === valgt.id), onclick: () => { state.sporSal = x.id; renderSpor(); } }, x.type === "egen" ? "Egen plan" : `Alt i ${x.kort ?? x.navn}`))),
      h("button", { type: "button", class: "spor-lukk", onclick: lukkSpor, "aria-label": "Lukk" }, "Lukk ✕")));

  // Hva forutsetningen virker på, så løypa vises også når verdien er som i casen (Bjarte 30.11)
  const P = SPOR_PAAVIRKER[def.felt] ?? { konsert: [], linjer: [] };

  // 2. Per konsert
  const a = valgt.foer, b = valgt.etter;
  const MAAL = [
    ["n", "Billetter", true], ["billettnetto", "Billettoppgjør", true], ["utgift", "Publikumsutgift", false],
    ["pakke", "Pakke", false], ["leie", "Leie", false], ["bar", "Bar", true],
    ["uforutsett", "Uforutsett", false], ["markedsforing", "Markedsføring", false], ["bidrag", "Bidrag", true],
  ];
  const kolonner = MAAL.filter(([k]) => P.konsert.includes(k) || a.perKonsert.some((x, i) => Math.abs((x[k] ?? 0) - (b.perKonsert[i][k] ?? 0)) > 0.005));
  const sum = (liste, k) => liste.reduce((t, x) => t + (x[k] ?? 0), 0);
  const valgtNavn = valgt.type === "egen" ? "Egen plan, salen konsert for konsert" : `Alt i ${salNavn(valgt)}`;
  let konsertInnhold;
  if (!kolonner.length) {
    konsertInnhold = [h("p", { class: "spor-tekst" }, lik ? `${def.navn} påvirker ingen tall per konsert.` : "Ingenting endres per konsert.")];
  } else {
    const celle = (godt, v0, v1) => h("td", { class: "hoyre" }, h("div", { class: "tall spor-verdi" }, tall(v1)), lik ? null : endring(v0, v1, godt));
    konsertInnhold = [
      h("p", { class: "spor-tekst" }, `${valgtNavn}. ${lik ? "Kolonnene er tallene forutsetningen går inn i." : "Hver celle viser tallet nå og endringen fra før."}${valgt.id === "B" ? " Den faste leien i B betales for sesongen, ikke per konsert, og står under måned for måned." : ""}`),
      h("div", { class: "tabellramme" }, h("table", { class: "spor-tabell" },
        h("thead", {}, h("tr", {}, h("th", {}, "Konsert"), ...kolonner.map(([, navn]) => h("th", { class: "hoyre" }, navn)))),
        h("tbody", {}, ...b.perKonsert.map((x, i) => {
          const k = d.program[i];
          return h("tr", {}, h("td", {}, h("div", { class: "spor-konsert" }, h("span", { class: "spor-knr" }, `K${x.nr ?? i + 1}`), h("div", {}, h("b", {}, k?.artist ?? `Konsert ${x.nr}`), h("div", { class: "liten svak" }, MAANEDER[k?.maaned] ?? "")))),
            ...kolonner.map(([key, , godt]) => celle(godt, a.perKonsert[i][key] ?? 0, x[key] ?? 0)));
        })),
        h("tfoot", {}, h("tr", {}, h("td", {}, h("b", {}, "Sum")),
          ...kolonner.map(([key, , godt]) => h("td", { class: "hoyre" }, h("div", { class: "tall spor-verdi" }, h("b", {}, tall(sum(b.perKonsert, key)))), lik ? null : endring(sum(a.perKonsert, key), sum(b.perKonsert, key), godt))))))),
    ];
  }

  // 3 og 4. Hele sesongen som en resultatoppstilling, og resultatbroen fra casen til nå (Petter og Bjarte 3.12.2026)
  const foerSesong = { ...s, [def.felt]: sp.fra };
  const oa = sesongOppstilling(a, foerSesong), ob = sesongOppstilling(b, s);
  const foerNavn = andre.length ? "Før" : "Casen";
  const OPPSTILLING = [
    { del: "Inntekter" },
    { k: "billettinntekt", navn: "Billettinntekter", under: o => `${tall(o.billetter)} billetter × ${kr(o.pris)}` },
    { k: "gebyr", navn: "Billettgebyr" },
    { k: "bar", navn: "Bar (utenfor casen)" },
    { sum: "inntekter", navn: "Sum inntekter" },
    { del: "Kostnader" },
    { k: "utgift", navn: "Publikumsutgifter" },
    { k: "pakke", navn: "Artist og produksjon (pakken)" },
    { k: "leie", navn: valgt.type === "egen" ? "Leie av salene" : "Leie av salen" },
    { k: "uforutsett", navn: "Uforutsette kostnader (utenfor casen)" },
    { k: "markedsforing", navn: "Markedsføring (utenfor casen)" },
    { sum: "kostnader", navn: "Sum kostnader" },
    { sum: "netto", navn: "Sesongen samlet: inn minus ut", bunn: true },
  ].filter(r => !r.k || Math.abs(oa.linjer[r.k]) > 0.5 || Math.abs(ob.linjer[r.k]) > 0.5);
  const verdiAv = (o, r) => (r.k ? o.linjer[r.k] : o[r.sum]);
  const prosent = (v0, v1) => {
    const d0 = Math.round(v0), d1 = Math.round(v1);
    if (d0 === d1 || d0 === 0) return "";
    const p = ((d1 - d0) / Math.abs(d0)) * 100;
    return `${p > 0 ? "+" : "−"}${Math.abs(p).toLocaleString("nb-NO", { maximumFractionDigits: 1 })} %`;
  };
  const oppRad = (r, v0, v1, godt = true, kl = "") => h("tr", { class: kl },
    h("td", {}, r.bunn ? h("b", {}, r.navn) : r.navn, r.under ? h("div", { class: "liten svak" }, r.under(ob)) : null),
    h("td", { class: "hoyre tall" }, r.bunn || r.sum ? h("b", {}, tall(v1)) : tall(v1)),
    lik ? null : h("td", { class: "hoyre tall" }, tall(v0)),
    lik ? null : h("td", { class: "hoyre" }, endring(v0, v1, godt)),
    lik ? null : h("td", { class: "hoyre liten svak tall" }, prosent(v0, v1)));
  const kolonnerOpp = lik ? 2 : 5;
  const oppTabell = h("div", { class: "tabellramme" }, h("table", { class: "spor-tabell spor-oppstilling" },
    h("thead", {}, h("tr", {}, h("th", {}, "Kroner, hele sesongen"),
      h("th", { class: "hoyre" }, lik ? "Casen" : "Nå"), lik ? null : h("th", { class: "hoyre" }, foerNavn),
      lik ? null : h("th", { class: "hoyre" }, "Endring"), lik ? null : h("th", { class: "hoyre" }, "Endring i %"))),
    h("tbody", {},
      ...OPPSTILLING.map(r => r.del
        ? h("tr", { class: "spor-del" }, h("td", { colspan: kolonnerOpp }, r.del))
        : oppRad(r, verdiAv(oa, r), verdiAv(ob, r), true, r.bunn ? "spor-bunnlinje" : r.sum ? "spor-sum" : "")),
      h("tr", { class: "spor-del" }, h("td", { colspan: kolonnerOpp }, "Det rådet bygger på")),
      oppRad({ navn: "Nåverdi (4 % realrente)" }, oa.nv, ob.nv, true),
      oppRad({ navn: "Finansieringsbehov" }, oa.behov, ob.behov, false))));
  const sesongInnhold = [
    h("p", { class: "spor-tekst" }, `${valgtNavn}. Alle betalingene i sesongen lagt sammen, satt opp som en resultatoppstilling: inntektene, kostnadene og det som blir igjen. `,
      lik ? "Kostnadene står med minus." : `Kolonnene er nå, ${foerNavn.toLowerCase()} og endringen, som i en kvartalsrapport. Kostnadene står med minus, så en rød endring betyr mindre igjen.`),
    oppTabell,
    h("p", { class: "liten svak" }, "Modellen regner betalinger, ikke regnskap: tallene er det som går inn og ut av kontoen i sesongen. Nåverdien er de samme betalingene diskontert til tidspunkt null, så den er litt lavere enn summen."),
  ];
  const broDeler = OPPSTILLING.filter(r => r.k).map(r => ({ navn: r.navn.replace(/ \(.*\)$/, ""), verdi: Math.round(ob.linjer[r.k]) - Math.round(oa.linjer[r.k]) })).filter(x => x.verdi !== 0);
  let broInnhold;
  if (lik || !broDeler.length) {
    broInnhold = [h("p", { class: "spor-tekst" }, lik ? "Ingenting er endret fra casen ennå. Dra i glideren øverst, så viser broen hvordan sesongen samlet endrer seg, linje for linje." : `Ingen linjer endres, så sesongen samlet er fortsatt ${kr(ob.netto)}.`)];
  } else {
    const broSvg = svg(`Resultatbro fra ${kr(oa.netto)} til ${kr(ob.netto)}`);
    tegnBro(broSvg, { navn: foerNavn, verdi: Math.round(oa.netto) }, broDeler, { navn: "Nå", verdi: Math.round(ob.netto) });
    const dn = Math.round(ob.netto) - Math.round(oa.netto), dnv = Math.round(ob.nv) - Math.round(oa.nv);
    broInnhold = [
      h("p", { class: "spor-tekst" }, `Fra ${foerNavn.toLowerCase()} til nå, linje for linje. Grønt gir mer igjen, rødt mindre. Sesongen samlet går fra ${kr(oa.netto)} til `,
        h("b", {}, kr(ob.netto)), ` (${dn >= 0 ? "+" : "−"}${kr(Math.abs(dn))}).`),
      h("div", { class: "figur spor-bro" }, broSvg),
      h("p", { class: "liten svak" }, `Nåverdien endres med ${dnv >= 0 ? "+" : "−"}${kr(Math.abs(dnv))}, fra ${kr(oa.nv)} til ${kr(ob.nv)}. Den skiller seg litt fra endringen i sesongen samlet, fordi betalingene diskonteres etter når de kommer.`),
    ];
  }

  // 3. Måned for måned
  const LINJER = [["billetter", "Billettoppgjør"], ["utgift", "Publikumsutgift"], ["pakke", "Pakke"], ["leie", "Leie"], ["bar", "Bar"], ["uforutsett", "Uforutsett"], ["markedsforing", "Markedsføring"]];
  const T = Math.max(a.saldo.length, b.saldo.length);
  const ts = [...Array(T).keys()];
  const linjerEndret = LINJER.filter(([k]) => ts.some(t => Math.abs((b.linjer[k][t] ?? 0) - (a.linjer[k][t] ?? 0)) > 0.5));
  const linjer = LINJER.filter(([k]) => P.linjer.includes(k) || linjerEndret.some(([e]) => e === k));
  const bunn = r => r.saldo.indexOf(Math.min(...r.saldo));
  const bunnA = bunn(a), bunnB = bunn(b);
  const mndNavn = t => (s.maanedsnavn?.[t] ?? MAANEDER[t] ?? "").toLowerCase();
  const kontantEndret = linjerEndret.length > 0;
  const mndTabell = h("div", { class: "tabellramme" }, h("table", { class: "spor-tabell spor-mnd" },
    h("thead", {}, h("tr", {}, h("th", {}, "Kroner"), ...ts.map(t => h("th", { class: "hoyre" }, MAANEDER[t] ?? `M${t}`)))),
    h("tbody", {},
      ...linjer.map(([k, navn]) => h("tr", {}, h("td", {}, navn),
        ...ts.map(t => h("td", { class: "hoyre" }, h("div", { class: "tall" }, tall(b.linjer[k][t] ?? 0)), lik ? null : endring(a.linjer[k][t] ?? 0, b.linjer[k][t] ?? 0, true))))),
      !lik && kontantEndret ? h("tr", { class: "spor-saldo-foer" }, h("td", {}, "Saldo før"),
        ...ts.map(t => h("td", { class: `hoyre tall${t === bunnA ? " spor-bunn" : ""}` }, tall(a.saldo[t])))) : null,
      h("tr", { class: "spor-saldo" }, h("td", {}, h("b", {}, lik ? "Saldo" : "Saldo nå")),
        ...ts.map(t => h("td", { class: `hoyre tall${t === bunnB ? " spor-bunn" : ""}${b.saldo[t] < -(s.ramme ?? Infinity) ? " minus" : ""}` }, h("b", {}, tall(b.saldo[t]))))))));
  const rammeSetning = s.ramme != null ? ` Rammen er ${kr(s.ramme)}.` : "";
  let mndInnhold;
  if (lik) {
    mndInnhold = [h("p", { class: "spor-tekst" }, linjer.length ? "" : "Forutsetningen påvirker ingen betalinger. ",
      `Bunnen på kontoen er finansieringsbehovet: `, h("b", {}, `${kr(b.behov)} i ${mndNavn(bunnB)}`), `.${rammeSetning}`), mndTabell];
  } else if (kontantEndret) {
    mndInnhold = [
      h("p", { class: "spor-tekst" }, `Bunnen på kontoen er finansieringsbehovet: ${kr(a.behov)} i ${mndNavn(bunnA)} før, `,
        h("b", {}, `${kr(b.behov)} i ${mndNavn(bunnB)} nå`), ` (${b.behov >= a.behov ? "+" : "−"}${kr(Math.abs(b.behov - a.behov))}).`,
        bunnA !== bunnB ? " Bunnen har flyttet seg til en annen måned, fordi flere betalinger rekker å komme før pengene." : "", rammeSetning),
      mndTabell];
  } else {
    mndInnhold = [h("p", { class: "spor-tekst" }, `Ingen betalinger endres. Saldoen er den samme hver måned, og bunnen er fortsatt ${kr(b.behov)} i ${mndNavn(bunnB)}.`)];
  }

  // 4. Resultatet for alle salene
  const nvVisSpor = r => (def.felt === "laanRente" && r.laan > 0 ? r.nvEtterRente : r.nv);
  const holder = (behov, ramme) => ramme == null || behov <= ramme;
  const jaNei = ok => h("span", { class: ok ? "pluss" : "minus" }, ok ? "ja" : "nei");
  const foerLinje = (v0, v1, godt) => (lik ? null : h("div", { class: "liten svak tall" }, `før ${tall(v0)} `, endring(v0, v1, godt)));
  const resTabell = h("div", { class: "tabellramme" }, h("table", { class: "spor-tabell" },
    h("thead", {}, h("tr", {}, h("th", {}, "Valg"),
      h("th", { class: "hoyre" }, def.felt === "laanRente" ? "Nåverdi etter rente" : "Nåverdi"),
      h("th", { class: "hoyre" }, "Finansieringsbehov"),
      h("th", { class: "hoyre" }, "Behov ved lav etterspørsel", h("div", { class: "liten svak" }, Math.abs(sp.lavFoer - sp.lavEtter) > 1e-9 ? `${pst(sp.lavFoer)} → ${pst(sp.lavEtter)} av 2026` : `${pst(sp.lavEtter)} av 2026`)),
      h("th", { class: "hoyre" }, "Holder rammen nå og ved lav etterspørsel"))),
    h("tbody", {}, ...sp.saler.map(x => {
      const okA = holder(x.foer.behov, sp.rammeFoer) && holder(x.behovLavFoer, sp.rammeFoer);
      const okB = holder(x.etter.behov, sp.rammeEtter) && holder(x.behovLavEtter, sp.rammeEtter);
      return h("tr", { class: x.id === valgt.id ? "spor-valgt" : "", style: `--c: var(--${x.farge ?? "graa"})` },
        h("td", { class: "handling" }, h("span", { class: "prikk" }), x.type === "egen" ? "Egen plan" : `Alt i ${salNavn(x)}`),
        h("td", { class: "hoyre" }, h("div", { class: "tall spor-verdi" }, kr(nvVisSpor(x.etter))), foerLinje(nvVisSpor(x.foer), nvVisSpor(x.etter), true)),
        h("td", { class: "hoyre" }, h("div", { class: `tall spor-verdi${holder(x.etter.behov, sp.rammeEtter) ? "" : " minus"}` }, kr(x.etter.behov)), foerLinje(x.foer.behov, x.etter.behov, false)),
        h("td", { class: "hoyre" }, h("div", { class: `tall spor-verdi${holder(x.behovLavEtter, sp.rammeEtter) ? "" : " minus"}` }, kr(x.behovLavEtter)), foerLinje(x.behovLavFoer, x.behovLavEtter, false)),
        h("td", { class: "hoyre" }, okA === okB ? jaNei(okB) : [jaNei(okA), " → ", jaNei(okB)]));
    }))));

  // 5. Rådet. Regelen fra notatet, med lav etterspørsel fast på 80 % av 2026 som i arbeidsboka (Bjarte 30.11)
  const ramme = sp.rammeEtter;
  const rammeTekst = ramme == null ? "" : ` mot rammen på ${kr(ramme)}`;
  const lavLik = Math.abs(sp.lavEtter - (s.etterspoerselsfaktor ?? 1)) < 1e-9;   // salget nå er 80 % eller lavere
  const grunner = sp.saler.filter(x => x.type === "sal").map(x => {
    if (ramme == null) return null;
    if (x.etter.behov > ramme) return `${x.kort ?? x.navn} trenger ${kr(x.etter.behov)} allerede nå${rammeTekst}.`;
    if (x.behovLavEtter > ramme) return `${x.kort ?? x.navn} holder nå, men trenger ${kr(x.behovLavEtter)} ved lav etterspørsel${rammeTekst}.`;
    return `${x.kort ?? x.navn} holder ${lavLik ? "rammen" : "begge"}, med nåverdi ${kr(x.etter.nv)}.`;
  }).filter(Boolean);
  const krav = lavLik ? "holder rammen med salget nå" : "holder rammen både nå og ved lav etterspørsel";
  const vf = sp.valgFoer, ve = sp.valgEtter;
  const setning = lik
    ? (ve === "avstaa" ? `Rådet er Avstå: ingen av salene ${krav}.` : `Rådet er ${valgNavn(ve)}: høyest nåverdi blant valgene som ${krav}.`)
    : vf === ve
      ? `Rådet består: ${valgNavn(ve)}.`
      : ve === "avstaa" ? `Rådet snur til Avstå: ingen av salene ${krav}.`
        : `Rådet snur til ${valgNavn(ve)}: høyest nåverdi blant valgene som ${krav}.`;
  const raadInnhold = [
    h("p", { class: "spor-tekst" }, "Regelen fra beslutningsnotatet: høyest nåverdi blant valgene som holder rammen både med salget nå og ved lav etterspørsel, 80 % av 2026 (Lav etterspørsel i arbeidsboka, D14). Avstå gir 0 og holder alltid."),
    lavLik ? h("p", { class: "liten svak" }, `Salget nå er ${pst(s.etterspoerselsfaktor ?? 1)} av 2026, så de to kravene er det samme.`) : null,
    h("div", { class: "spor-raad" }, lik || vf === ve ? valgChip(ve) : [valgChip(vf), h("span", { class: "spor-pil" }, "→"), valgChip(ve)]),
    h("p", { class: "spor-tekst" }, h("b", {}, setning)),
    h("ul", { class: "spor-grunner" }, ...grunner.map(g => h("li", {}, g))),
  ];

  // Flaten og glideren beholdes mellom tegningene, så glideren kan dras mens løypa regnes på nytt
  let flate = el.firstElementChild;
  if (!flate || flate.dataset.felt !== def.felt) {
    const kontroll = sporKontroll(def);
    flate = h("div", { class: "spor-flate", role: "dialog", "aria-modal": "true", "data-felt": def.felt },
      h("div", { class: "spor-topp" }, h("header", { class: "spor-hode" }), kontroll.node), h("div", { class: "spor-kjede" }));
    flate.kontroll = kontroll;
    el.replaceChildren(flate);
  }
  flate.setAttribute("aria-label", lik ? "Løypa til rådet" : "Spor endringen");
  flate.querySelector(".spor-hode").replaceWith(hode);
  flate.kontroll.tegn();
  flate.querySelector(".spor-kjede").replaceChildren(
    steg(1, "Forutsetningen", h("p", { class: "spor-tekst" }, lik ? `${def.navn} står på ${def.vis(sp.til)}, som i casen. Dra i glideren for å se hva som skjer. Verdien endres også under Forutsetninger.` : `${def.navn} går fra ${def.vis(sp.fra)} i casen til ${def.vis(sp.til)}. Verdien står også slik under Forutsetninger.`), h("p", { class: "spor-tekst svak" }, SPOR_HVORFOR[def.felt] ?? ""), h("p", { class: andre.length ? "spor-merk" : "liten svak" }, andreTekst)),
    steg(2, "Hele sesongen", ...sesongInnhold),
    steg(3, lik ? "Fra casen til nå" : `Fra ${foerNavn.toLowerCase()} til nå`, ...broInnhold),
    steg(4, "Hver konsert", ...konsertInnhold),
    steg(5, "Måned for måned", ...mndInnhold),
    steg(6, "Resultatet for hver sal", resTabell),
    steg(7, "Rådet", ...raadInnhold));
}
/** Scenariovelgeren på én linje (Anbefaling og Forutsetninger): ett trykk setter salg og pakkepris. */
function scenarioChips(s) {
  const sc = aktivtScenario(s);
  return h("div", { class: "chips", role: "group", "aria-label": "Velg scenario" },
    ...s.scenarioer.map(x => h("button", { type: "button", class: `chip${x.oppside ? " oppside" : ""}`, "aria-pressed": String(x === sc), title: x.begrunnelse,
      onclick: () => { velgScenario(s, x); oppdater(); } }, x.navn)),
    sc ? null : h("span", { class: "chip egne" }, "Egne verdier"));
}

function renderForutsetninger(main) {
  const s = state.data.sesong;
  // Scenario øverst (7.12.2026, ønske fra gruppa): setter de to radene Etterspørsel og Pakkepris under
  const sc = aktivtScenario(s);
  main.append(h("section", { class: "kontrollrad scenario-rad", "aria-label": "Scenario" },
    scenarioChips(s),
    h("div", { class: "kontroll-hoyre liten svak tall" }, sc ? `${sc.navn}: ${pst(sc.etterspoerselsfaktor)} salg, ${kr(sc.pakke)} per konsert` : `${pst(s.etterspoerselsfaktor ?? 1)} salg, ${kr(s.pakke)} per konsert`)),
    fork("p", "notat scenario-notat", "Scenarioet setter to av forutsetningene under: etterspørselen i forhold til 2026 og pakkeprisen per konsert. Endrer du en av dem selv, står det «Egne verdier»."));
  const boks = h("div", { class: "forutsetninger" },
    h("div", { class: "rad hode" }, h("span", {}, "Forutsetning"), h("span", { class: "hoyre" }, "Verdi"), h("span", {}, "Enhet"), fork("span", "", "Kilde"), h("span")));
  const radFor = ([felt, navn, enhet, kilde, o]) => {
    const vis = v => o.pst ? Math.round(v * 1000) / 10 : v;
    const basis = SESONG_2027[felt];
    return h("div", { class: "rad" },
      h("label", { for: `f-${felt}` }, navn, o.merke ? h("span", { class: "merke varsel", style: "margin-left: 8px" }, o.merke) : null),
      h("input", { id: `f-${felt}`, type: "number", step: o.step, min: o.min, max: o.max, value: vis(s[felt] ?? 0), onchange: e => { const v = Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, Number(e.target.value) || 0)); s[felt] = o.pst ? v / 100 : v; oppdater(); } }),
      h("span", { class: "svak" }, enhet),
      fork("span", "liten svak", kilde),
      h("div", { class: "rad-knapper" },
        s[felt] !== basis ? h("button", { type: "button", class: "spor-knapp", onclick: () => aapneSpor(felt) }, "Spor endringen")
          : h("button", { type: "button", class: "spor-knapp lys", onclick: () => aapneSpor(felt) }, "Se løypa"),
        s[felt] !== basis ? h("button", { type: "button", class: "stille liten", onclick: () => { s[felt] = basis; oppdater(); } }, `Tilbake til casen (${vis(basis)} ${enhet})`)
          : h("span", { class: "liten svak" }, "Som i casen")));
  };
  for (const f of FELT_SESONG) boks.append(radFor(f));
  boks.append(h("div", { class: "rad" },
    h("label", { for: "f-konv" }, "Diskontering per måned"),
    h("select", { id: "f-konv", onchange: e => { s.konvensjon = e.target.value; oppdater(); } },
      h("option", { value: "aar", selected: s.konvensjon !== "maaned" }, "(1 + r)^(t/12)"),
      h("option", { value: "maaned", selected: s.konvensjon === "maaned" }, "(1 + r/12)^t")),
    h("span"), fork("span", "liten svak", "Arbeidsboka bruker (1 + r)^(t/12). Den andre gir litt lavere nåverdi"),
    h("div", { class: "rad-knapper" },
      s.konvensjon !== "aar" ? h("button", { type: "button", class: "spor-knapp", onclick: () => aapneSpor("konvensjon") }, "Spor endringen")
        : h("button", { type: "button", class: "spor-knapp lys", onclick: () => aapneSpor("konvensjon") }, "Se løypa"),
      s.konvensjon !== "aar" ? h("button", { type: "button", class: "stille liten", onclick: () => { s.konvensjon = "aar"; oppdater(); } }, "Tilbake til casen")
        : h("span", { class: "liten svak" }, "Som i casen"))));
  main.append(h("section", { class: "seksjon", id: "sesongen", "data-meny": "Forutsetningene" },
    h("h2", {}, "Forutsetningene for sesongen"),
    fork("p", "ingress", "Tallene fra Majas e-post og vedleggene. Alt kan endres, og alt kan settes tilbake. Faste 2026-kroner, før skatt og finansiering."),
    boks,
    fork("p", "notat", "Det som ikke kan endres her: strukturen i betalingene. Publikumsutgiften betales i konsertmåneden, og pakken i to deler. Når billettoppgjøret kommer, og hvor stor del av pakken som går måneden før, kan endres over. Det er slik casen er lagt opp, og slik arbeidsboka regner.")));
  // Utvidelser utenfor casen: standard 0, som gir casens tall
  main.append(h("section", { class: "seksjon", id: "utenfor-casen", "data-meny": "Utenfor casen" },
    h("h2", {}, "Utenfor casen"),
    fork("p", "ingress", "Oppgaveteksten sier at det utover postene over og lokaleleien ikke er andre inntekter eller kostnader. Derfor står disse på 0, som gir casens tall. Pakkepris per konsert endres i Programmet. Rådet viser hva hver av dem gjør med rådet."),
    h("div", { class: "forutsetninger" }, ...FELT_UTENFOR.map(radFor))));
  main.append(renderData());
}

/* ---------- Data (7.12.2026): rådataene bak forventet salg ----------
 * Den innebygde ordrefila renses én gang og huskes. En opplastet fil ligger bare i minnet (ikke i localStorage), og endrer
 * ingenting før man trykker «Bruk som forventet salg». Avstemmingen mot oppgjøret vises bare for den innebygde fila,
 * fordi oppgjørsfila hører til den.
 */
const GEBYR_2026 = 10;   // Flytbilletts gebyr per betalt billett i 2026 (oppgaveteksten). Brukes i avstemmingen
let innebygdCache = null;
function innebygdData() {
  if (!innebygdCache) {
    const res = rensOrdrer(ORDRER_2026_CSV);
    innebygdCache = { navn: ORDRER_2026_NAVN, innebygd: true, res, avstemt: avstemOppgjor(res.perKonsert, OPPGJOR_2026_CSV, GEBYR_2026) };
  }
  return innebygdCache;
}
const dataVis = { oppgjor: false, rader: false, oppgjorOpplastet: null, slag: "alle", konsert: "alle", opplastet: null, melding: null };
const kodeFor = nr => `K${String(nr).padStart(2, "0")}`;
/** Lastes casens egen fil opp igjen, regnes den som casens (K10 forklart, avstemming vises). Sammenligner innholdet uten BOM og linjeskiftform. */
const normTekst = s => String(s ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
const somCasen = (tekst, casens) => normTekst(tekst) === normTekst(casens);
const erCasen = k => k.innebygd || k.somCasen;
/** «Nullstill til 2027»: tilbake til casens filer og ingen filtre. */
function nullstillData() { Object.assign(dataVis, { oppgjor: false, rader: false, slag: "alle", konsert: "alle", opplastet: null, oppgjorOpplastet: null, melding: null }); }
/** Konserter med et salg i 2026 som forventet salg kan settes tilbake til (nye konserter har ikke det). */
const harSalg2026 = k => k.salg2026 != null;
const ent = (n, en, fler) => `${tall(n)} ${Math.abs(Math.round(n)) === 1 ? en : fler}`;   // «−1 billett», «−2 billetter»
const SLAG_NAVN = { ordre: "Ordre", refusjon: "Refusjon", fri: "Fribillett", avbrutt: "Avbrutt, tas bort", duplikat: "Duplikat, tas bort" };

async function lastOppOrdrer(fil) {
  try {
    const tekst = dekodCsv(new Uint8Array(await fil.arrayBuffer()));
    const res = rensOrdrer(tekst);
    if (res.feil) { dataVis.melding = { type: "feil", tekst: `${fil.name}: ${res.feil}` }; }
    else { dataVis.opplastet = { navn: fil.name, innebygd: false, somCasen: somCasen(tekst, ORDRER_2026_CSV), res }; dataVis.melding = null; dataVis.konsert = "alle"; }
  } catch (e) { dataVis.melding = { type: "feil", tekst: `Kunne ikke lese ${fil.name}: ${e.message}` }; }
  render();
  document.getElementById("data")?.scrollIntoView();
}

async function lastOppOppgjor(fil) {
  try {
    const tekst = dekodCsv(new Uint8Array(await fil.arrayBuffer()));
    const o = lesOppgjor(tekst, GEBYR_2026);
    if (o.feil) dataVis.melding = { type: "feil", tekst: `${fil.name}: ${o.feil}` };
    else { dataVis.oppgjorOpplastet = { navn: fil.name, innebygd: false, somCasen: somCasen(tekst, OPPGJOR_2026_CSV), tekst }; dataVis.melding = null; }
  } catch (e) { dataVis.melding = { type: "feil", tekst: `Kunne ikke lese ${fil.name}: ${e.message}` }; }
  render();
  document.getElementById("data")?.scrollIntoView();
}

function brukSomForventet(kilde) {
  let n = 0;
  const perNr = perKonsertNr(kilde.res);
  for (const k of state.data.program) {
    const p = perNr.get(k.nr);
    if (p) { k.forventetSalg = Math.max(0, p.betalte); n++; }
  }
  dataVis.melding = { type: "ok", tekst: `Forventet salg i Program er satt fra ${kilde.navn} for ${n} av ${state.data.program.length} konserter. Alle tallene i Konsertplan regner nå med det.` };
  oppdater();
}

function renderData() {
  const d = state.data;
  const kilde = dataVis.opplastet ?? innebygdData();
  const { res } = kilde, t = res.trinn;
  const res2 = beregnAlle(d.sesong, d.saler, d.program).egen;
  const sek = h("section", { class: "seksjon data-seksjon", id: "data", "data-meny": "Data" },
    h("h2", {}, "Data: billettsalget i 2026"),
    fork("p", "ingress data-ingress", "Forventet salg per konsert kommer fra ordreeksporten fra Flytbillett: én rad per ordre og refusjon. Her er fila, rensingen og summen per konsert, med de samme reglene som Power Query og arket Avstemming i arbeidsboka."));

  // Filene: ordrene og oppgjøret, hver med vis, last opp og tilbake til casens fil
  const oppgjorKilde = dataVis.oppgjorOpplastet ?? { navn: "flytbillett-oppgjor-sceneskift-2026.csv", innebygd: true, tekst: OPPGJOR_2026_CSV };
  const oppgjor = lesOppgjor(oppgjorKilde.tekst, GEBYR_2026);
  const filVelger = last => h("input", { type: "file", accept: ".csv,text/csv", hidden: true, onchange: e => { const f = e.target.files?.[0]; if (f) last(f); e.target.value = ""; } });
  const ordreInput = filVelger(lastOppOrdrer), oppgjorInput = filVelger(lastOppOppgjor);
  const avvikProgram = d.program.some(k => harSalg2026(k) && k.forventetSalg !== k.salg2026);
  const fillinje = (etikett, k, vis, antall, tilVis, lastOpp, input, tilbake) => h("div", { class: "data-fil" },
    h("div", { class: "data-fil-navn" }, h("span", { class: "svak" }, `${etikett}: `), h("strong", {}, k.navn),
      h("span", { class: "svak" }, k.innebygd ? " (casens fil)" : k.somCasen ? " (lastet opp, samme innhold som casens fil)" : " (lastet opp, bare i denne nettleseren)")),
    h("div", { class: "verktoylinje" },
      h("button", { type: "button", onclick: tilVis }, vis ? `Skjul ${etikett.toLowerCase()}` : `Vis ${etikett.toLowerCase()} (${tall(antall)} rader)`),
      h("button", { type: "button", onclick: () => input.click() }, lastOpp),
      k.innebygd ? null : h("button", { type: "button", class: "stille", onclick: tilbake }, "Tilbake til casens fil"),
      input));
  sek.append(h("div", { class: "data-kilde" },
    fillinje("Ordrene", kilde, dataVis.rader, t.rader, () => { dataVis.rader = !dataVis.rader; render(); document.getElementById("data-rader")?.scrollIntoView(); },
      "Last opp ny ordrefil (CSV)", ordreInput, () => { dataVis.opplastet = null; dataVis.melding = null; dataVis.konsert = "alle"; render(); }),
    fillinje("Oppgjøret", oppgjorKilde, dataVis.oppgjor, oppgjor.rader?.length ?? 0, () => { dataVis.oppgjor = !dataVis.oppgjor; render(); document.getElementById("data-oppgjor")?.scrollIntoView(); },
      "Last opp ny oppgjørsfil (CSV)", oppgjorInput, () => { dataVis.oppgjorOpplastet = null; dataVis.melding = null; render(); })));
  if (dataVis.melding) sek.append(h("p", { class: `data-melding ${dataVis.melding.type}` }, dataVis.melding.tekst));
  if (res.advarsler.length) sek.append(h("div", { class: "data-melding varsel" }, h("strong", {}, "Advarsler: "),
    ...res.advarsler.slice(0, 5).map(a => h("div", {}, a)), res.advarsler.length > 5 ? h("div", {}, `… og ${res.advarsler.length - 5} til.`) : null));

  // Rensingen trinn for trinn
  const rad = (tekst, rader, billetter, cls = "") => h("tr", { class: cls }, h("td", {}, tekst), h("td", { class: "hoyre tall" }, rader), h("td", { class: "hoyre tall" }, billetter));
  sek.append(h("h3", { class: "data-h3" }, "1. Rensingen, trinn for trinn"),
    h("div", { class: "tabellramme data-trapp" }, h("table", { class: "kontroll" },
      h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", { class: "hoyre" }, "Rader"), h("th", { class: "hoyre" }, "Billetter"))),
      h("tbody", {},
        rad("Rader i fila", tall(t.rader), ""),
        rad(`Ordrer (${tall(t.ordrerader)} rader), billetter i ordrene`, "", tall(t.billetterIOrdrene)),
        rad("− Avbrutte ordrer: aldri betalt", `− ${tall(t.avbrutte)}`, `− ${tall(t.avbrutteBilletter)}`),
        rad("− Duplikater: samme transaksjon to ganger", `− ${tall(t.duplikater)}`, `− ${tall(t.duplikatBilletter)}`),
        rad("= Rensede rader (Ordrer_renset i arbeidsboka)", tall(t.renset), "", "sum"),
        rad("− Refusjoner: negativt antall, trekkes fra", tall(t.refusjoner), `− ${tall(t.refusjonBilletter)}`),
        rad("− Fribilletter: plass, men ikke inntekt", tall(t.friRader), `− ${tall(t.friBilletter)}`),
        rad("= Betalte billetter", "", tall(t.betalte), "sum"),
        rad("Billettbeløp for de betalte", "", kr(t.belop))))));

  // Per konsert: fra ordrene til salget i planen
  // Avstemmingen vises når oppgjøret kan sammenlignes med ordrene: begge fra casen, eller et opplastet oppgjør.
  // En opplastet ordrefil mot casens oppgjør ville gitt falske avvik.
  const visAvstemming = !(!erCasen(kilde) && erCasen(oppgjorKilde));
  const begeCasen = erCasen(kilde) && erCasen(oppgjorKilde);
  const avstemt = visAvstemming ? (kilde.avstemt && oppgjorKilde.innebygd ? kilde.avstemt : avstemOppgjor(res.perKonsert, oppgjorKilde.tekst, GEBYR_2026)) : null;
  const avstemtNr = new Map(Object.values(avstemt ?? {}).map(a => [a.nr, a]));
  const perNr = perKonsertNr(res);
  const kjente = new Set(d.program.map(k => k.nr));
  const ukjente = Object.values(res.perKonsert).filter(p => !kjente.has(p.nr)).map(p => p.konsert);
  const hode = [h("th", {}, "Konsert"), h("th", { class: "hoyre" }, "Betalte i ordrene"),
    ...(visAvstemming ? [h("th", { class: "hoyre" }, "Oppgjøret"), h("th", {}, "Stemmer?")] : []),
    h("th", { class: "hoyre" }, "Forventet salg i Program"), h("th", { class: "hoyre" }, "Solgt i egen plan")];
  const rader = d.program.map((k, i) => {
    const kode = kodeFor(k.nr), p = perNr.get(k.nr), a = avstemtNr.get(k.nr), forklart = begeCasen ? FORKLARTE_AVVIK[kode] : null;
    const pk = res2.perKonsert[i];
    const stemmer = a ? (a.stemmer ? h("span", { class: "kontroll-merke ok" }, "Ja")
      : forklart ? h("span", { class: "data-forklart", title: forklart }, h("span", { class: "kontroll-merke forklart" }, ent(a.avvikBilletter, "billett", "billetter")), h("div", { class: "liten svak" }, forklart))
      : h("span", { class: "kontroll-merke feil" }, a.avvikBilletter ? ent(a.avvikBilletter, "billett", "billetter") : Math.abs(a.avvikBelop) >= 0.5 ? `${tall(a.avvikBelop)} kr` : ent(a.avvikFri, "fribillett", "fribilletter"))) : visAvstemming ? h("span", { class: "svak" }, "ikke i oppgjøret") : null;
    const ulik = p && p.betalte !== k.forventetSalg;
    return h("tr", {},
      h("td", {}, h("strong", {}, kode), " ", k.artist ?? ""),
      h("td", { class: "hoyre tall" }, p ? tall(p.betalte) : h("span", { class: "svak" }, "ikke i fila")),
      ...(visAvstemming ? [h("td", { class: "hoyre tall" }, a ? tall(a.betalte) : ""), h("td", {}, stemmer)] : []),
      h("td", { class: `hoyre tall${ulik ? " data-ulik" : ""}` }, tall(k.forventetSalg)),
      h("td", { class: "hoyre tall" }, pk ? tall(pk.n) : "", pk?.kappet ? h("span", { class: "liten svak" }, ` taket i ${pk.sal}`) : pk?.sal ? h("span", { class: "liten svak" }, ` i ${pk.sal}`) : null));
  });
  const sum = a => a.reduce((x, y) => x + y, 0);
  const fot = h("tr", { class: "sum" }, h("td", {}, "Sum"), h("td", { class: "hoyre tall" }, tall(sum(d.program.map(k => perNr.get(k.nr)?.betalte ?? 0)))),
    ...(visAvstemming ? [h("td", { class: "hoyre tall" }, tall(sum(d.program.map(k => avstemtNr.get(k.nr)?.betalte ?? 0)))), h("td", {}, `${d.program.filter(k => avstemtNr.get(k.nr)?.stemmer).length} av ${d.program.filter(k => avstemtNr.has(k.nr)).length}`)] : []),
    h("td", { class: "hoyre tall" }, tall(sum(d.program.map(k => k.forventetSalg)))), h("td", { class: "hoyre tall" }, tall(sum(res2.perKonsert.map(k => k.n)))));
  sek.append(h("h3", { class: "data-h3" }, "2. Per konsert: fra ordrene til salget i planen"),
    fork("p", "data-ingress", visAvstemming
      ? "Betalte billetter i ordrene sammenlignes med oppgjøret (gebyret delt på 10 kr per billett). Forventet salg i Program er Majas premiss: samme salg som i 2026. Solgt i planen er forventet salg med etterspørselen nå, men aldri mer enn det er plass til i salen."
      : "Den opplastede ordrefila avstemmes ikke mot casens oppgjør, fordi de gjelder ulike salg. Last opp oppgjøret som hører til, så vises avstemmingen. Gul kolonne: forventet salg i Program er ulikt det fila sier. «Bruk som forventet salg» setter det fra fila."),
    h("div", { class: "tabellramme" }, h("table", { class: "kontroll data-konserter" }, h("thead", {}, h("tr", {}, ...hode)), h("tbody", {}, ...rader, fot))));
  const knapper = h("div", { class: "verktoylinje" },
    dataVis.opplastet && d.program.some(k => perNr.has(k.nr)) ? h("button", { type: "button", class: "spor-knapp", onclick: () => brukSomForventet(dataVis.opplastet) }, "Bruk som forventet salg i Program") : null,
    avvikProgram ? h("button", { type: "button", class: "stille", onclick: () => { for (const k of d.program) if (harSalg2026(k)) k.forventetSalg = k.salg2026; dataVis.melding = { type: "ok", tekst: "Forventet salg er satt tilbake til salget i 2026, som i casen." }; oppdater(); } }, "Sett forventet salg tilbake til casen") : null);
  if (knapper.children.length) sek.append(knapper);
  const mangler = d.program.filter(k => !perNr.has(k.nr));
  if (ukjente.length || mangler.length) sek.append(h("p", { class: "data-melding varsel" },
    ukjente.length ? `Konserter i fila som ikke er i programmet, og som ikke brukes: ${ukjente.join(", ")}. ` : "",
    mangler.length ? `Konserter i programmet uten rader i fila, som beholder forventet salg: ${mangler.map(k => kodeFor(k.nr)).join(", ")}.` : ""));

  // Oppgjøret fra Flytbillett: fila som den er, pluss de to tallene avstemmingen bruker
  if (dataVis.oppgjor && oppgjor.rader) {
    const o = oppgjor;
    const tallKol = new Set(["Konsertmåned", "Total publikumskapasitet", "Fribilletter", "Registrert oppmøte", "Gebyr (kr)", "Utbetalt (kr)"]);
    sek.append(h("h3", { class: "data-h3", id: "data-oppgjor" }, "Oppgjøret fra Flytbillett"),
      fork("p", "data-ingress", `Fila ${oppgjorKilde.navn} slik den er, én rad per konsert. De to siste kolonnene er regnet her og brukes i avstemmingen over: billetter er gebyret delt på ${GEBYR_2026} kr per billett, og billettbeløpet er utbetalt pluss gebyret. Oppgjøret gir ${tall(o.rader.reduce((s, r) => s + r.billetter, 0))} billetter, ordrene ${tall(t.betalte)}.${begeCasen ? " Forskjellen er K10." : ""}`),
      h("div", { class: "tabellramme" }, h("table", { class: "data-rader data-oppgjor" },
        h("thead", {}, h("tr", {}, ...o.kolonner.map(k => h("th", { class: tallKol.has(k) ? "hoyre" : "" }, k)),
          h("th", { class: "hoyre data-regnet" }, "Billetter (gebyr / 10)"), h("th", { class: "hoyre data-regnet" }, "Billettbeløp (utbetalt + gebyr)"))),
        h("tbody", {}, ...o.rader.map(r => h("tr", { class: (begeCasen && FORKLARTE_AVVIK[r.konsert]) || (avstemt?.[r.konsert] && !avstemt[r.konsert].stemmer) ? "slag-refusjon" : "" },
          ...o.kolonner.map(k => h("td", { class: tallKol.has(k) ? "hoyre tall" : "tall" }, tallKol.has(k) && k !== "Konsertmåned" ? (tallFra(r.felt[k]) === null ? r.felt[k] : tall(tallFra(r.felt[k]))) : r.felt[k])),
          h("td", { class: "hoyre tall data-regnet" }, tall(r.billetter)), h("td", { class: "hoyre tall data-regnet" }, tall(r.belop))))))));
  }

  // Alle radene, med filter
  if (dataVis.rader) {
    const koder = [...new Set(res.rader.map(r => r.konsert))].sort();
    const synlige = res.rader.filter(r => (dataVis.slag === "alle" || r.slag === dataVis.slag) && (dataVis.konsert === "alle" || r.konsert === dataVis.konsert));
    const iKonsert = res.rader.filter(r => dataVis.konsert === "alle" || r.konsert === dataVis.konsert);   // tallene på knappene følger konserten
    const antallSlag = s => iKonsert.filter(r => r.slag === s).length;
    const filtre = h("div", { class: "data-filtre" },
      ...["alle", "ordre", "refusjon", "fri", "avbrutt", "duplikat"].map(s => h("button", { type: "button", class: `data-filter slag-${s}`, "aria-pressed": String(dataVis.slag === s), onclick: () => { dataVis.slag = s; render(); document.getElementById("data-rader")?.scrollIntoView(); } },
        s === "alle" ? `Alle (${tall(iKonsert.length)})` : `${SLAG_NAVN[s]} (${tall(antallSlag(s))})`)),
      h("select", { "aria-label": "Konsert", onchange: e => { dataVis.konsert = e.target.value; render(); document.getElementById("data-rader")?.scrollIntoView(); } },
        h("option", { value: "alle", selected: dataVis.konsert === "alle" }, "Alle konserter"),
        ...koder.map(k => h("option", { value: k, selected: dataVis.konsert === k }, k))));
    const kol = ["Linje", "Transaksjon", "Tidspunkt", "Konsert", "Type", "Status", "Billettype", "Kanal", "Antall", "Beløp", "I rensingen"];
    sek.append(h("h3", { class: "data-h3", id: "data-rader" }, "Ordrene: alle radene i fila"),
      h("p", { class: "data-ingress" }, `Viser ${tall(synlige.length)} av ${tall(res.rader.length)} rader.`, fork("span", "", " Linje er linjenummeret i CSV-fila (overskriften er linje 1), som i Excel. Rader som tas bort er gjennomstreket.")),
      filtre,
      h("div", { class: "tabellramme data-radramme" }, h("table", { class: "data-rader" },
        h("thead", {}, h("tr", {}, ...kol.map((k, i) => h("th", { class: i >= 8 && i <= 9 ? "hoyre" : "" }, k)))),
        h("tbody", {}, ...synlige.map(r => h("tr", { class: `slag-${r.slag}` },
          h("td", { class: "tall svak" }, String(r.linje)), h("td", {}, r.transaksjon), h("td", { class: "tall" }, r.tidspunkt), h("td", {}, r.konsert),
          h("td", {}, r.type, r.gjelder ? h("span", { class: "liten svak" }, ` ${r.gjelder}`) : null), h("td", {}, r.status), h("td", {}, r.billettype), h("td", {}, r.kanal),
          h("td", { class: "hoyre tall" }, tall(r.antall)), h("td", { class: "hoyre tall" }, tall(r.belop)), h("td", {}, SLAG_NAVN[r.slag])))))));
  }
  return sek;
}

document.addEventListener("DOMContentLoaded", init);


})();
