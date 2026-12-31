// Prueba de humo: levanta el servidor por stdio como lo haría Claude y llama cada herramienta contra las APIs reales.
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Con una URL (argumento o MCP_URL) prueba la versión HTTP, local o publicada; sin ella, la versión stdio.
const remoteUrl = process.argv[2] ?? process.env.MCP_URL;
// Desde fuera de Argentina (por ejemplo, GitHub Actions corre en EE. UU.), datos.gob.ar responde con el catálogo de su
// portal anterior: más lento y con otros ids. Con FUERA_DE_ARGENTINA=1 la prueba no exige el contenido del catálogo actual
// y, en la versión publicada, comprueba que el conector avise de esa diferencia.
const fueraDeArgentina = process.env.FUERA_DE_ARGENTINA === "1";
// Archivo de RENAPER que se lee desde la nube; en modo fuera de Argentina se pide por URL para no depender del catálogo.
const CSV_NOMBRES = "https://datosabiertos.renaper.gob.ar/nombres_propios_frecuentes_anio_sexo_provincia_2012_2023.csv";
// En local, el token del INDEC sale de .env.indec (no se sube a GitHub); sin él, se prueba que datos_indec explique cómo conseguirlo.
// El cliente stdio solo pasa al servidor unas pocas variables de entorno: el token se agrega a mano.
function envLocal() {
  try { process.loadEnvFile(".env.indec"); } catch {}
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined));
  return env;
}
const tokenIndec = !!remoteUrl || !!envLocal().INDEC_API_TOKEN; // la versión publicada lo tiene como secreto
const client = new Client({ name: "smoke-test", version: "0.0.0" }, {
  // MCP_PROTOCOLO=2026 fija el protocolo 2026-07-28 (el que usa claude.ai); MCP_PROTOCOLO=2025 fija el anterior.
  // Sin la variable, el cliente prueba primero el nuevo y cae al anterior si el servidor no lo ofrece.
  versionNegotiation: { mode: process.env.MCP_PROTOCOLO === "2026" ? { pin: "2026-07-28" } : process.env.MCP_PROTOCOLO === "2025" ? "legacy" : "auto" },
});
await client.connect(
  remoteUrl
    ? new StreamableHTTPClientTransport(new URL(remoteUrl), { requestInit: { headers: { "x-datosgobar-prueba": "1" } } }) // no cuenta como uso
    : new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: envLocal() }),
);
console.log(`Protocolo: ${client.getProtocolEra?.() === "modern" ? "2026-07-28" : "2025"}`);
console.log("Transporte:", remoteUrl ? `HTTP ${remoteUrl}` : "stdio", fueraDeArgentina ? "(modo fuera de Argentina)" : "");

let failures = 0;
// En la prueba diaria (TOLERAR_EXTERNAS=1), si un portal del Estado se cae (5xx, sin respuesta, tiempo de espera), eso no
// es una falla del conector: se cuenta aparte, queda como aviso en GitHub y no manda el mail de «Run failed». Las
// comprobaciones de esa herramienta (las que empiezan con su nombre) y las que siguen a esa respuesta, hasta la próxima
// que funcione, tampoco se pueden evaluar y se cuentan igual.
const tolerarExternas = process.env.TOLERAR_EXTERNAS === "1";
// La versión publicada tiene su copia del catálogo (src/catalogo.ts): si estas herramientas fallan, la búsqueda está caída para
// quien usa el conector, aunque la causa sea datos.gob.ar. Nunca se tolera (del 29 al 31/12/2026 falló sin que nadie se enterara).
const CON_COPIA = new Set(remoteUrl ? ["listar_catalogo", "buscar_datasets", "ver_dataset"] : []);
const CAIDA_EXTERNA = /respondió 5\d\d|no respondió|tiempo de espera|tardó demasiado|fetch failed|ECONNREFUSED|ECONNRESET/i;
let externas = 0;
let sinEvaluar = false;
const herramientasCaidas = new Set();
const short = (s, n = 700) => (s.length > n ? s.slice(0, n) + " …" : s);
// Textos extra de la última respuesta (por ejemplo, el aviso de catálogo fuera de Argentina).
let ultimosAvisos = "";
// Texto principal de la última respuesta, tal como lo recibe el asistente.
let ultimoTexto = "";

