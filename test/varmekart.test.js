import { test } from "node:test";
import assert from "node:assert/strict";
import { varmekart, VARMEKART_SALG, VARMEKART_PAKKE } from "../src/motor.js";
import { standardSesong } from "../src/standard-2027.js";

// Datatabellene i arbeidsboka, Usikkerhet del 2 (D28:J33, M28:S33 for A, rad 38 til 43 for B, rad 48 til 53 for C).
// Hentet 6.12.2026 fra Arbeidsbok/Sceneskift_AK2_modell.xlsx. Rader = etterspørsel, kolonner = pakkepris.
const ARBEIDSBOKA = {"A": {"salg": [0.6, 0.7, 0.8, 0.9, 1, 1.1], "pakke": [54000, 57000, 60000, 63000, 66000, 69000, 72000], "nv": [[-102404, -138053, -173702, -209352, -245001, -280650, -316300], [-24710, -60360, -96009, -131658, -167308, -202957, -238606], [39334, 3685, -31964, -67614, -103263, -138912, -174562], [84208, 48559, 12909, -22740, -58389, -94039, -129688], [122623, 86974, 51324, 15675, -19974, -55624, -91273], [151943, 116293, 80644, 44995, 9345, -26304, -61954]], "behov": [[279280, 312280, 345280, 378280, 411280, 444280, 477280], [236030, 261130, 294130, 327130, 360130, 393130, 426130], [223200, 238200, 253200, 285080, 318080, 351080, 384080], [212560, 227560, 242560, 257560, 285410, 318410, 351410], [201900, 216900, 231900, 246900, 261900, 286400, 319400], [191210, 206210, 221210, 236210, 251210, 266210, 296630]]}, "B": {"salg": [0.6, 0.7, 0.8, 0.9, 1, 1.1], "pakke": [54000, 57000, 60000, 63000, 66000, 69000, 72000], "nv": [[-156924, -192574, -228223, -263872, -299522, -335171, -370820], [-47078, -82727, -118376, -154026, -189675, -225324, -260974], [62769, 27120, -8529, -44179, -79828, -115477, -151127], [172616, 136967, 101317, 65668, 30019, -5631, -41280], [272692, 237043, 201394, 165744, 130095, 94446, 58796], [363024, 327374, 291725, 256076, 220426, 184777, 149128]], "behov": [[385840, 406840, 427840, 450760, 483760, 516760, 549760], [357980, 378980, 399980, 420980, 441980, 462980, 483980], [330120, 351120, 372120, 393120, 414120, 435120, 456120], [302260, 323260, 344260, 365260, 386260, 407260, 428260], [274100, 295100, 316100, 337100, 358100, 379100, 400100], [270630, 279630, 291150, 308760, 329760, 350760, 371760]]}, "C": {"salg": [0.6, 0.7, 0.8, 0.9, 1, 1.1], "pakke": [54000, 57000, 60000, 63000, 66000, 69000, 72000], "nv": [[-109311, -144960, -180610, -216259, -251908, -287558, -323207], [-17504, -53153, -88802, -124452, -160101, -195750, -231400], [73456, 37807, 2157, -33492, -69141, -104791, -140440], [163571, 127921, 92272, 56623, 20973, -14676, -50326], [245085, 209436, 173787, 138137, 102488, 66839, 31189], [318663, 283013, 247364, 211715, 176065, 140416, 104767]], "behov": [[259481, 292481, 325481, 358481, 391481, 424481, 457481], [221753, 242753, 266617, 299617, 332617, 365617, 398617], [204002, 219361, 240361, 261361, 282361, 307610, 340610], [195026, 210026, 225026, 240026, 259180, 280180, 301180], [186696, 201696, 216696, 231696, 246696, 261696, 278344], [178366, 193366, 208366, 223366, 238366, 253366, 268366]]}};

test("varmekart: treffer datatabellene i arbeidsboka for A, B og C (innen 1 kr)", () => {
  const d = standardSesong();
  for (const [id, t] of Object.entries(ARBEIDSBOKA)) {
    const kart = varmekart(d.sesong, d.saler, d.program, id, t.salg, t.pakke);
    t.salg.forEach((x, i) => t.pakke.forEach((p, j) => {
      const rute = kart[j][i];
      assert.ok(Math.abs(rute.nv - t.nv[i][j]) <= 1, `${id} NV ved ${x} og ${p}: ${rute.nv} mot ${t.nv[i][j]}`);
      assert.ok(Math.abs(rute.behov - t.behov[i][j]) <= 1, `${id} behov ved ${x} og ${p}: ${rute.behov} mot ${t.behov[i][j]}`);
    }));
  }
});

test("varmekart: utfall i scenarioene for C (rammen 250 000)", () => {
  const d = standardSesong();
  const kart = varmekart(d.sesong, d.saler, d.program, "C");
  const rute = (x, p) => kart[VARMEKART_PAKKE.indexOf(p)][VARMEKART_SALG.findIndex(v => Math.abs(v - x) < 1e-9)];
  assert.equal(rute(1, 60000).utfall, "holder");
  assert.equal(rute(0.8, 60000).utfall, "holder");   // NV 2 157, behov 240 361
  assert.equal(rute(1, 66000).utfall, "holder");     // behov 246 696
  assert.equal(rute(0.8, 66000).utfall, "tap");      // samlet
  assert.equal(rute(0.8, 63000).utfall, "tap");      // pakke 63 000 ved 80 % gir tap
});

