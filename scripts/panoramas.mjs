// Calcula los panoramas de industrias (panorama_sector) una vez por día y los guarda en Workers KV (binding ESPEJO),
// para que el conector los entregue ya hechos. Calcularlos en vivo en Cloudflare lee varios archivos a la vez y puede
// pasarse del límite de CPU y memoria de un pedido (pasó el 19/12/2026 con petróleo y gas).
//
// Corre desde Argentina, porque lee los archivos originales de Energía y Minería: al final de scripts/espejo.mjs (tarea
// diaria) y después de cada publicación (npm run deploy). Usa el código compilado (dist/), así que el panorama es
// exactamente el que calcularía el conector. Solo sube lo que cambió, para cuidar el límite de escrituras gratuitas de KV.
//
// Uso: npm run panoramas            (calcula y sube)
//      npm run panoramas -- --prueba (calcula sin subir)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CARPETA = join(RAIZ, ".espejo");
const ESTADO = join(CARPETA, "panoramas.json");
const WRANGLER = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");
const PRUEBA = process.argv.includes("--prueba");

const { panorama, SECTOR_IDS, claveProvincia } = await import(new URL("../dist/sectores.js", import.meta.url));
const { leerArchivo } = await import(new URL("../dist/archivos.js", import.meta.url));
const { PREFIJO_PANORAMA, CLAVE_PANORAMAS } = await import(new URL("../dist/espejo.js", import.meta.url));
const VERSION = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")).version;
const servidor = readFileSync(join(RAIZ, "src", "server.ts"), "utf8").match(/const VERSION = "([^"]+)"/)?.[1];
if (servidor !== VERSION) throw new Error(`La versión de package.json (${VERSION}) no coincide con la de src/server.ts (${servidor}).`);

const PROVINCIAS = [
  "Buenos Aires", "Catamarca", "Chaco", "Chubut", "CABA", "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy", "La Pampa", "La Rioja",
  "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan", "San Luis", "Santa Cruz", "Santa Fe", "Santiago del Estero",
  "Tierra del Fuego", "Tucumán",
];

const log = (m) => console.log(`[${new Date().toLocaleTimeString("es-AR")}] ${m}`);
const namespaceId = () => readFileSync(join(RAIZ, "wrangler.toml"), "utf8").match(/binding = "ESPEJO"\s*\nid = "([0-9a-f]+)"/)[1];

// Cada archivo se baja una sola vez para todos los panoramas.
const leidos = new Map();
const leer = (url) => {
  if (!leidos.has(url)) leidos.set(url, leerArchivo({ url, filas: 300_000, contar: false, maxBytes: 20e6, timeoutMs: 120_000, remoto: false }));
  return leidos.get(url);
};

if (!existsSync(CARPETA)) mkdirSync(CARPETA);
const estado = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : {};
const subir = [];
let completos = 0;
const incompletos = [];

for (const sector of SECTOR_IDS) {
  const nacional = await panorama(sector, leer);
  // Si falta algún indicador del total del país, algo falló al leer: no se guarda el sector y el conector lo calcula en vivo.
  if (nacional.no_disponibles.length) {
    incompletos.push(`${sector}: ${nacional.no_disponibles.map((n) => n.indicador).join(", ")}`);
    continue;
  }
  completos++;
  const casos = [["", nacional]];
  for (const p of PROVINCIAS) casos.push([claveProvincia(p), await panorama(sector, leer, p)]);
  for (const [prov, valor] of casos) {
    const key = `${PREFIJO_PANORAMA}${sector}|${prov}`;
    const json = JSON.stringify(valor);
    // Solo el contenido decide si se sube: una versión nueva que calcula lo mismo no reescribe nada (el plan gratuito de KV
    // permite 1000 escrituras por día). La versión queda en la marca CLAVE_PANORAMAS, que se escribe en cada corrida.
    const sha = createHash("sha256").update(json).digest("hex");
    if (estado[key] !== sha) subir.push({ key, value: json, sha });
  }
}

log(`${completos} de ${SECTOR_IDS.length} sectores completos, ${subir.length} panoramas cambiaron.`);
for (const i of incompletos) log(`INCOMPLETO (se calcula en vivo): ${i}`);

if (!PRUEBA && completos > 0) {
  // La marca se escribe siempre: dice cuándo se verificó por última vez y con qué versión, aunque nada haya cambiado.
  const lote = [...subir.map(({ key, value }) => ({ key, value })), { key: CLAVE_PANORAMAS, value: JSON.stringify({ calculado: new Date().toISOString(), version: VERSION }) }];
  const archivo = join(CARPETA, "panoramas-lote.json");
  writeFileSync(archivo, JSON.stringify(lote));
  await run(process.execPath, [WRANGLER, "kv", "bulk", "put", archivo, "--namespace-id", namespaceId(), "--remote"], { cwd: RAIZ, maxBuffer: 10 * 1024 * 1024 });
  for (const { key, sha } of subir) estado[key] = sha;
  writeFileSync(ESTADO, JSON.stringify(estado, null, 1));
  log(`Subidos ${subir.length} panoramas y la marca de la corrida.`);
}
if (incompletos.length) process.exitCode = 1;