// Fuera de Argentina el catálogo anterior de datos.gob.ar a veces tarda más que el tiempo de espera del conector.
// Es una limitación conocida del portal: con lentoTolerable, ese caso se informa como AVISO y no hace fallar la prueba.
async function call(name, args, { expectError = false, lentoTolerable = false } = {}) {
  const t0 = Date.now();
  // El catálogo anterior tarda hasta 50 s por consulta: más margen que los 60 s por defecto del cliente.
  const res = await client.callTool({ name, arguments: args }, { timeout: 120_000 });
  const text = res.content?.[0]?.text ?? "";
  ultimoTexto = text;
  ultimosAvisos = (res.content ?? []).slice(1).map((c) => c.text ?? "").join("\n");
  const passed = expectError ? res.isError === true : !res.isError;
  if (!passed && lentoTolerable && fueraDeArgentina && !CON_COPIA.has(name) && /tiempo de espera|respondió 5\d\d/i.test(text)) {
    console.log(`\nAVISO ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms): el catálogo anterior no respondió a tiempo\n${short(text)}`);
    return undefined;
  }
  if (!passed && !expectError && tolerarExternas && !CON_COPIA.has(name) && CAIDA_EXTERNA.test(text)) {
    externas++;
    sinEvaluar = true;
    herramientasCaidas.add(name);
    console.log(`\nEXTERNA ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms): un portal del Estado no respondió\n${short(text)}`);
    return undefined;
  }
  if (passed && !expectError) sinEvaluar = false;
  // Un error esperado que en realidad es la caída del portal: lo que se compruebe de esa respuesta queda sin evaluar.
  if (expectError && tolerarExternas && !CON_COPIA.has(name) && res.isError && CAIDA_EXTERNA.test(text)) herramientasCaidas.add(name);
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
  if (!cond && (sinEvaluar || [...herramientasCaidas].some((h) => desc.startsWith(h)))) {
    externas++;
    console.log(`  sin evaluar (portal caído): ${desc}`);
    return;
  }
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

await call("listar_catalogo", { tipo: "temas" }, { lentoTolerable: true });
const temas = await call("listar_catalogo", { tipo: "temas" }, { lentoTolerable: true });
// El catálogo actual llega desde Argentina y, en la versión publicada, desde cualquier país (por la copia). Solo la versión local
// fuera de Argentina depende del portal anterior, que usa slugs como "econ" o "ener".
const catalogoActual = !fueraDeArgentina || Boolean(remoteUrl);
if (catalogoActual) check(temas?.some((t) => t.nombre === "energia"), "listar_catalogo: trae el catálogo actual (aparece el tema 'energia')");
else if (temas !== undefined) check(temas?.length > 0, "listar_catalogo: devuelve temas");
if (fueraDeArgentina && remoteUrl) {
  // Si la copia diaria del catálogo se corta, la búsqueda envejece en silencio: esta comprobación avisa. Son 3 días, como en las
  // copias de Energía, porque la tarea no corre si la computadora está apagada (un fin de semana, por ejemplo).
  const fecha = /copia del catálogo.*?(\d{4}-\d{2}-\d{2})/.exec(ultimosAvisos)?.[1];
  const dias = fecha ? Math.floor((Date.now() - Date.parse(fecha)) / 864e5) : Infinity;
  check(dias <= 3, `listar_catalogo: fuera de Argentina responde con la copia del catálogo, de hace ${Number.isFinite(dias) ? dias : "?"} días (máximo 3)`);
}

const busq = await call("buscar_datasets", { consulta: "precios surtidor", limite: 3 }, { lentoTolerable: true });
// En la versión local fuera de Argentina, si el buscador del portal falla, el conector responde con los destacados y un aviso.
if (catalogoActual) check(busq?.resultados?.[0]?.id === "precios-en-surtidor", "buscar_datasets: 'precios surtidor' trae primero el dataset precios-en-surtidor");
else if (busq !== undefined) check(busq?.resultados?.length > 0 || (busq?.aviso_buscador && busq?.destacados_del_sector?.length > 0), "buscar_datasets: 'precios surtidor' trae resultados (o, si el buscador del portal falla, los destacados con aviso)");
if (remoteUrl) {
  const ficha = await call("ver_dataset", { id: "precios-en-surtidor" });
  check(ficha?.recursos?.some((r) => r.formato === "CSV" && r.descarga), "ver_dataset: precios-en-surtidor trae sus archivos con link de descarga");
}

// CSV de prueba: precios en surtidor desde Argentina en local. Los servidores de Energía no aceptan conexiones desde la nube,
// así que en remoto o fuera de Argentina se usa el archivo de nombres de RENAPER, que además se compara con el original.
const casoNombres = {
  columnas: ["nombre_provincia", "nombre", "anio", "sexo", "cantidad"],
  filtros: [
    { columna: "nombre_provincia", operador: "igual", valor: "Córdoba" },
    { columna: "anio", operador: "igual", valor: "2023" },
  ],
};
let recurso;
let caso = {
  columnas: ["provincia", "localidad", "producto", "precio", "fecha_vigencia"],
  filtros: [
    { columna: "provincia", operador: "igual", valor: "Córdoba" }, // con tilde: debe coincidir con "CORDOBA"
    { columna: "producto", operador: "contiene", valor: "super" },
  ],
};
if (fueraDeArgentina) {
  recurso = { url: CSV_NOMBRES };
  caso = casoNombres;
} else {
  const ds = await call("ver_dataset", { id: busq.resultados[0].id });
  recurso = { recurso_id: ds.recursos.find((r) => r.formato === "CSV").id };
  if (remoteUrl) {
    // Energía no acepta conexiones desde la nube: se lee la copia diaria (scripts/espejo.mjs) y la respuesta lo avisa.
    const copia = await call("leer_recurso", { ...recurso, filas: 1 });
    check(copia?.filas?.length === 1 && !!copia?.copia?.descargada, "Energía: en la nube lee la copia diaria y avisa que es una copia");
    const nombres = await call("ver_dataset", { id: "nombres-propios-en-argentina" });
    recurso = { recurso_id: nombres.recursos.find((r) => r.formato === "CSV").id };
    caso = casoNombres;
  }
}
const usaNombres = caso === casoNombres;
const muestra = await call("leer_recurso", { ...recurso, filas: 2 });
const filtrado = await call("leer_recurso", { ...recurso, filas: 3, ...caso, contar: true, max_mb: usaNombres ? 50 : 10 });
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

// El CSV de nombres se compara con el archivo original descargado directo de RENAPER.
if (usaNombres && filtrado) {
  const crudo = await (await fuente(filtrado.descarga ?? recurso.url)).text();
  const [cab, ...lineas] = crudo.trim().split(/\r?\n/);
  const cols = cab.split(",");
  const filas = lineas.map((l) => Object.fromEntries(l.split(",").map((v, k) => [cols[k], v])));
  const esperadas = filas.filter((r) => caso.filtros.every((f) => sinTildes(r[f.columna]) === sinTildes(f.valor)));
  check(filtrado.filas_leidas === filas.length, `leer_recurso: filas leídas = filas del archivo original (${filas.length})`);
  check(filtrado.coincidencias === esperadas.length, `leer_recurso: coincidencias = las del archivo original (${esperadas.length})`);
  const iguales = filtrado.filas.every((row, k) => caso.columnas.every((c) => String(row[c]) === String(esperadas[k]?.[c])));
  check(iguales, "leer_recurso: las filas devueltas son idénticas a las del archivo original");
}

const salud = await call("buscar_datasets", { consulta: "establecimientos", tema: "salud", formato: "CSV", limite: 3 }, { lentoTolerable: true });
// El catálogo anterior usa otros nombres de tema: ahí solo se exige que la búsqueda responda.
if (catalogoActual && !salud?.total) { failures++; console.log("FAIL filtro por tema sin resultados"); }

const series = await call("buscar_series", { consulta: "ipc nacional nivel general", limite: 3 });
if (series?.[0]?.discontinuada) { failures++; console.log("FAIL serie discontinuada en primer lugar"); }
// El buscador de la API no devuelve el IPC nacional: tiene que llegar primero por la lista de series clave.
check(series?.[0]?.id === "148.3_INIVELNAL_DICI_M_26" && series[0].destacada, "buscar_series: 'ipc nacional nivel general' trae primero el IPC nacional del INDEC");
const emae = await call("buscar_series", { consulta: "EMAE actividad económica", limite: 5 });
check(emae?.[0]?.id === "143.3_NO_PR_2004_A_21", "buscar_series: 'EMAE' trae primero el EMAE base 2004 vigente");
// Cada serie clave sigue existiendo y tiene datos del último año y medio (si no, hay que actualizar src/seriesClave.ts).
{
  const { TODAS_LAS_SERIES_CLAVE } = await import("../dist/seriesClave.js");
  const meta = await (await fuente(`https://apis.datos.gob.ar/series/api/series/?ids=${TODAS_LAS_SERIES_CLAVE.join(",")}&metadata=full&limit=1`)).json();
  const limite = new Date(Date.now() - 548 * 864e5).toISOString().slice(0, 10);
  const vencidas = (meta.meta ?? []).slice(1).filter((m) => m.field.time_index_end < limite).map((m) => m.field.id);
  check(meta.meta?.length === TODAS_LAS_SERIES_CLAVE.length + 1 && vencidas.length === 0, `series clave: las ${TODAS_LAS_SERIES_CLAVE.length} existen y están vigentes${vencidas.length ? ` (vencidas: ${vencidas.join(", ")})` : ""}`);
}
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
check(/buscar_datasets/.test(e1 ?? "") || (!catalogoActual && /tiempo de espera|respondió 5\d\d/i.test(e1 ?? "")), "error de dataset inexistente: sugiere usar buscar_datasets");
const e2 = await call("leer_recurso", { url: "https://example.com/datos.csv" }, { expectError: true });
check(/gob\.ar/.test(e2 ?? "") && /gov\.ar/.test(e2 ?? ""), "error de dominio no permitido: dice que solo se leen dominios del Estado (gob.ar y gov.ar)");
const e2b = await call("leer_recurso", { url: "https://datos.gov.ar.example.com/x.csv" }, { expectError: true });
check(/dominios del Estado/.test(e2b ?? ""), "error de dominio: un dominio que solo contiene gov.ar no pasa");
const e3 = await call("leer_recurso", { ...recurso, filtros: [{ columna: "inexistente", operador: "igual", valor: "x" }] }, { expectError: true });
check(/Disponibles:/.test(e3 ?? ""), "error de columna inexistente: lista las columnas disponibles");

// La versión pública tiene un tope de 50 MB por lectura; la local, 500.
const e4 = await call("leer_recurso", { ...recurso, filas: 1, max_mb: 100 }, { expectError: Boolean(remoteUrl) });
if (remoteUrl) check(/50/.test(e4 ?? ""), "error de tope: indica el máximo de 50 MB");

// ---------- ZIP y XLSX ----------
// Se piden por URL para no depender del catálogo (fuera de Argentina los ids pueden no existir).
const ZIP_CENSO = "https://infra.datos.gob.ar/catalog/indec/dataset/48/distribution/48.15/download/58-neuquen-2022.zip";
const XLSX_FARMACIAS =
  "http://datos.salud.gob.ar/dataset/39117f8f-e2bc-4571-a572-15a6ce7ea9e1/resource/27ef183c-e113-4029-9201-252f9ffe1622/download/establecimientos-farmacias-asentadas-registro-federal-refar-20241227.xlsx";
const XLS_VIEJO =
  "http://datos.salud.gob.ar/dataset/3e28c31c-2bcf-4a74-81cf-f992152f9e6a/resource/5237a950-b47e-4f79-88c0-94ae39e4a319/download/vnm-2018.xls";

const zip = await call("leer_recurso", { url: ZIP_CENSO, archivo: "vivienda", filas: 2, contar: true });
check(zip?.tipo === "zip" && zip?.archivo === "58-neuquen-2022-vivienda.csv", "ZIP: lee el CSV pedido con 'archivo'");
check(zip?.archivos_en_zip?.length === 3, "ZIP: lista los 3 archivos que trae");
check(zip?.archivo_completo === true, "ZIP: recorrió el CSV completo");
// El conteo se compara con el mismo ZIP descomprimido acá, sin pasar por el conector.
if (zip) {
  const { unzipSync } = await import("fflate");
  const crudo = new Uint8Array(await (await fuente(ZIP_CENSO)).arrayBuffer());
  const archivos = unzipSync(crudo, { filter: (f) => f.name === zip.archivo });
  const lineas = new TextDecoder().decode(archivos[zip.archivo]).trim().split(/\r?\n/).length - 1;
  check(zip.filas_leidas === lineas, `ZIP: filas leídas = filas del CSV original (${lineas})`);
}

const xlsx = await call("leer_recurso", {
  url: XLSX_FARMACIAS,
  filas: 3,
  contar: true,
  columnas: ["ESTABLECIMIENTO_NOMBRE", "LOCALIDAD_NOMBRE", "PROVINCIA_NOMBRE"],
  filtros: [{ columna: "PROVINCIA_NOMBRE", operador: "igual", valor: "Neuquén" }],
});
check(xlsx?.tipo === "xlsx" && xlsx?.hoja === "Export Worksheet", "XLSX: lee la primera hoja");
check(xlsx?.archivo_completo === true && xlsx?.filas_leidas > 10_000, "XLSX: recorrió todas las farmacias");
check(xlsx?.coincidencias > 0 && (xlsx?.filas ?? []).every((r) => sinTildes(r.PROVINCIA_NOMBRE) === "neuquen"), "XLSX: el filtro devuelve solo farmacias de Neuquén");
const hoja = await call("leer_recurso", { url: XLSX_FARMACIAS, hoja: "sql", filas: 1 });
check(hoja?.hoja === "SQL", "XLSX: elige otra hoja con 'hoja'");

const e5 = await call("leer_recurso", { url: XLS_VIEJO, filas: 1 }, { expectError: true });
check(/Excel antigua/.test(e5 ?? ""), "error de XLS viejo: explica que no se lee y que se busque otro formato");
const e6 = await call("leer_recurso", { url: ZIP_CENSO, archivo: "no-existe" }, { expectError: true });
check(/vivienda/.test(e6 ?? ""), "error de archivo inexistente en el ZIP: lista los archivos que trae");

// ---------- Inteligencia: agrupar, último período, códigos, inflación y antigüedad ----------

// Agrupar un ZIP del Censo y comparar cada suma con el mismo CSV descomprimido acá.
const agrupado = await call("leer_recurso", {
  url: ZIP_CENSO,
  archivo: "vivienda",
  agrupar_por: ["cod_variable"],
  medidas: [{ operacion: "suma", columna: "cantidad" }, { operacion: "contar" }],
  filas: 200,
});
if (agrupado) {
  const { unzipSync } = await import("fflate");
  const crudoZip = new Uint8Array(await (await fuente(ZIP_CENSO)).arrayBuffer());
  const csv = new TextDecoder().decode(Object.values(unzipSync(crudoZip, { filter: (f) => f.name === agrupado.archivo }))[0]);
  const [cabZ, ...lineasZ] = csv.trim().split(/\r?\n/);
  const colsZ = cabZ.split(",");
  // 'categoria' puede traer comas entre comillas: cod_variable va antes y cantidad es la última columna, así que se toman por posición.
  const iVar = colsZ.indexOf("cod_variable");
  if (colsZ.at(-1) !== "cantidad") throw new Error("La última columna del CSV del Censo ya no es 'cantidad'");
  const esperado = new Map();
  for (const l of lineasZ) {
    const c = l.split(",");
    const g = esperado.get(c[iVar]) ?? { suma: 0, n: 0 };
    g.suma += Number(c.at(-1));
    g.n++;
    esperado.set(c[iVar], g);
  }
  check(agrupado.total_grupos === esperado.size, `agrupar: cantidad de grupos = la del original (${esperado.size})`);
  check(
    agrupado.grupos.every((g) => esperado.get(g.cod_variable)?.suma === g.suma_cantidad && esperado.get(g.cod_variable)?.n === g.cantidad_filas),
    "agrupar: cada suma y cada conteo coinciden con el original",
  );
  check(agrupado.grupos.every((g, k, a) => k === 0 || a[k - 1].suma_cantidad >= g.suma_cantidad), "agrupar: los grupos vienen ordenados de mayor a menor");
  check(!("filas" in agrupado), "agrupar: no devuelve filas sueltas");
}

// Último período: nombres de RENAPER (2012-2023), Córdoba, suma por sexo solo del año más reciente.
const ultimoAnio = await call("leer_recurso", {
  url: CSV_NOMBRES,
  filtros: [{ columna: "nombre_provincia", operador: "igual", valor: "Córdoba" }],
  solo_ultimo_periodo: "anio",
  agrupar_por: ["sexo"],
  medidas: [{ operacion: "suma", columna: "cantidad" }],
  max_mb: 50,
});
if (ultimoAnio) {
  const crudoN = await (await fuente(CSV_NOMBRES)).text();
  const [cabN, ...lineasN] = crudoN.trim().split(/\r?\n/);
  const colsN = cabN.split(",");
  const filasN = lineasN.map((l) => Object.fromEntries(l.split(",").map((v, k) => [colsN[k], v]))).filter((r) => sinTildes(r.nombre_provincia) === "cordoba");
  const maxAnio = filasN.reduce((m, r) => (r.anio > m ? r.anio : m), "");
  const porSexo = new Map();
  for (const r of filasN.filter((r) => r.anio === maxAnio)) porSexo.set(r.sexo, (porSexo.get(r.sexo) ?? 0) + Number(r.cantidad));
  check(ultimoAnio.periodo === maxAnio, `último período: es ${maxAnio}`);
  check(ultimoAnio.grupos.every((g) => porSexo.get(g.sexo) === g.suma_cantidad), "último período: las sumas por sexo coinciden con el original");
  check(typeof ultimoAnio.meses_de_antiguedad === "number", "último período: informa la antigüedad del dato");
}

// Códigos: actividades por palabra y por letra, y departamentos con su id de Georef.
const panaderia = await call("buscar_codigos", { tipo: "actividad", buscar: "panaderia" });
check(panaderia?.resultados?.some((r) => /panader/i.test(sinTildes(r.actividad))), "buscar_codigos: 'panaderia' encuentra actividades de panadería");
const letraG = await call("buscar_codigos", { tipo: "actividad", buscar: "G", max: 1 });
check(/comercio/i.test(letraG?.resultados?.[0]?.sector ?? ""), "buscar_codigos: la letra G es comercio");
const depto = await call("buscar_codigos", { tipo: "departamento", buscar: "adolfo alsina", provincia: "buenos aires" });
check(depto?.resultados?.[0]?.codigo_departamento_indec === "6007" && depto?.resultados?.[0]?.id_georef === "06007", "buscar_codigos: Adolfo Alsina (Buenos Aires) es 6007 en el CEP y 06007 en Georef");
const sinCodigo = await call("buscar_codigos", { tipo: "actividad", buscar: "zzzz inexistente" }, { expectError: true });
check(/otra palabra/.test(sinCodigo ?? ""), "buscar_codigos: sin resultados, sugiere cómo buscar");

// Inflación: 100 pesos del primer mes de la muestra llevados al último deben dar 100 × IPC(último) / IPC(primero).
if (nivel?.datos?.length) {
  const [f0, v0] = nivel.datos[0];
  const [f1, v1] = nivel.datos.at(-1);
  const ajuste = await call("ajustar_por_inflacion", { valores: [{ fecha: f0, valor: 100 }, { fecha: "2017", valor: 100 }], a_fecha: f1 });
  const esperadoAjuste = Math.round(((100 * v1) / v0) * 100) / 100;
  check(ajuste?.resultados?.[0]?.valor_ajustado === esperadoAjuste, `ajustar_por_inflacion: 100 pesos de ${f0} = ${esperadoAjuste} de ${f1}`);
  check(ajuste?.resultados?.[1]?.valor_ajustado > 100, "ajustar_por_inflacion: acepta un año completo (IPC promedio)");
  const viejo = await call("ajustar_por_inflacion", { valores: [{ fecha: "2010-01", valor: 100 }] });
  check(viejo?.resultados?.[0]?.valor_ajustado === null && /empieza/.test(viejo?.resultados?.[0]?.nota ?? ""), "ajustar_por_inflacion: antes del IPC explica por qué no ajusta");
  check(typeof nivel.meses_de_antiguedad === "number", "obtener_series: informa la antigüedad del último dato");
}

// Novedades del portal: datasets creados recientemente, con su fecha de creación.
const nuevos = await call("buscar_datasets", { orden: "creados", limite: 3 }, { lentoTolerable: true });
if (nuevos !== undefined) check(nuevos?.resultados?.length > 0 && nuevos.resultados.every((r) => r.creado), "buscar_datasets: lista novedades con su fecha de creación");

// ---------- Industrias estratégicas: panorama por sector y datasets destacados ----------

// Cada panorama debe calcular todos sus indicadores (sin "no_disponibles") con datos recientes: si un organismo cambia
// o deja de publicar un archivo, esta prueba (que corre todos los días contra producción) lo detecta.
// Los datos anuales (exportaciones mineras por provincia, litio) salen meses después de cerrar el año: por eso minería tolera 20.
// Fuera de Argentina y en local (GitHub Actions con stdio) no hay copia: los servidores de Energía y Minería no responden y
// cada lectura esperaría hasta agotar el tiempo. Ahí se salta; la prueba diaria contra producción sí lo cubre.
if (fueraDeArgentina && !remoteUrl) {
  console.log("Industrias estratégicas: se saltan en local fuera de Argentina (las cubre la prueba diaria contra producción).");
} else {
const MAX_MESES = { petroleo_gas: 6, combustibles: 2, mineria: 20, electricidad: 999, telecomunicaciones: 10 };
const panoramas = {};
for (const sector of Object.keys(MAX_MESES)) {
  const p = await call("panorama_sector", { sector });
  panoramas[sector] = p;
  // El portal del registro de proveedores puede estar caído. Publicado, el panorama usa la última lectura guardada; en local no hay
  // copia, así que ahí solo se avisa. Cualquier otra falla, o que cambie el archivo, sigue contando.
  if (!remoteUrl && p?.no_disponibles) {
    const caido = (n) => n.indicador === "Proveedores registrados" && /No se pudo conectar con datos\.produccion\.gob\.ar|tiempo de espera|respondió 5\d\d/i.test(n.motivo);
    if (p.no_disponibles.some(caido)) console.log(`  AVISO panorama_sector ${sector}: el portal de proveedores no responde; al publicar se usa la última lectura guardada`);
    p.no_disponibles = p.no_disponibles.filter((n) => !caido(n));
  }
  check(p?.indicadores?.length > 0 && p.no_disponibles?.length === 0, `panorama_sector ${sector}: calcula todos sus indicadores${p?.no_disponibles?.length ? " (faltan: " + p.no_disponibles.map((n) => n.indicador + ": " + n.motivo).join("; ") + ")" : ""}`);
  // Un dato anual de un año cerrado (fracturas: el año en curso llega incompleto) se mide hasta el fin de ese año: tolera 15 meses.
  // Los datos anuales toleran 15 meses. Los que el organismo dejó de publicar (establecimientos por departamento, compras
  // mineras) se muestran como «último año publicado» y no cuentan como desactualizados.
  const ultimoPublicado = (i) => /último año publicado/.test(String(i.nota ?? ""));
  const maximo = (i) => (ultimoPublicado(i) ? Infinity : /^\d{4}$/.test(String(i.datos_hasta)) ? Math.max(MAX_MESES[sector], 15) : MAX_MESES[sector]);
  const viejos = (p?.indicadores ?? []).filter((i) => i.meses_de_antiguedad > maximo(i));
  check(viejos.length === 0, `panorama_sector ${sector}: datos recientes${viejos.length ? " (viejos: " + viejos.map((i) => `${i.indicador} ${i.datos_hasta}`).join("; ") + ")" : ""}`);
  check((p?.indicadores ?? []).every((i) => i.fuente?.ficha_dataset?.startsWith("https://datos.gob.ar/dataset/") && i.fuente?.descarga), `panorama_sector ${sector}: cada indicador trae ficha y descarga`);
}
// Valores con sentido: si una columna cambia de nombre o de unidad, el número se va de rango.
const ind = (sector, texto) => panoramas[sector]?.indicadores?.find((i) => i.indicador.includes(texto));
check(ind("petroleo_gas", "Producción de petróleo")?.valor > 50_000 && ind("petroleo_gas", "Producción de petróleo")?.valor < 500_000, "panorama petróleo: producción entre 50 mil y 500 mil m³/día");
check(ind("petroleo_gas", "no convencional (shale y tight) en la producción de petróleo")?.valor > 30, "panorama petróleo: el no convencional pesa más del 30 %");
check(ind("mineria", "últimos 12 meses")?.detalle?.some((d) => d.mineral === "Litio"), "panorama minería: el litio aparece entre los minerales exportados");
check(ind("telecomunicaciones", "cada 100 hogares")?.valor > 30 && ind("telecomunicaciones", "cada 100 hogares")?.valor < 200, "panorama telecomunicaciones: penetración entre 30 y 200 cada 100 hogares");
const nafta = ind("combustibles", "surtidor")?.detalle?.find((d) => /super/i.test(sinTildes(d.producto)));
check(nafta?.mediana > 100 && nafta?.estaciones > 100, `panorama combustibles: nafta súper con precio y más de 100 estaciones (${nafta?.estaciones})`);

// La serie de evolución es solo para el tablero (/api/panorama): el asistente no la recibe.
check(Object.values(panoramas).every((p) => (p?.indicadores ?? []).every((i) => !("serie" in i))), "panorama_sector: no entrega la serie de evolución al asistente");

// Las respuestas de los panoramas son largas: van sin sangría, que duplicaba su tamaño. Solo se controla en la versión local,
// para que la prueba diaria no falle entre que se sube el cambio y se publica.
if (!remoteUrl && panoramas.telecomunicaciones) check(!ultimoTexto.includes("\n"), "panorama_sector: la respuesta no lleva sangría");

// Con provincia: filtra y explica lo que no se abre por provincia (sin fallar).
const neuquen = await call("panorama_sector", { sector: "petroleo_gas", provincia: "Neuquén" });
const nacional = ind("petroleo_gas", "Producción de petróleo")?.valor;
check(neuquen?.indicadores?.[0]?.valor > 0 && neuquen.indicadores[0].valor < nacional, "panorama petróleo en Neuquén: menor que el total del país");
check(neuquen?.no_disponibles?.length > 0 && neuquen.no_disponibles.every((n) => n.motivo), "panorama con provincia: explica qué indicadores no tienen apertura provincial");
// La comparación con un año antes la calcula el conector (no el modelo): se verifica contra el archivo original.
const porProvincia = ind("petroleo_gas", "Producción de petróleo por provincia");
const fichaNqn = porProvincia?.detalle?.find((x) => x.provincia === "Neuquén");
const cambiosProv = ind("petroleo_gas", "Quién explica el cambio de la producción de petróleo por provincia");
if (fichaNqn && cambiosProv) {
  const [a, m] = cambiosProv.unidad.match(/entre (\d{4})-(\d{2})/).slice(1);
  const orig = await call("leer_recurso", {
    url: porProvincia.fuente.descarga,
    filtros: [
      { columna: "provincia", operador: "igual", valor: "Neuquén" },
      { columna: "anio", operador: "igual", valor: a },
      { columna: "mes", operador: "igual", valor: String(Number(m)) },
    ],
  });
  const valorOrig = orig?.filas?.length === 1 ? Number(orig.filas[0].produccion_petroleo_promedio_dia_m3) : NaN;
  check(Math.abs(valorOrig - fichaNqn.valor_un_anio_antes) <= 1, `panorama petróleo: Neuquén un año antes coincide con el archivo original (${fichaNqn.valor_un_anio_antes} y ${valorOrig})`);
  check(Math.abs(fichaNqn.valor - fichaNqn.valor_un_anio_antes - fichaNqn.cambio) <= 1, "panorama petróleo: el cambio de Neuquén es la resta de los dos meses");
  check(cambiosProv.detalle?.[0]?.mayores_subas?.[0]?.provincia === "Neuquén", "panorama petróleo: Neuquén es la provincia que más explica el cambio");
} else check(false, "panorama petróleo: trae la comparación por provincia con un año antes");
// En la nube, los panoramas se entregan ya calculados (scripts/panoramas.mjs, una vez por día desde Argentina): calcularlos
// en vivo puede pasarse del límite de CPU de Cloudflare. Si el cálculo diario se corta, esta prueba avisa.
if (remoteUrl) {
  const edad = (Date.now() - Date.parse(panoramas.petroleo_gas?.calculado)) / 86400000;
  check(edad <= 3, `panorama en la nube: ya calculado hace ${Number.isFinite(edad) ? edad.toFixed(1) : "?"} días (máximo 3)`);
}
const caba = await call("panorama_sector", { sector: "telecomunicaciones", provincia: "Ciudad Autónoma de Buenos Aires" });
check(caba?.indicadores?.some((i) => i.indicador.includes("cada 100 hogares")), "panorama telecomunicaciones: 'Ciudad Autónoma de Buenos Aires' encuentra a CABA");
const inexistente = await call("panorama_sector", { sector: "mineria", provincia: "Narnia" });
check(inexistente?.indicadores?.length === 0 && inexistente?.no_disponibles?.length > 0, "panorama con una provincia que no existe: no inventa cifras");

}

// buscar_datasets marca los datasets clave del sector.
const litio = await call("buscar_datasets", { consulta: "litio exportaciones", limite: 3 }, { lentoTolerable: true });
if (litio !== undefined) check(litio?.destacados_del_sector?.some((d) => d.id === "comercio-de-minerales-de-argentina-siacam"), "buscar_datasets 'litio': destaca el comercio de minerales del SIACAM");

// ---------- Links de fuente: todos de *.gob.ar y todos abren ----------

const CLAVES_LINK = ["ficha_dataset", "descarga", "descarga_csv"];
function linksDe(obj, out = []) {
  if (Array.isArray(obj)) obj.forEach((x) => linksDe(x, out));
  else if (obj && typeof obj === "object")
    for (const [k, v] of Object.entries(obj)) {
      if (CLAVES_LINK.includes(k) && typeof v === "string") out.push(v);
      else linksDe(v, out);
    }
  return out;
}
async function abre(url) {
  // Fuera de Argentina, datos.gob.ar sirve el portal anterior y puede tardar minutos: ahí solo se informa como aviso,
  // así que se espera menos para que la corrida no pase el límite de tiempo de GitHub Actions.
  const espera = fueraDeArgentina && new URL(url).hostname === "datos.gob.ar" ? 15_000 : 60_000;
  for (const method of ["HEAD", "GET"]) {
    try {
      const r = await fetch(url, { method, redirect: "follow", headers: method === "GET" ? { Range: "bytes=0-1023" } : {}, signal: AbortSignal.timeout(espera) });
      await r.body?.cancel().catch(() => {});
      if (r.status < 400) return r.status;
      if (method === "GET") return r.status;
    } catch (e) {
      if (method === "GET") return e.name;
    }
  }
}
const respuestasConLinks = { buscar_datasets: busq, leer_recurso: muestra, buscar_series: series?.slice?.(0, 1), obtener_series: nivel, buscar_codigos: panaderia, agrupar: agrupado };
for (const [herramienta, resp] of Object.entries(respuestasConLinks)) {
  if (!resp) continue;
  const links = [...new Set(linksDe(resp))].slice(0, 3);
  check(links.length > 0, `links: ${herramienta} trae al menos un link de fuente`);
  for (const url of links) {
    const host = new URL(url).hostname;
    const estado = await abre(url);
    const ok = /(^|\.)gob\.ar$/.test(host) && typeof estado === "number" && estado < 400;
    // Fuera de Argentina, datos.gob.ar sirve el portal anterior: es lento y no tiene las fichas nuevas. Desde Argentina
    // (donde está quien hace clic) sí abren; acá se informa como AVISO.
    if (!ok && fueraDeArgentina && host === "datos.gob.ar") console.log(`  AVISO links: ${herramienta} → ${url.slice(0, 90)} (${estado}): portal anterior fuera de Argentina`);
    else check(ok, `links: ${herramienta} → ${url.slice(0, 90)} (${estado})`);
  }
}
if (!fueraDeArgentina) check(/^https:\/\/datos\.gob\.ar\/dataset\//.test(nivel?.series?.[0]?.ficha_dataset ?? ""), "links: obtener_series encuentra la ficha del IPC en datos.gob.ar");

// ---------- Ícono del conector ----------

// Copias de Energía y Minería (solo en la nube): existen, están al día y son idénticas al original.
if (remoteUrl) {
  const URL_MINERIA = "https://www.mecon.gob.ar/dataset/Comercio/expominerales-siacam.csv";
  const expo = await call("leer_recurso", { url: URL_MINERIA, filas: 3, contar: true });
  check(!!expo?.copia?.descargada && expo.filas?.length === 3, "Minería: exportaciones por mineral se leen desde la copia diaria");
  // La copia se verifica todos los días desde Argentina (tarea programada): si pasan más de 3 días, algo dejó de correr.
  const dias = expo?.copia?.verificada ? (Date.now() - Date.parse(expo.copia.verificada)) / 864e5 : Infinity;
  check(dias <= 3, `Copias: la última verificación contra el original fue hace ${Number.isFinite(dias) ? dias.toFixed(1) : "?"} días (máximo 3)`);
  // Desde Argentina se puede comparar con el archivo original: misma cantidad de filas.
  if (!fueraDeArgentina && expo?.filas_leidas) {
    const original = (await (await fuente(URL_MINERIA)).text()).trim().split(/\r?\n/).length - 1;
    check(expo.filas_leidas === original, `Minería: la copia tiene las mismas filas que el original (${original})`);
  }
}

const info = client.getServerVersion();
check(info?.icons?.some((i) => i.mimeType === "image/svg+xml") && info.icons.some((i) => i.mimeType === "image/png"), "ícono: el servidor declara su ícono en SVG y PNG");
if (remoteUrl) {
  const base = new URL(remoteUrl).origin;
  for (const [ruta, tipo] of [["/favicon.ico", "image/x-icon"], ["/favicon.svg", "image/svg+xml"], ["/apple-touch-icon.png", "image/png"], ["/icon.png", "image/png"]]) {
    const r = await fetch(base + ruta, { redirect: "manual" });
    const bytes = (await r.arrayBuffer()).byteLength;
    check(r.status === 200 && r.headers.get("content-type") === tipo && bytes > 100, `ícono: ${ruta} responde ${tipo} (${r.status}, ${bytes} bytes)`);
  }
  const raiz = await (await fetch(base + "/", { redirect: "manual" })).text();
  check(raiz.includes('rel="icon"') && raiz.includes("florenciaux.com/mcp-datosgobar"), "ícono: la raíz declara el ícono y enlaza la página del conector");
  // Sin redirección ni canónica hacia el portfolio: si no, Google le asigna el ícono de florenciaux.com.
  check(!raiz.includes("http-equiv=\"refresh\"") && raiz.includes('rel="canonical" href="https://datos.florenciaux.com/"'), "ícono: la raíz es una página propia (sin redirección, canónica a sí misma)");
  // Dirección pública del tablero de industrias: el panorama ya calculado, con la serie de cada indicador.
  const api = await fetch(base + "/api/panorama?sector=petroleo_gas&provincia=Neuquén", { redirect: "manual" });
  const pa = api.status === 200 ? await api.json() : null;
  const petroleoApi = pa?.indicadores?.find((i) => i.indicador.startsWith("Producción de petróleo"));
  check(api.headers.get("access-control-allow-origin") === "*" && pa?.desactualizado === false, `api/panorama: responde al día y se puede leer desde otro sitio (${api.status})`);
  check(petroleoApi?.serie?.length === 24 && petroleoApi.serie.at(-1).valor === petroleoApi.valor, "api/panorama: la producción de petróleo de Neuquén trae 24 meses y el último coincide con la cifra");
  const malo = await fetch(base + "/api/panorama?sector=narnia", { redirect: "manual" });
  check(malo.status === 400, `api/panorama: rechaza un sector que no existe (${malo.status})`);
  // Copias de los archivos de Energía que el tablero lee completos (los listados de empresas).
  for (const [dataset, columna] of [["precios-en-surtidor", "empresabandera"], ["generacion-electrica-centrales-de-generacion", "nombre_agente"], ["centrales-energia-renovables", "proyecto"]]) {
    const r = await fetch(`${base}/api/copia?dataset=${dataset}`, { redirect: "manual" });
    const csv = r.status === 200 ? await r.text() : "";
    check(csv.split("\n")[0].includes(columna) && csv.split("\n").length > 100 && !!r.headers.get("x-copia-verificada") && /^text\/csv\b/.test(r.headers.get("content-type") ?? ""), `api/copia: ${dataset} completo, con fecha y como text/csv (${r.status}, ${csv.length} caracteres)`);
  }
  const ajeno = await fetch(base + "/api/copia?dataset=constructor", { redirect: "manual" });
  check(ajeno.status === 400, `api/copia: rechaza un dataset fuera de la lista (${ajeno.status})`);
  const robots = await fetch(base + "/robots.txt", { redirect: "manual" });
  check(robots.status === 200 && (await robots.text()).includes("Allow: /"), "robots.txt permite indexar la raíz");
}

// ---------- Portales provinciales (dominios gov.ar) ----------
{
  const busq = await call("buscar_datasets", { consulta: "vaca muerta areas operadora", limite: 3 });
  const nqn = busq?.fuentes_provinciales?.find((f) => f.provincia === "Neuquén");
  check(nqn && /neuquen\.gov\.ar/.test(nqn.descarga), "buscar_datasets: ofrece las áreas hidrocarburíferas de Neuquén como fuente provincial");
  if (nqn) {
    const areas = await call("leer_recurso", { url: nqn.descarga, filtros: [{ columna: "operador", operador: "contiene", valor: "YPF" }], filas: 5 });
    check(areas?.filas?.length > 0 && areas.columnas?.includes("titular"), `leer_recurso: lee el portal de Neuquén (gov.ar) y filtra las áreas que opera YPF (${areas?.filas_que_cumplen ?? areas?.filas?.length})`);
  }
}

{
  const busq = await call("buscar_datasets", { consulta: "minas cobre", limite: 3 });
  const sj = busq?.fuentes_provinciales?.find((f) => f.provincia === "San Juan");
  check(sj && /sanjuan\.gob\.ar/.test(sj.descarga), "buscar_datasets: ofrece el padrón de minas de San Juan como fuente provincial");
  if (sj) {
    const minas = await call("leer_recurso", { url: sj.descarga, filtros: [{ columna: "minerales", operador: "contiene", valor: "Cobre" }], filas: 3 });
    check(minas?.filas?.length > 0 && minas.columnas?.includes("titular"), "leer_recurso: lee el catastro minero de San Juan y filtra las minas de cobre");
  }
}

// ---------- INDEC (Catálogo API-INDEC) ----------
{
  const lista = await call("datos_indec", { accion: "listar" });
  check(lista?.tablas?.some((t) => t.id === "ipc_nacional") && lista.tablas.length >= 15 && /CC BY-SA/.test(lista.cita), `datos_indec listar: trae las tablas del INDEC y la cita de la licencia (${lista?.tablas?.length})`);
  const desc = await call("datos_indec", { accion: "describir", tabla: "ipc_nacional" });
  check(desc?.columnas?.some((c) => c.nombre === "valor") && desc.columna_de_periodo === "periodo", "datos_indec describir: columnas y columna de período del IPC");
  const filtrosIpc = [
    { columna: "descripcion", operador: "igual", valor: "Nivel General" },
    { columna: "region", operador: "igual", valor: "Nacional" },
    { columna: "tipo_de_indicador", operador: "igual", valor: "v_m" },
  ];
  if (tokenIndec) {
    check(desc?.valores_en_el_periodo_mas_reciente?.region?.includes("Nacional"), "datos_indec describir: muestra los valores de cada columna (región Nacional)");
    const ipc = await call("datos_indec", { tabla: "ipc_nacional", ultimo_periodo: true, filtros: filtrosIpc });
    const fila = ipc?.filas?.[0];
    check(ipc?.filas?.length === 1 && typeof fila?.valor === "number" && /^\d{6}$/.test(fila.periodo), `datos_indec: IPC nacional, variación mensual del último mes (${fila?.periodo}: ${fila?.valor} %)`);
    // El INDEC publica antes que la API de Series de Tiempo: su último mes nunca es anterior.
    const serie = await call("obtener_series", { ids: ["148.3_INIVELNAL_DICI_M_26"], ultimos: 1 });
    const mesSerie = String(serie?.datos_hasta ?? "").slice(0, 7).replace("-", "");
    check(fila && mesSerie && fila.periodo >= mesSerie, `datos_indec: el IPC del INDEC llega al menos al mismo mes que Series de Tiempo (${fila?.periodo} y ${mesSerie})`);
    check(!String(JSON.stringify(ipc ?? null)).includes("Bearer") && /api\.indec\.gob\.ar/.test(ipc?.consulta ?? ""), "datos_indec: devuelve el link de la consulta sin el token");
    const mala = await call("datos_indec", { tabla: "ipc_nacional", filtros: [{ columna: "provincia", operador: "igual", valor: "x" }] }, { expectError: true });
    check(/provincia/.test(mala ?? "") && /Columnas de ipc_nacional/.test(mala ?? ""), "datos_indec: una columna inexistente explica cuáles hay");
    const vacia = await call("datos_indec", { tabla: "ipc_nacional", filtros: [{ columna: "region", operador: "igual", valor: "Narnia" }] });
    check(vacia?.total_que_cumple_los_filtros === 0 && /Ninguna fila/.test(vacia?.aviso ?? ""), "datos_indec: sin coincidencias, avisa y sugiere describir");
  } else {
    const sinToken = await call("datos_indec", { tabla: "ipc_nacional", ultimo_periodo: true, filtros: filtrosIpc }, { expectError: true });
    check(/token/.test(sinToken ?? "") && /api\.indec\.gob\.ar/.test(sinToken ?? ""), "datos_indec sin token: explica cómo conseguirlo");
  }
}

await client.close();
console.log(`\n${failures ? `${failures} prueba(s) fallaron` : "Todas las pruebas pasaron"}`);
if (externas) {
  console.log(`${externas} comprobación(es) no se pudieron hacer porque un portal del Estado no respondió (no es una falla del conector).`);
  // En GitHub Actions queda como aviso amarillo en la corrida, sin mandar mail.
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${externas} comprobación(es) sin hacer: un portal del Estado no respondió. El conector no falló.`);
}
process.exit(failures ? 1 : 0);
