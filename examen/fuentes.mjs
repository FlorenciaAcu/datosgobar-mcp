// Respuestas esperadas, calculadas desde los archivos y las APIs originales, sin pasar por el código del conector.
// A propósito está escrito de otra forma que src/: si los dos coinciden, no es porque comparten un error.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const CEP = "https://cdn.produccion.gob.ar/cdn-cep";
const guardado = new Map();
const unaVez = (clave, fn) => {
  if (!guardado.has(clave)) guardado.set(clave, fn());
  return guardado.get(clave);
};

const filasCsv = (texto) => {
  const [cab, ...resto] = texto.replace(/^\ufeff/, "").trim().split(/\r?\n/);
  const cols = cab.split(",");
  return resto.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
};

/** El final de un CSV grande, con su encabezado. */
const finalCsv = (url, mb) =>
  unaVez(url, async () => {
    const [ini, fin] = await Promise.all(["bytes=0-300", `bytes=-${mb * 1e6}`].map(async (Range) => (await fetch(url, { headers: { Range } })).text()));
    return filasCsv(ini.split("\n")[0].trim() + fin.slice(fin.indexOf("\n")));
  });

const establecimientosCsv = () =>
  unaVez("est", async () => filasCsv(await (await fetch(`${CEP}/establecimientos-productivos/Datos_por_departamento_y_actividad.csv`)).text()));

/** Establecimientos de unas actividades en un departamento (código CEP XXI) o en todo el país, en el último año. */
export async function establecimientos(codigos, depto) {
  const filas = await establecimientosCsv();
  const anio = filas.at(-1).anio;
  return filas
    .filter((f) => f.anio === anio && codigos.includes(Number(f.clae6)) && (depto === undefined || Number(f.in_departamentos) === depto))
    .reduce((s, f) => s + Number(f.Establecimientos), 0);
}
export async function establecimientosProvincia(codigos, provinciaId) {
  const filas = await establecimientosCsv();
  const anio = filas.at(-1).anio;
  return filas
    .filter((f) => f.anio === anio && codigos.includes(Number(f.clae6)) && Number(f.provincia_id) === provinciaId)
    .reduce((s, f) => s + Number(f.Establecimientos), 0);
}

const SAL = `${CEP}/datos-por-departamento/salarios/w_median_depto_priv_clae2.csv`;
const SAL_TOTAL = `${CEP}/datos-por-departamento/salarios/w_median_depto_priv.csv`;
const PUESTOS = `${CEP}/datos-por-departamento/puestos/puestos_depto_priv_por_clae2.csv`;

/** Salario mediano de una rama (o de todas, sin rama) en un departamento, en el último mes. */
export async function salario(depto, rama) {
  const filas = rama === undefined ? await finalCsv(SAL_TOTAL, 0.2) : await finalCsv(SAL, 2);
  const mes = filas.at(-1).fecha;
  const f = filas.find((x) => x.fecha === mes && Number(x.codigo_departamento_indec) === depto && (rama === undefined || Number(x.clae2) === rama));
  return Number(f.w_median);
}
export async function puestos(depto, rama, aniosAntes = 0) {
  const filas = await finalCsv(PUESTOS, 14);
  const u = filas.at(-1).fecha;
  const mes = `${Number(u.slice(0, 4)) - aniosAntes}${u.slice(4)}`;
  return filas
    .filter((x) => x.fecha === mes && Number(x.codigo_departamento_indec) === depto && Number(x.puestos) > 0 && Number(x.clae2) !== 999 && (rama === undefined || Number(x.clae2) === rama))
    .reduce((s, x) => s + Number(x.puestos), 0);
}

/** Serie oficial como Map de "AAAA-MM" a valor (promedio del mes si es diaria). */
export const serie = (id, promedioMensual = false) =>
  unaVez(id + promedioMensual, async () => {
    const extra = promedioMensual ? "&collapse=month&collapse_aggregation=avg" : "";
    const csv = await (await fetch(`https://apis.datos.gob.ar/series/api/series/?ids=${id}&limit=1000&sort=desc&format=csv${extra}`)).text();
    const m = new Map();
    for (const l of csv.trim().split(/\r?\n/).slice(1)) {
      const [f, v] = l.split(",");
      if (v !== "") m.set(f.slice(0, 7), Number(v));
    }
    return new Map([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
  });
export const ultimo = (m) => [...m].at(-1);

let conector;
/** Filas crudas de un archivo que no acepta conexiones de afuera del país: del original o, si no se puede, de la copia diaria. */
export const archivo = (url, filtros) =>
  unaVez(url + JSON.stringify(filtros), async () => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(40_000) });
      if (r.ok) return { filas: filasCsv(await r.text()), copia: false };
    } catch {}
    if (!conector) {
      conector = new Client({ name: "datosgobar-examen", version: "1.0.0" });
      await conector.connect(
        new StreamableHTTPClientTransport(new URL("https://datos.florenciaux.com/mcp"), { requestInit: { headers: { "x-datosgobar-prueba": "1" } } }),
      );
    }
    const r = await conector.callTool({ name: "leer_recurso", arguments: { url, filtros, filas: 200 } });
    if (r.isError) throw new Error(r.content[0].text);
    return { filas: JSON.parse(r.content[0].text).filas, copia: true };
  });
export const cerrar = () => conector?.close();