test("varmekart: B er over rammen selv med pluss, avstå gir null", () => {
  const d = standardSesong();
  const kart = varmekart(d.sesong, d.saler, d.program, "B");
  assert.ok(kart.flat().every(r => r.utfall !== "holder"));
  assert.equal(kart[VARMEKART_PAKKE.indexOf(60000)][VARMEKART_SALG.indexOf(1)].utfall, "over");
  assert.equal(varmekart(d.sesong, d.saler, d.program, "avstaa"), null);
});

test("varmekart: aksene er 70 til 110 % og 54 000 til 66 000 (nr 50)", () => {
  assert.equal(VARMEKART_SALG.length, 9);
  assert.equal(VARMEKART_SALG[0], 0.7);
  assert.equal(VARMEKART_SALG.at(-1), 1.1);
  assert.ok(VARMEKART_SALG.includes(0.8) && VARMEKART_SALG.includes(1));
  assert.deepEqual(VARMEKART_PAKKE, [54000, 57000, 60000, 63000, 66000]);
});

test("nr 50: rutene som er tatt bort, har samme farge for alle salene", () => {
  const d = standardSesong();
  const alleSalg = Array.from({ length: 13 }, (_, i) => (60 + 5 * i) / 100);
  const allePakker = [54000, 57000, 60000, 63000, 66000, 69000, 72000];
  for (const id of ["A", "B", "C"]) {
    const kart = varmekart(d.sesong, d.saler, d.program, id, alleSalg, allePakker);
    // De to øverste radene, innenfor søylene som står igjen (70 til 110 %): aldri grønn.
    // (C er grønn ved 69 000 med 115 % salg eller mer, men de søylene er også tatt bort.)
    assert.ok(kart.slice(5).flatMap(rad => rad.slice(2, 11)).every(r => r.utfall !== "holder"), `${id}: grønn i de to øverste radene`);
    // I radene som står igjen: 60 og 65 % er alltid tap, og 115 og 120 % har samme utfall som hverandre i hele kolonnen
    const igjen = kart.slice(0, 5);
    assert.ok(igjen.every(rad => rad[0].utfall === "tap" && rad[1].utfall === "tap"), `${id}: 60 eller 65 % er ikke tap`);
    const hoyre = igjen.flatMap(rad => [rad[11].utfall, rad[12].utfall]);
    assert.ok(hoyre.every(u => u === hoyre[0]), `${id}: 115 og 120 % har ulike farger`);
  }
});

test("nr 51: billettpris og uforutsette kostnader farger kartet på nytt", () => {
  const d = standardSesong();
  const ruteC = (endring, x, p) => {
    const kart = varmekart({ ...d.sesong, ...endring }, d.saler, d.program, "C");
    return kart[VARMEKART_PAKKE.indexOf(p)][VARMEKART_SALG.findIndex(v => Math.abs(v - x) < 1e-9)];
  };
  // Billettpris 5 % ned (332,50 kr) gir NV C 126 440 i følsomhetstabellen i arbeidsboka (Usikkerhet L139)
  assert.equal(Math.round(ruteC({ billettpris: 332.5 }, 1, 60000).nv), 126440);
  const antall = (endring, utfall) => varmekart({ ...d.sesong, ...endring }, d.saler, d.program, "C").flat().filter(r => r.utfall === utfall).length;
  assert.ok(antall({ billettpris: 320 }, "tap") > antall({}, "tap"), "lavere pris gir flere røde");
  assert.ok(antall({ billettpris: 380 }, "holder") > antall({}, "holder"), "høyere pris gir flere grønne");
  assert.ok(antall({ uforutsett: 10000 }, "tap") > antall({}, "tap"), "kostnad gir flere røde");
});

test("nr 52: pakkeprisen nå står i midten, med 5 og 10 % over og under", async () => {
  const { pakkerRundt } = await import("../src/motor.js");
  assert.deepEqual(pakkerRundt(60000), [54000, 57000, 60000, 63000, 66000]);
  assert.deepEqual(pakkerRundt(66000), [59400, 62700, 66000, 69300, 72600]);
  const d = standardSesong();
  // Kartet følger pakken nå: med 66 000 er midtraden 66 000, og ruta ved 80 % er det samlede scenarioet
  const kart = varmekart({ ...d.sesong, pakke: 66000 }, d.saler, d.program, "C");
  const midt = kart[2][VARMEKART_SALG.findIndex(v => Math.abs(v - 0.8) < 1e-9)];
  assert.equal(midt.pakke, 66000);
  assert.equal(Math.round(midt.nv), -69141);   // NV C i Samlet, som Usikkerhet G16 i arbeidsboka
  assert.equal(Math.round(midt.behov), 282361);
});
