// Copia del catálogo de datos.gob.ar para la versión en la nube del conector (src/catalogo.ts explica por qué hace falta).
// scripts/espejo.mjs la actualiza una vez por día con el mismo recorrido del catálogo que ya hace. También corre suelta
// después de cada publicación (npm run deploy), para que la versión nueva tenga la copia desde el primer momento.
//
// Tiene que correr desde Argentina y con el proyecto compilado (dist/). Solo sube lo que cambió: 65 claves como máximo.
//
// Uso: npm run catalogo              (recorre el catálogo y sube)
//      npm run catalogo -- --prueba  (sin subir)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CARPETA = join(RAIZ, ".espejo");
const ESTADO = join(CARPETA, "catalogo.json");
const WRANGLER = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");
const POR_PAGINA = 25; // las páginas grandes se cortan seguido

async function pagina(start) {
  for (let intento = 1; ; intento++) {
    try {
      // Ordenado por nombre: con el orden por defecto, un cambio en medio del recorrido puede repetir u omitir datasets.
      const url = `https://datos.gob.ar/api/3/action/package_search?rows=${POR_PAGINA}&start=${start}&sort=name+asc`;
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`catálogo HTTP ${r.status}`);
      return (await r.json()).result;
    } catch (err) {
      if (intento >= 4) throw err;
      await new Promise((r) => setTimeout(r, 3000 * intento));
    }
  }
}

/** Todos los datasets del catálogo, tal como los devuelve el portal, sin repetidos. */
export async function recorrerCatalogo() {
  const out = new Map();
  for (let start = 0; ; start += POR_PAGINA) {
    const { results, count } = await pagina(start);
    for (const p of results) out.set(p.name, p);
    if (start + POR_PAGINA >= count) {
      // Unos pocos de diferencia son altas o bajas durante el recorrido; más, un recorrido incompleto.
      if (out.size < count * 0.98) throw new Error(`recorrido incompleto del catálogo: ${out.size} de ${count} datasets`);
      return [...out.values()];
    }
  }
}

/** Guarda la copia en KV y devuelve una línea para el registro. No reemplaza una copia buena por un catálogo que se achicó de golpe. */
export async function guardarCatalogo(paquetes, { prueba = false } = {}) {
  const { prepararCatalogo, CLAVE_CATALOGO } = await import(new URL("../dist/catalogo.js", import.meta.url));
  mkdirSync(CARPETA, { recursive: true });
  const estado = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : { datasets: 0, sha: {} };
  if (!paquetes.length || paquetes.length < estado.datasets / 2) {
    throw new Error(`el catálogo trae ${paquetes.length} datasets y la copia anterior tenía ${estado.datasets}: se conserva la anterior. Si el cambio es real, borrá .espejo/catalogo.json y corré npm run catalogo`);
  }
  const lote = [];
  const sha = {};
  for (const [key, valor] of Object.entries(prepararCatalogo(paquetes, new Date().toISOString()))) {
    const value = JSON.stringify(valor);
    sha[key] = createHash("sha256").update(value).digest("hex");
    // El índice lleva la fecha del recorrido, así que cambia siempre: es la marca de que la copia está al día.
    if (key === CLAVE_CATALOGO || estado.sha[key] !== sha[key]) lote.push({ key, value });
  }
  const mb = (lote.reduce((n, x) => n + x.value.length, 0) / 1048576).toFixed(1);
  if (!prueba) {
    const archivo = join(CARPETA, "catalogo-lote.json");
    writeFileSync(archivo, JSON.stringify(lote));
    const ns = readFileSync(join(RAIZ, "wrangler.toml"), "utf8").match(/binding = "ESPEJO"\s*\nid = "([0-9a-f]+)"/)[1];
    await run(process.execPath, [WRANGLER, "kv", "bulk", "put", archivo, "--namespace-id", ns, "--remote"], { cwd: RAIZ, maxBuffer: 10 * 1024 * 1024 });
    writeFileSync(ESTADO, JSON.stringify({ datasets: paquetes.length, sha }, null, 1));
  }
  return `Catálogo${prueba ? " (prueba, sin subir)" : ""}: ${paquetes.length} datasets, ${lote.length} de ${Object.keys(sha).length} claves para actualizar (${mb} MB).`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(await guardarCatalogo(await recorrerCatalogo(), { prueba: process.argv.includes("--prueba") }));
}
