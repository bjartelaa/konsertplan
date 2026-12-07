// Rådata: lesing og rensing av Flytbilletts ordreeksport, og avstemming mot oppgjøret. Ingen DOM.
// Reglene er de samme som Power Query-spørringen Ordrer_renset og arket Avstemming i arbeidsboka (forstaelse.md kap. 3):
//   1. Avbrutte ordrer (Status «Avbrutt») tas bort. De ble aldri betalt.
//   2. Duplikater tas bort: samme transaksjon to ganger med helt like felt. Samme transaksjon med ulikt innhold
//      beholdes, men gir en advarsel (da er det ikke sikkert at det er en kopi).
//   3. Refusjoner står med negativt antall og trekkes fra salget for konserten.
//   4. Fribilletter (Billettype «Fribillett») gir plass, men ikke inntekt, og telles ikke som betalte.
//   Betalte billetter per konsert = summen av Antall for rensede rader som ikke er fribilletter.

export const ORDRE_KOLONNER = ["Transaksjon", "Konsertkode", "Type", "Status", "Billettype", "Antall", "Beløp (kr)"];

/** Bytes fra en opplastet fil til tekst. UTF-8 først, Windows-1252 hvis UTF-8 gir ugyldige tegn (Excel på Windows). */
export function dekodCsv(bytes) {
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  if (!utf8.includes("�")) return utf8;
  try { return new TextDecoder("windows-1252").decode(bytes); } catch { return utf8; }
}

/**
 * CSV-tekst til { kolonner, rader }. Skilletegn ; eller , (det som står i overskriften). Tåler BOM, \r\n,
 * felt i anførselstegn (også med skilletegn og linjeskift inni) og tomme rader som Excel lager (;;;;;).
 */
export function lesCsv(tekst) {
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
export function tallFra(v) {
  let s = String(v ?? "").replace(/[\s\u00A0\u202F]/g, "");
  if (s === "") return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
/** «K01» → 1. Koblingen mellom ordrene og programmet. */
export function kodeTilNr(kode) { const m = String(kode ?? "").match(/(\d+)/); return m ? Number(m[1]) : null; }

/**
 * Leser og renser en ordrefil. Returnerer { feil } hvis fila ikke er en ordreeksport.
 * Ellers: rader (med slag: ordre, refusjon, fri, avbrutt, duplikat), trinnene i rensingen, summer per konsert og advarsler.
 */
export function rensOrdrer(tekst) {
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
export function avstemOppgjor(perKonsert, oppgjorTekst, gebyrPerBillett) {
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
export function perKonsertNr(res) {
  const m = new Map();
  for (const p of Object.values(res.perKonsert)) {
    if (p.nr == null) continue;
    const f = m.get(p.nr);
    m.set(p.nr, f ? { ...f, betalte: f.betalte + p.betalte, belop: f.belop + p.belop, fri: f.fri + p.fri } : p);
  }
  return m;
}

export const OPPGJOR_KOLONNER = ["Arrangement", "Fribilletter", "Gebyr (kr)", "Utbetalt (kr)"];

/**
 * Oppgjørsfila som rader, med de to tallene avstemmingen bruker: billetter = gebyr / gebyr per billett,
 * billettbeløp = utbetalt + gebyr. Returnerer { feil } hvis fila ikke er et oppgjør.
 */
export function lesOppgjor(tekst, gebyrPerBillett) {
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
export const FORKLARTE_AVVIK = {
  K10: "Refusjon etter utbetalingen: RF-26-0023 (2 billetter, 12.06) kom etter at oppgjøret var betalt 09.06. Ordrene er riktige.",
};
