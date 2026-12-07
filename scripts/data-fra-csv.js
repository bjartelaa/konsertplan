// Legger CSV-filene i data/ inn i src/data-2026.js som tekst, så siden virker rett fra fil (file:// kan ikke hente filer).
// Kjør etter at en fil i data/ er byttet: node scripts/data-fra-csv.js, deretter node scripts/bygg.js
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rot = join(dirname(fileURLToPath(import.meta.url)), "..");
const les = f => readFileSync(join(rot, "data", f), "utf8");
const ut = [
  "// Generert av scripts/data-fra-csv.js fra data/*.csv. Rediger CSV-filene, ikke denne fila.",
  "// Flytbilletts ordreeksport og oppgjør for Sceneskift 2026, slik casen ga dem (MET3 AK2). Ingen personopplysninger.",
  `export const ORDRER_2026_NAVN = "flytbillett-ordrer-sceneskift-2026.csv";`,
  `export const ORDRER_2026_CSV = ${JSON.stringify(les("flytbillett-ordrer-sceneskift-2026.csv"))};`,
  `export const OPPGJOR_2026_CSV = ${JSON.stringify(les("flytbillett-oppgjor-sceneskift-2026.csv"))};`,
  "",
].join("\n");
writeFileSync(join(rot, "src", "data-2026.js"), ut);
console.log(`src/data-2026.js: ${ut.length.toLocaleString("nb-NO")} tegn`);
