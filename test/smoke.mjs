// Prueba de humo: levanta el servidor por stdio como lo haría Claude y llama cada herramienta contra las APIs reales.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// Con una URL (argumento o MCP_URL) prueba la versión HTTP, local o publicada; sin ella, la versión stdio.
const remoteUrl = process.argv[2] ?? process.env.MCP_URL;
const client = new Client({ name: "smoke-test", version: "0.0.0" });
await client.connect(
  remoteUrl
    ? new StreamableHTTPClientTransport(new URL(remoteUrl))
    : new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"] }),
);
console.log("Transporte:", remoteUrl ? `HTTP ${remoteUrl}` : "stdio");

let failures = 0;
const short = (s, n = 700) => (s.length > n ? s.slice(0, n) + " …" : s);

async function call(name, args, { expectError = false } = {}) {
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? "";
  const passed = expectError ? res.isError === true : !res.isError;
  if (!passed) failures++;
  console.log(`\n${passed ? "OK  " : "FAIL"} ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms)\n${short(text)}`);
  if (res.isError) return expectError ? text : null;
  try {
    return JSON.parse(text);
  } catch {
    failures++;
    console.log("FAIL la respuesta no es JSON válido");
    return null;
  }
}

// Comprobación con nombre: suma una falla y dice qué esperaba.
function check(cond, desc) {
  if (!cond) failures++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${desc}`);
}
const sinTildes = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
// Las fuentes originales se leen desde la máquina que corre la prueba (en Argentina), sin pasar por el conector.
async function fuente(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`Fuente ${url} respondió ${r.status}`);
  return r;
}

const { tools } = await client.listTools();
console.log("Herramientas:", tools.map((t) => t.name).join(", "));

await call("listar_catalogo", { tipo: "temas" });
const temas = await call("listar_catalogo", { tipo: "temas" });
// Desde la nube a veces llega el catálogo del portal anterior (slugs "econ", "ener"...): eso es una falla.
if (!temas?.some((t) => t.nombre === "energia")) { failures++; console.log("FAIL catálogo desactualizado (no aparece el tema 'energia')"); }

const busq = await call("buscar_datasets", { consulta: "precios surtidor", limite: 3 });
check(busq?.resultados?.[0]?.id === "precios-en-surtidor", "buscar_datasets: 'precios surtidor' trae primero el dataset precios-en-surtidor");
const ds = await call("ver_dataset", { id: busq.resultados[0].id });
const csvRes = ds.recursos.find((r) => r.formato === "CSV");

// Los servidores de Energía no aceptan conexiones desde la nube: en remoto, el CSV de prueba es otro.
let csvId = csvRes.id;
let caso = {
  columnas: ["provincia", "localidad", "producto", "precio", "fecha_vigencia"],
  filtros: [
    { columna: "provincia", operador: "igual", valor: "Córdoba" }, // con tilde: debe coincidir con "CORDOBA"
    { columna: "producto", operador: "contiene", valor: "super" },
  ],
};
if (remoteUrl) {
  const bloqueado = await call("leer_recurso", { recurso_id: csvRes.id, filas: 1 }, { expectError: true });
  check(/versión local/.test(bloqueado ?? ""), "Energía bloqueado: el error explica que se use la versión local");
  const nombres = await call("ver_dataset", { id: "nombres-propios-en-argentina" });
  csvId = nombres.recursos.find((r) => r.formato === "CSV").id;
  caso = {
    columnas: ["nombre_provincia", "nombre", "anio", "sexo", "cantidad"],
    filtros: [
      { columna: "nombre_provincia", operador: "igual", valor: "Córdoba" },
      { columna: "anio", operador: "igual", valor: "2023" },
    ],
  };
}
const muestra = await call("leer_recurso", { recurso_id: csvId, filas: 2 });
const filtrado = await call("leer_recurso", { recurso_id: csvId, filas: 3, ...caso, contar: true, max_mb: remoteUrl ? 50 : 10 });
console.log("  → coincidencias:", filtrado?.coincidencias, "de", filtrado?.filas_leidas, "filas leídas; completo:", filtrado?.archivo_completo);
if (!filtrado?.coincidencias) { failures++; console.log("FAIL filtro sin tildes no encontró filas"); }
// Todas las filas devueltas cumplen los filtros pedidos.
for (const f of caso.filtros) {
  const ok = (filtrado?.filas ?? []).every((row) =>
    f.operador === "igual" ? sinTildes(row[f.columna]) === sinTildes(f.valor) : sinTildes(row[f.columna]).includes(sinTildes(f.valor)),
  );
  check(ok, `leer_recurso: todas las filas cumplen ${f.columna} ${f.operador} "${f.valor}"`);
}
check(filtrado?.archivo_completo === true, "leer_recurso: leyó el archivo completo");

// En remoto, el CSV de nombres se compara con el archivo original descargado directo de RENAPER.
if (remoteUrl && filtrado) {
  const crudo = await (await fuente(filtrado.url)).text();
  const [cab, ...lineas] = crudo.trim().split(/\r?\n/);
  const cols = cab.split(",");
  const filas = lineas.map((l) => Object.fromEntries(l.split(",").map((v, k) => [cols[k], v])));
  const esperadas = filas.filter((r) => caso.filtros.every((f) => sinTildes(r[f.columna]) === sinTildes(f.valor)));
  check(filtrado.filas_leidas === filas.length, `leer_recurso: filas leídas = filas del archivo original (${filas.length})`);
  check(filtrado.coincidencias === esperadas.length, `leer_recurso: coincidencias = las del archivo original (${esperadas.length})`);
  const iguales = filtrado.filas.every((row, k) => caso.columnas.every((c) => String(row[c]) === String(esperadas[k]?.[c])));
  check(iguales, "leer_recurso: las filas devueltas son idénticas a las del archivo original");
}

const salud = await call("buscar_datasets", { consulta: "establecimientos", tema: "salud", formato: "CSV", limite: 3 });
if (!salud?.total) { failures++; console.log("FAIL filtro por tema sin resultados"); }

const series = await call("buscar_series", { consulta: "ipc nacional nivel general", limite: 3 });
if (series?.[0]?.discontinuada) { failures++; console.log("FAIL serie discontinuada en primer lugar"); }
const nivel = await call("obtener_series", { ids: ["148.3_INIVELNAL_DICI_M_26"], ultimos: 13 });
const ia = await call("obtener_series", { ids: ["148.3_INIVELNAL_DICI_M_26"], ultimos: 3, representacion: "percent_change_a_year_ago" });
// La interanual debe llegar a la misma fecha que el nivel y coincidir con el cálculo manual.
const [ultimo, haceUnAnio] = [nivel.datos.at(-1), nivel.datos.at(-13)];
const esperado = ultimo[1] / haceUnAnio[1] - 1;
if (ia.datos_hasta !== nivel.datos_hasta || Math.abs(ia.datos.at(-1)[1] - esperado) > 1e-9) {
  failures++;
  console.log("FAIL interanual desfasada", ia.datos_hasta, nivel.datos_hasta);
} else console.log(`  → IPC interanual a ${ia.datos_hasta}: ${(esperado * 100).toFixed(1)}%`);

// Los valores coinciden con la API oficial de Series de Tiempo consultada directo.
const oficial = await (await fuente("https://apis.datos.gob.ar/series/api/series/?ids=148.3_INIVELNAL_DICI_M_26&last=13&format=json")).json();
check(
  JSON.stringify(nivel?.datos?.map(([f, v]) => [f, v])) === JSON.stringify(oficial.data),
  "obtener_series: los 13 valores del IPC son idénticos a los de la API oficial",
);
const dolar = await call("obtener_series", { ids: ["175.1_DR_ESTANSE_0_0_20"], desde: "1995-06-15", hasta: "1995-06-15" });
check(dolar?.datos?.[0]?.[0] === "1995-06-15" && dolar?.datos?.[0]?.[1] === 1, "obtener_series: el dólar del 15/6/1995 vale 1 peso");
await call("obtener_series", { ids: ["148.3_INIVELNAL_DICI_M_26"], desde: "2026-01-01", representacion: "percent_change" });
const ubic = await call("georef_ubicar", { lat: -31.4201, lon: -64.1888 });
check(ubic?.provincia?.id === "14" && ubic?.departamento?.nombre === "Capital" && ubic?.municipio?.nombre === "Córdoba", "georef_ubicar: esas coordenadas caen en Córdoba capital");
const muni = await call("georef_normalizar", { tipo: "municipio", nombre: "la matanza", max: 2 });
check(muni?.resultados?.[0]?.id === "060427" && muni?.resultados?.[0]?.provincia_nombre === "Buenos Aires", "georef_normalizar: 'la matanza' es el municipio 060427 de Buenos Aires");
const dir = await call("georef_normalizar", { tipo: "direccion", nombre: "Av. Corrientes 1500", provincia: "caba", max: 1 });
const d0 = dir?.resultados?.[0];
check(d0?.nomenclatura === "AV CORRIENTES 1500, Comuna 1, Ciudad Autónoma de Buenos Aires", "georef_normalizar: la dirección es Av. Corrientes 1500, Comuna 1, CABA");

// Casos de error: deben volver como isError con un mensaje útil.
// Además de fallar, cada error dice qué hacer.
const e1 = await call("ver_dataset", { id: "no-existe-este-dataset" }, { expectError: true });
check(/buscar_datasets/.test(e1 ?? ""), "error de dataset inexistente: sugiere usar buscar_datasets");
const e2 = await call("leer_recurso", { url: "https://example.com/datos.csv" }, { expectError: true });
check(/gob\.ar/.test(e2 ?? ""), "error de dominio no permitido: dice que solo se leen dominios gob.ar");
const e3 = await call("leer_recurso", { recurso_id: csvId, filtros: [{ columna: "inexistente", operador: "igual", valor: "x" }] }, { expectError: true });
check(/Disponibles:/.test(e3 ?? ""), "error de columna inexistente: lista las columnas disponibles");

// La versión pública tiene un tope de 50 MB por lectura; la local, 500.
const e4 = await call("leer_recurso", { recurso_id: csvId, filas: 1, max_mb: 100 }, { expectError: Boolean(remoteUrl) });
if (remoteUrl) check(/50/.test(e4 ?? ""), "error de tope: indica el máximo de 50 MB");

await client.close();
console.log(`\n${failures ? `${failures} prueba(s) fallaron` : "Todas las pruebas pasaron"}`);
process.exit(failures ? 1 : 0);
