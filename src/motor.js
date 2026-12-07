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

export const NAAR = { konsertmaaned: 0, maanedEtter: 1, maanedFoer: -1 };

export function kapasitet(sal, oppsett) {
  const k = sal.kapasitet?.[oppsett];
  return typeof k === "number" && k > 0 ? k : null;
}

/** Antall betalte billetter for en konsert i en gitt sal og oppsett. */
export function billetter(sesong, konsert, sal, oppsett = konsert.oppsett) {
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
export function leieForKonsert(sesong, sal, n) {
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
export function fasteLeiebetalinger(sal) {
  const ut = [];
  for (const b of sal.leie ?? []) {
    if (b.type === "engang") ut.push({ tidspunkt: b.tidspunkt ?? 0, belop: b.belop, type: b.type });
    else if (b.type === "sesong") for (const p of b.plan ?? []) ut.push({ tidspunkt: p.tidspunkt, belop: b.belop * p.andel, type: b.type });
  }
  return ut;
}

/** Pakken for én konsert: sesongens pakke pluss konsertens avvik (utvidelse, standard 0). */
export function pakkeFor(sesong, konsert) {
  return (sesong.pakke ?? 0) + (konsert.pakkeAvvik ?? 0);
}

/** Barinntekt til Sceneskift per betalt billett: omsetning per gjest × Sceneskifts andel (utvidelse, standard 0). */
export function barTilSceneskift(sesong) {
  return (sesong.barPerGjest ?? 0) * (sesong.barAndel ?? 0);
}

/** Utvidelsene utenfor casen som er i bruk nå (ulik 0), til merknader i grensesnittet. */
export function utvidelserIBruk(sesong, program) {
  const ut = [];
  if (barTilSceneskift(sesong)) ut.push("bar");
  if (sesong.uforutsett) ut.push("uforutsett");
  if (sesong.markedsforing) ut.push("markedsforing");
  if (program.some(k => k.pakkeAvvik)) ut.push("pakkeAvvik");
  return ut;
}

export function fastLeieSum(sal) {
  return fasteLeiebetalinger(sal).reduce((s, p) => s + p.belop, 0);
}

function diskonteringsfaktor(sesong, t) {
  const r = sesong.rente ?? 0;
  if (t === 0) return 1;
  return sesong.konvensjon === "maaned" ? 1 / (1 + r / 12) ** t : 1 / (1 + r) ** (t / 12);
}

/** Siste tidspunkt på tidslinja for et program og de salene som brukes. */
export function sisteTidspunkt(program, salerIBruk, oppgjorEtter = 1) {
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
export function beregnPlan(sesong, saler, program, salVelger) {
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
export function laanPlan(sesong, saldo) {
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
export function oppsettForAltI(sal) {
  return kapasitet(sal, "staa") !== null ? "staa" : "sitte";
}
export function beregnAltI(sesong, saler, program, sal) {
  const oppsett = oppsettForAltI(sal);
  const tilpasset = program.map(k => (k.oppsett === oppsett ? k : { ...k, oppsett, oppsettByttet: true }));
  return beregnPlan(sesong, saler, tilpasset, () => sal);
}

/** Alle resultatene: «alt i <sal>» for hver sal, egen plan og avstå. */
export function beregnAlle(sesong, saler, program) {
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
export function aktivtScenario(sesong) {
  return (sesong.scenarioer ?? []).find(sc => lik(sc.etterspoerselsfaktor, sesong.etterspoerselsfaktor ?? 1) && lik(sc.pakke, sesong.pakke)) ?? null;
}

/** Setter scenarioets verdier på sesongen (endrer objektet) og returnerer det. */
export function velgScenario(sesong, scenario) {
  sesong.etterspoerselsfaktor = scenario.etterspoerselsfaktor;
  sesong.pakke = scenario.pakke;
  return sesong;
}

/** Alle resultatene for hvert scenario: [{ scenario, res }], der res er beregnAlle med scenarioets verdier. */
export function beregnScenarioer(sesong, saler, program) {
  return (sesong.scenarioer ?? []).map(scenario => ({ scenario, res: beregnAlle(velgScenario({ ...sesong }, scenario), saler, program) }));
}

/** Dyp kopi uten funksjoner, til lagring og «tilbake til casen». */
export const kopi = x => JSON.parse(JSON.stringify(x));

/* ---------- Hva snur rådet: grenser og beslutningsregler ----------
 * Grensene finnes med halveringssøk i motoren, ikke med datatabell og interpolasjon som i arbeidsboka.
 * Derfor kan en grense avvike med noen hundredels prosentpoeng fra arbeidsboka der kurven har en knekk
 * (en konsert treffer taket i salen) inne i et interpolasjonssteg.
 */

/** Handlingene som sammenlignes: alt i hver sal, egen plan når den blander, og avstå. hent(sesong) regner handlingen med en variant av sesongen. */
export function handlinger(sesong, saler, program) {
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
export function finnGrense(ok, lo, hi, iter = 45) {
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
export function grenser(sesong, saler, program) {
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
export const VARMEKART_SALG = Array.from({ length: 9 }, (_, i) => (70 + 5 * i) / 100);    // 70 % til 110 %
// Nr 52 (Petter 6.12): pakkeprisen nå står i midtraden, med 5 og 10 % over og under.
export const VARMEKART_PAKKE_ENDRING = [-0.1, -0.05, 0, 0.05, 0.1];
export const pakkerRundt = senter => VARMEKART_PAKKE_ENDRING.map(f => Math.round(senter * (1 + f)));
export const VARMEKART_PAKKE = pakkerRundt(60000);   // casen: 54 000 til 66 000, samme steg som arbeidsboka

/**
 * Rutenett for én handling: rader = pakkepris (standard: pakken nå ±5 og ±10 %), kolonner = etterspørselsfaktor. De andre forutsetningene som nå.
 * utfall per rute: "tap" (negativ nåverdi), "over" (pluss, men behovet over rammen) eller "holder" (pluss og innenfor rammen).
 * Returnerer null for avstå og for ukjent handling.
 */
export function varmekart(sesong, saler, program, handlingId, salg = VARMEKART_SALG, pakker = pakkerRundt(sesong.pakke)) {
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
export function beslutningsregler(sesong, saler, program) {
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
export const LAVERE_SALG = 0.8; // Lav etterspørsel i notatet og arbeidsboka (D14): 80 % av 2026

/** Sesongen i testen for lav etterspørsel: etterspørselen på 80 % av 2026, eller salget nå hvis det er lavere. */
export function lavSesong(sesong) {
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
export function raadet(sesong, saler, program) {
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
export function lokaleeffektGrense(sesong, saler, program, salId, motId) {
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
export function sesongOppstilling(r, sesong) {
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

export function sporEndring(sesong, saler, program, felt, fraVerdi) {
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
export const ARBEIDSBOKA_KONTROLL = [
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
export function kontrollMotArbeidsboka(casen) {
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
export function grenseBehov(casen) {
  const regn = f => beregnAlle({ ...casen.sesong, etterspoerselsfaktor: f }, casen.saler, casen.program).altI;
  const ingen = regn(0), full = regn(FULLT_HUS);
  return Object.fromEntries(casen.saler.map(s => [s.id, { ingenSalg: ingen[s.id].behov, utsolgt: full[s.id].behov }]));
}

/** Nåverdien regnet på nytt med månedsrente, slik NPV i Excel gjør det (arket Kontroller rad 10 til 12). */
export function naaverdiMedMaanedsrente(sesong, cf) {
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
export function kontrollNaa(sesong, saler, program) {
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
export function bunnOppdelt(r) {
  const t = r.saldo.indexOf(Math.min(...r.saldo));
  const til = linje => r.linjer[linje].slice(0, t + 1).reduce((a, b) => a + b, 0);
  return { t, pakke: -til("pakke"), oppgjor: til("billetter") + til("bar"), leie: -til("leie"), utgift: -til("utgift"),
           annet: -(til("uforutsett") + til("markedsforing")), behov: r.behov, saldo: r.saldo[t] };
}
