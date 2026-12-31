// Calcula los panoramas de industrias (panorama_sector) una vez por día y los guarda en Workers KV (binding ESPEJO),
// para que el conector los entregue ya hechos. Calcularlos en vivo en Cloudflare lee varios archivos a la vez y puede
// pasarse del límite de CPU y memoria de un pedido (pasó el 19/12/2026 con petróleo y gas).
//
// Corre desde Argentina, porque lee los archivos originales de Energía y Minería: al final de scripts/espejo.mjs (tarea
// diaria) y después de cada publicación (npm run deploy). Usa el código compilado (dist/), así que el panorama es
// exactamente el que calcularía el conector. Solo sube lo que cambió, para cuidar el límite de escrituras gratuitas de KV.
//
// De dónde lee: los archivos de Energía y Economía salen de la copia diaria en KV (scripts/espejo.mjs), la misma que entrega
// el conector, si la última corrida de la copia tiene menos de 36 horas. Así no se baja dos veces el mismo archivo de un
// servidor inestable (el 20/12/2026 la segunda descarga de precios en surtidor falló y el sector quedó incompleto). Si no hay
// copia al día, se lee el original. Cada lectura que falla se reintenta 2 veces más contra el original y el motivo queda anotado.
//
// Registro de proveedores: su portal (datos.produccion.gob.ar) estuvo caído desde el 31/12/2026 y dejaba sin actualizar petróleo y
// minería enteros. Como el archivo no cambia desde 2021, se guarda la última lectura buena y se usa, con su fecha, si no responde.
//
// Uso: npm run panoramas            (calcula y sube)
//      npm run panoramas -- --prueba (calcula sin subir)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CARPETA = join(RAIZ, ".espejo");
const ESTADO = join(CARPETA, "panoramas.json");
const PROVEEDORES = join(CARPETA, "proveedores.json");
const WRANGLER = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");
const PRUEBA = process.argv.includes("--prueba");

const { panorama, SECTOR_IDS, claveProvincia, PROVINCIAS, URL_PROVEEDORES } = await import(new URL("../dist/sectores.js", import.meta.url));
const { leerArchivo } = await import(new URL("../dist/archivos.js", import.meta.url));
const { PREFIJO_PANORAMA, CLAVE_PANORAMAS, CLAVE_ESTADO, HOSTS_CON_COPIA, usarEspejo } = await import(new URL("../dist/espejo.js", import.meta.url));
const VERSION = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")).version;
const servidor = readFileSync(join(RAIZ, "src", "server.ts"), "utf8").match(/const VERSION = "([^"]+)"/)?.[1];
if (servidor !== VERSION) throw new Error(`La versión de package.json (${VERSION}) no coincide con la de src/server.ts (${servidor}).`);

const log = (m) => console.log(`[${new Date().toLocaleTimeString("es-AR")}] ${m}`);
const namespaceId = () => readFileSync(join(RAIZ, "wrangler.toml"), "utf8").match(/binding = "ESPEJO"\s*\nid = "([0-9a-f]+)"/)[1];

// Copia diaria: el estado local de scripts/espejo.mjs dice qué archivos tienen copia y cuándo se bajaron; marca.txt se escribe
// al final de cada corrida completa.
const MARCA = join(CARPETA, "marca.txt");
const ESTADO_ESPEJO = join(CARPETA, "estado.json");
const MAX_EDAD_COPIA_MS = 36 * 3600 * 1000;
const corrida = existsSync(MARCA) ? statSync(MARCA).mtimeMs : 0;
const copiaAlDia = Date.now() - corrida < MAX_EDAD_COPIA_MS;
const conCopia = copiaAlDia && existsSync(ESTADO_ESPEJO) ? JSON.parse(readFileSync(ESTADO_ESPEJO, "utf8")) : {};
const primeraLinea = (err) => String(err?.stderr || err?.message || err).trim().split("\n")[0];

if (copiaAlDia) {
  usarEspejo({
    async getWithMetadata(key) {
      if (key === CLAVE_ESTADO) return { value: null, metadata: { descargado: new Date(corrida).toISOString() } };
      const e = conCopia[key];
      if (!e?.subido || e.demasiadoGrande) return { value: null, metadata: null };
      try {
        const { stdout } = await run(process.execPath, [WRANGLER, "kv", "key", "get", key, "--namespace-id", namespaceId(), "--remote"], { cwd: RAIZ, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
        return { value: new Blob([stdout]).stream(), metadata: { descargado: e.subido } };
      } catch (err) {
        log(`Sin copia de ${key} (${primeraLinea(err)}): se lee el original.`);
        return { value: null, metadata: null };
      }
    },
    async get() {
      return null;
    },
  });
} else {
  log(`La copia diaria tiene más de 36 horas (${corrida ? new Date(corrida).toISOString() : "nunca corrió"}): se leen los originales.`);
}

/** Primero la copia (si hay y está al día); si falla, el original, hasta 3 intentos en total, con el motivo de cada falla. */
async function leerConReintentos(url) {
  let copia = copiaAlDia && HOSTS_CON_COPIA.test(new URL(url).hostname);
  for (let intento = 1; ; intento++) {
    try {
      return await leerArchivo({ url, filas: 300_000, contar: false, maxBytes: 20e6, timeoutMs: 120_000, remoto: copia });
    } catch (err) {
      log(`Falló la lectura ${intento} de 3 (${copia ? "copia" : "original"}) de ${url}: ${primeraLinea(err)}`);
      if (intento >= 3) throw err;
      copia = false;
      await new Promise((r) => setTimeout(r, 5000 * intento));
    }
  }
}

// Cada archivo se lee una sola vez para todos los panoramas.
const leidos = new Map();
const leer = (url) => {
  if (!leidos.has(url)) leidos.set(url, leerConReintentos(url));
  return leidos.get(url);
};

if (!existsSync(CARPETA)) mkdirSync(CARPETA);
const estado = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : {};
const subir = [];
let completos = 0;
const incompletos = [];

/** Última lectura buena de proveedores por sector: { petroleo_gas: { leido, indicador }, … }. */
const proveedores = existsSync(PROVEEDORES) ? JSON.parse(readFileSync(PROVEEDORES, "utf8")) : {};

for (const sector of SECTOR_IDS) {
  const nacional = await panorama(sector, leer, undefined, proveedores[sector]);
  const registro = nacional.indicadores.find((i) => i.fuente.descarga === URL_PROVEEDORES);
  if (registro?.fuente.copia_descargada) log(`${sector}: el portal de proveedores no responde, se usa la lectura del ${registro.fuente.copia_descargada.slice(0, 10)}.`);
  else if (registro) proveedores[sector] = { leido: new Date().toISOString(), indicador: registro };
  // Si falta algún indicador del total del país, algo falló al leer: no se guarda el sector y el conector lo calcula en vivo.
  if (nacional.no_disponibles.length) {
    incompletos.push(`${sector}: ${nacional.no_disponibles.map((n) => `${n.indicador} (${n.motivo})`).join(", ")}`);
    continue;
  }
  completos++;
  const casos = [["", nacional]];
  for (const p of PROVINCIAS) casos.push([claveProvincia(p), await panorama(sector, leer, p, proveedores[sector])]);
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
  writeFileSync(PROVEEDORES, JSON.stringify(proveedores));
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
