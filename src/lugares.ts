// Perfil de un lugar y, si se pide, de un rubro en ese lugar: competencia, empleo y salarios juntos (perfil_lugar).
//
// Los archivos del CEP XXI pesan entre 10 y 104 MB, pero están ordenados por fecha: el último período está al final. Se baja
// solo ese tramo (pedido HTTP "Range"), así la respuesta sale en segundos y entra en los límites de Cloudflare.
// Cada bloque se calcula por separado: si una fuente no responde, se informa en no_disponibles y el resto sigue siendo válido.
import { buildUrl, fetchJson, USER_AGENT } from "./http.js";
import { conCache } from "./cache.js";
import { fold } from "./csv.js";
import { claveProvincia, esProvincia, PROVINCIAS } from "./sectores.js";
import { cercanasA, interpretarRubro, type Actividad, type RubroInterpretado } from "./rubros.js";
import { POBLACION, POBLACION_DESDE } from "./poblacion.js";

const CEP = "https://cdn.produccion.gob.ar/cdn-cep";
const SERIES = "https://apis.datos.gob.ar/series/api/series/";
const GEOREF = "https://apis.datos.gob.ar/georef/api";
const FICHA = "https://datos.gob.ar/dataset";
const DIA = 24 * 3600;

const ARCHIVOS = {
  establecimientos: `${CEP}/establecimientos-productivos/Datos_por_departamento_y_actividad.csv`,
  puestos: `${CEP}/datos-por-departamento/puestos/puestos_depto_priv_por_clae2.csv`,
  salarios: `${CEP}/datos-por-departamento/salarios/w_median_depto_priv_clae2.csv`,
  salarioTotal: `${CEP}/datos-por-departamento/salarios/w_median_depto_priv.csv`,
} as const;

const SERIE_IPC = "148.3_INIVELNAL_DICI_M_26"; // INDEC, nivel general nacional
const SERIE_RIPTE = "158.1_REPTE_0_0_5"; // salario promedio de los trabajadores registrados estables
/** Empleo privado registrado nacional por gran sector (trimestral, con estacionalidad), según la letra del CLAE. */
const SERIES_EMPLEO: Record<string, [string, string]> = {
  A: ["155.1_ACULTURSCA_C_0_0_27", "Agricultura, ganadería y pesca"],
  B: ["155.1_MRIA_PELEO_C_0_0_16", "Minería y petróleo"],
  C: ["155.1_ISTRIARIA_C_0_0_9", "Industria"],
  D: ["155.1_ETRICIDGUA_C_0_0_21", "Electricidad, gas y agua"],
  E: ["155.1_ETRICIDGUA_C_0_0_21", "Electricidad, gas y agua"],
  F: ["155.1_CTRUCCIION_C_0_0_12", "Construcción"],
  G: ["155.1_CRCIOCIO_C_0_0_8", "Comercio"],
};
const SERIE_SERVICIOS: [string, string] = ["155.1_SICIOSIOS_C_0_0_9", "Servicios"];
const SERIE_EMPLEO_TOTAL: [string, string] = ["155.1_TLTAL_C_0_0_5", "Total del empleo privado registrado"];

/** Asalariados privados registrados por provincia (mensual, miles de personas, sin estacionalidad). Por id de provincia. */
const SERIES_PROVINCIA: Record<number, string> = {
  2: "154.2_CABA_S_0_0_4", 6: "154.2_BOS_AIRRES_S_0_0_12", 10: "154.2_CMARCARCA_S_0_0_9", 14: "154.2_COBAOBA_S_0_0_7", 18: "154.2_CIENTESTES_S_0_0_10",
  22: "154.2_COACO_S_0_0_5", 26: "154.2_CUTBUT_S_0_0_6", 30: "154.2_EE_RIOSIOS_S_0_0_10", 34: "154.2_FOSAOSA_S_0_0_7", 38: "154.2_JYJUY_S_0_0_5",
  42: "154.2_LAMPAMPA_S_0_0_8", 46: "154.2_LIOJAOJA_S_0_0_8", 50: "154.2_MOZAOZA_S_0_0_7", 54: "154.2_MONESNES_S_0_0_8", 58: "154.2_NUENUEN_S_0_0_7",
  62: "154.2_RNEGROGRO_S_0_0_9", 66: "154.2_SALTA_S_0_0_5", 70: "154.2_SJUANUAN_S_0_0_8", 74: "154.2_SLUISUIS_S_0_0_8", 78: "154.2_SA_CRUZRUZ_S_0_0_10",
  82: "154.2_SA_FE_FE_S_0_0_8", 86: "154.2_SIAGO_EERO_S_0_0_15", 90: "154.2_TMANMAN_S_0_0_7", 94: "154.2_TRA_FUEEGO_S_0_0_12",
};

/** Los archivos de puestos y salarios no abren CABA por comuna: usan este código para toda la ciudad. */
const CABA_CIUDAD = 2000;
const esComuna = (depto: number) => depto > 2000 && depto < 3000;
/** El CEP XXI usa códigos viejos para tres departamentos que se dividieron o cambiaron de código: INDEC → CEP XXI. */
const CEP_ESTABLECIMIENTOS: Record<number, number> = { 6218: 6217, 94008: 94007, 94015: 94014 };
/** En puestos y salarios, además, Lezama sigue sumado a Chascomús y Tolhuin a Río Grande. */
const CEP_EMPLEO: Record<number, number> = { ...CEP_ESTABLECIMIENTOS, 6466: 6217, 94011: 94007 };
const JUNTOS: Record<number, string> = { 6218: "Lezama", 6466: "Chascomús", 94008: "Tolhuin", 94011: "Río Grande" };
const INDEC_DE_CEP = new Map(Object.entries(CEP_ESTABLECIMIENTOS).map(([indec, cep]) => [cep, Number(indec)]));

/** El diccionario del CEP XXI con los códigos del INDEC y los departamentos que le faltan. */
function departamentosIndec(dicc: Departamento[]): Departamento[] {
  const nombres: Record<number, string> = { 6217: "Chascomús", 94007: "Río Grande" };
  return [
    ...dicc.map((d) => ({ ...d, codigo: INDEC_DE_CEP.get(d.codigo) ?? d.codigo, nombre: nombres[d.codigo] ?? d.nombre })),
    { codigo: 6466, nombre: "Lezama", provincia: "Buenos Aires" },
    { codigo: 66077, nombre: "La Caldera", provincia: "Salta" },
    { codigo: 94011, nombre: "Tolhuin", provincia: "Tierra del Fuego" },
  ];
}

const idProvincia = (depto: number) => Math.floor(depto / 1000);

const red = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const pct = (a: number, b: number | undefined) => (b ? red((a / b - 1) * 100) : null);
const texto = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- Lectura del tramo final de los archivos ----------

async function pedirTramo(url: string, rango: string): Promise<{ texto: string; inicio: number; total: number }> {
  let ultimo: unknown;
  for (let intento = 0; intento < 2; intento++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Range: `bytes=${rango}`, "Accept-Encoding": "identity" },
        signal: AbortSignal.timeout(30_000),
      });
      const m = /bytes (\d+)-\d+\/(\d+)/.exec(res.headers.get("content-range") ?? "");
      if (res.status !== 206 || !m) {
        // Sin soporte de tramos llegaría el archivo entero (hasta 104 MB): se corta.
        await res.body?.cancel();
        throw new Error(`${new URL(url).host} no entregó el tramo pedido del archivo (respondió ${res.status})`);
      }
      return { texto: await res.text(), inicio: Number(m[1]), total: Number(m[2]) };
    } catch (e) {
      ultimo = e;
    }
  }
  throw ultimo;
}

interface Bloque {
  /** "2023-11-01" o "2022": el valor de la primera columna. */
  periodo: string;
  /** Todas las líneas del período, con un salto de línea antes de cada una. */
  filas: string;
}
/** Lo que se guarda en caché: el período en la primera línea y después las filas. */
const aTexto = (b: Bloque) => b.periodo + b.filas;
const aBloque = (t: string): Bloque => {
  const i = t.indexOf("\n");
  return { periodo: t.slice(0, i), filas: t.slice(i) };
};

/** Filas del período más reciente. `estimado` es cuánto ocupa, en bytes; si no alcanza, se pide un tramo mayor. */
async function ultimoBloque(url: string, estimado: number): Promise<Bloque & { total?: number }> {
  return aBloque(
    await conCache(`tramo|ultimo|${url}`, DIA, async () => {
      for (let bytes = estimado; ; bytes *= 2) {
        const t = await pedirTramo(url, `-${bytes}`);
        // La primera línea del tramo suele venir cortada (o es el encabezado): se descarta.
        const cuerpo = t.texto.slice(t.texto.indexOf("\n")).replace(/\r/g, "").trimEnd();
        const periodo = cuerpo.slice(cuerpo.lastIndexOf("\n") + 1).split(",")[0];
        const desde = cuerpo.indexOf(`\n${periodo},`);
        // Si el período empieza más allá del principio del tramo, está completo.
        if (desde > 0 || t.inicio === 0) return aTexto({ periodo, filas: cuerpo.slice(desde) });
        if (bytes > 16e6) throw new Error("el último período del archivo es más grande de lo esperado");
      }
    }),
  );
}

/** Filas del mismo mes del año anterior: están unos 12 bloques antes del último, que ocupa `largo` bytes. */
async function bloqueAnioAnterior(url: string, ultimo: Bloque): Promise<Bloque> {
  const periodo = `${Number(ultimo.periodo.slice(0, 4)) - 1}${ultimo.periodo.slice(4)}`;
  return aBloque(
    await conCache(`tramo|${periodo}|${url}`, DIA, async () => {
      const { total } = await pedirTramo(url, "-1");
      const largo = ultimo.filas.length;
      for (const margen of [0.6, 2]) {
        const [a, b] = [Math.max(0, Math.floor(total - largo * (13 + margen))), Math.min(total - 1, Math.ceil(total - largo * (12 - margen)))];
        const t = (await pedirTramo(url, `${a}-${b}`)).texto.replace(/\r/g, "");
        const desde = t.indexOf(`\n${periodo},`);
        const ultima = t.lastIndexOf(`\n${periodo},`);
        const fin = t.indexOf("\n", ultima + 1);
        // Completo solo si antes hay otro período y después también.
        if (desde > 0 && fin > 0 && /^\n\d/.test(t.slice(fin, fin + 2)) && t.indexOf("\n") < desde) return aTexto({ periodo, filas: t.slice(desde, fin) });
      }
      throw new Error(`no se encontró ${periodo.slice(0, 7)} en el archivo`);
    }),
  );
}

/** Líneas que contienen `aguja`, sin partir el bloque entero (son cerca de 100.000 líneas). */
function* lineasCon(filas: string, aguja: string): Generator<string> {
  for (let i = filas.indexOf(aguja); i >= 0; ) {
    const ini = filas.lastIndexOf("\n", i) + 1;
    let fin = filas.indexOf("\n", i + 1);
    if (fin < 0) fin = filas.length;
    yield filas.slice(ini, fin);
    i = filas.indexOf(aguja, fin);
  }
}
/** Filas de un departamento en un bloque. Están juntas (los archivos vienen ordenados): se para al terminar la primera tanda. */
function* lineasDeDepto(b: Bloque, depto: number): Generator<string> {
  const aguja = `\n${b.periodo},${depto},`;
  for (let i = b.filas.indexOf(aguja); i >= 0 && b.filas.startsWith(aguja, i); ) {
    let fin = b.filas.indexOf("\n", i + 1);
    if (fin < 0) fin = b.filas.length;
    yield b.filas.slice(i + 1, fin);
    i = fin;
  }
}
function* lineas(filas: string): Generator<string> {
  for (let i = 1; i < filas.length; ) {
    let fin = filas.indexOf("\n", i);
    if (fin < 0) fin = filas.length;
    yield filas.slice(i, fin);
    i = fin + 1;
  }
}

// ---------- Establecimientos (competencia) ----------

interface Conteo {
  establecimientos: number;
  empleo: number;
}
const sumarConteo = (a: Conteo, l: string[]) => {
  a.establecimientos += Number(l[9]) || 0;
  a.empleo += Number(l[8]) || 0;
};
const vacio = (): Conteo => ({ establecimientos: 0, empleo: 0 });

/** Establecimientos y empleo de esas actividades en cada departamento del país. */
function rubroPorDepto(b: Bloque, actividades: Actividad[]) {
  const porDepto = new Map<number, Conteo>();
  const detalle = new Map<string, Conteo>(); // "depto|clae6"
  const anotar = (linea: string) => {
    const l = linea.split(",");
    const d = INDEC_DE_CEP.get(Number(l[1])) ?? Number(l[1]);
    if (!porDepto.has(d)) porDepto.set(d, vacio());
    sumarConteo(porDepto.get(d)!, l);
    const k = `${d}|${l[5]}`;
    if (!detalle.has(k)) detalle.set(k, vacio());
    sumarConteo(detalle.get(k)!, l);
  };
  if (actividades.length <= 30) {
    for (const a of actividades) for (const l of lineasCon(b.filas, `,${a.clae6},${a.clae2},`)) if (l.split(",")[5] === a.clae6) anotar(l);
  } else {
    const codigos = new Set(actividades.map((a) => a.clae6));
    for (const l of lineas(b.filas)) if (codigos.has(l.split(",", 6)[5])) anotar(l);
  }
  return { porDepto, detalle };
}

// ---------- Puestos y salarios (por rama, clae2) ----------

/** -99 es un dato reservado por secreto estadístico: nunca es un número. */
const RESERVADO = "-99";
interface ValorRama {
  valor?: number;
  reservado?: boolean;
}
const valorRama = (v: string): ValorRama => (v === RESERVADO || !Number.isFinite(Number(v)) || v === "" ? { reservado: true } : { valor: Number(v) });

/** rama → valor en un departamento. Las filas son fecha,depto,provincia,clae2,valor. */
function ramasDe(b: Bloque, depto: number): Map<string, ValorRama> {
  const out = new Map<string, ValorRama>();
  for (const l of lineasDeDepto(b, depto)) {
    const c = l.split(",");
    if (c[3] !== "999") out.set(c[3], valorRama(c[4]));
  }
  return out;
}
function sumaRamas(b: Bloque, deptos: number[]): Map<string, { valor: number; reservados: number }> {
  const out = new Map<string, { valor: number; reservados: number }>();
  for (const d of deptos)
    for (const [rama, v] of ramasDe(b, d)) {
      const a = out.get(rama) ?? { valor: 0, reservados: 0 };
      a.valor += v.valor ?? 0;
      a.reservados += v.reservado ? 1 : 0;
      out.set(rama, a);
    }
  return out;
}

// ---------- Resolver el lugar ----------

export interface Departamento {
  codigo: number;
  nombre: string;
  provincia: string;
}

interface LugarResuelto {
  nivel: "departamento" | "provincia";
  /** Lo que se pidió, con su nombre oficial: "Villa María". */
  nombre: string;
  /** Departamentos que lo componen (uno solo, salvo una provincia). */
  deptos: number[];
  departamento?: string;
  provincia: string;
  otras: string[];
  nota?: string;
}

const poblacion = (deptos: number[], anio: number): number | undefined => {
  let s = 0;
  for (const d of deptos) {
    const v = POBLACION[d]?.[anio - POBLACION_DESDE];
    if (v === undefined) return undefined;
    s += v;
  }
  return s;
};
const anioPoblacion = (anio: number) => Math.min(Math.max(anio, POBLACION_DESDE), POBLACION_DESDE + POBLACION[2007].length - 1);
const TODOS = Object.keys(POBLACION).map(Number);

const nombreOficialProvincia = (n: string) => PROVINCIAS.find((p) => claveProvincia(p) === claveProvincia(n)) ?? n;
const deLaProvincia = (deptos: Departamento[], provincia: string) => {
  const id = idProvincia(deptos.find((d) => claveProvincia(d.provincia) === claveProvincia(provincia))?.codigo ?? 0);
  // Desde la tabla de población, que tiene las comunas de CABA y los departamentos nuevos (Lezama, Tolhuin).
  return TODOS.filter((d) => idProvincia(d) === id);
};

async function resolverLugar(lugar: string, provincia: string | undefined, nivel: string | undefined, dicc: Departamento[]): Promise<LugarResuelto> {
  let nombre = lugar.trim().replace(/\s+/g, " ");
  // "Villa María, Córdoba" o "Villa María (Córdoba)"
  const partes = /^(.+?)\s*[,(]\s*(?:provincia de |pcia\.? (?:de )?)?([^,)]+)\)?\s*(?:,\s*argentina)?$/i.exec(nombre);
  if (partes && esProvincia(partes[2])) {
    nombre = partes[1];
    provincia ??= partes[2];
  } else nombre = nombre.replace(/,\s*argentina$/i, "");
  if (provincia && !esProvincia(provincia)) throw new Error(`No reconozco la provincia '${provincia}'. Las opciones son: ${PROVINCIAS.join(", ")}.`);
  const provinciaPedida = provincia ? nombreOficialProvincia(provincia) : undefined;

  const pideCiudad = /^(la )?(ciudad|capital|municipio|municipalidad|localidad) (de |del )/i.test(nombre) || /\b(capital|ciudad)$/i.test(nombre);
  if (nivel !== "departamento" && esProvincia(nombre) && (!pideCiudad || claveProvincia(nombre) === "caba") && (!provinciaPedida || claveProvincia(provinciaPedida) === claveProvincia(nombre))) {
    const p = nombreOficialProvincia(nombre);
    const deptos = deLaProvincia(dicc, p);
    return {
      nivel: "provincia",
      nombre: p,
      provincia: p,
      deptos,
      otras: [],
      ...(p !== "CABA" && { nota: `Se tomó la provincia entera. Para la ciudad del mismo nombre, pedir nivel='departamento' o 'ciudad de ${p}'.` }),
    };
  }
  if (nivel === "provincia") throw new Error(`'${lugar}' no es una provincia. Para una ciudad o un departamento, no indicar nivel.`);

  const limpio = nombre
    .replace(/^(la )?(ciudad|capital|municipio|municipalidad|localidad) (de |del )/i, "")
    .replace(/^(partido|departamento|depto\.?) (de |del )?/i, "")
    .replace(/\s+(capital|ciudad)$/i, "");
  const clave = fold(limpio);
  // "Córdoba capital" y "ciudad de Mendoza": la localidad que da nombre a la provincia, en esa provincia.
  const provBusqueda = provinciaPedida ?? (esProvincia(limpio) ? nombreOficialProvincia(limpio) : undefined);

  interface Candidato {
    depto: number;
    lugar: string;
    /** El nombre es el de un municipio o departamento, no solo el de un paraje. */
    principal: boolean;
    exacto: boolean;
  }
  const candidatos: Candidato[] = [];
  // Al partido de General San Martín se le dice "San Martín": en departamentos, el grado no cuenta.
  const sinGrado = (n: string) => fold(n).replace(/^(libertador general|general|gral\.?|coronel|cnel\.?|doctor|dr\.?|presidente|almirante|teniente general) /, "");
  const mismoDepto = (n: string) => fold(n) === clave || sinGrado(n) === clave;
  const enProvincia = (p: string) => !provBusqueda || claveProvincia(p) === claveProvincia(provBusqueda);
  for (const d of dicc) if (d.codigo !== CABA_CIUDAD && mismoDepto(d.nombre) && enProvincia(d.provincia)) candidatos.push({ depto: d.codigo, lugar: d.nombre, principal: true, exacto: true });

  const pedir = (tipo: string, nombreBuscado: string) =>
    fetchJson(
      buildUrl(`${GEOREF}/${tipo}`, { nombre: nombreBuscado, provincia: provBusqueda === "CABA" ? "Ciudad Autónoma de Buenos Aires" : provBusqueda, max: 100, aplanar: true }),
      15_000,
      1,
      { segundos: DIA },
    );
  const [locs, deps, munis] = await Promise.allSettled([pedir("localidades", limpio), pedir("departamentos", limpio), pedir("municipios", limpio)]);
  const lista = (r: PromiseSettledResult<any>, k: string): any[] => (r.status === "fulfilled" ? (r.value[k] ?? []) : []);
  const municipios = new Set(lista(munis, "municipios").filter((m) => fold(m.nombre) === clave).map((m) => m.id));
  for (const l of lista(locs, "localidades")) {
    const exacto = fold(l.nombre) === clave;
    // "Bariloche" es "San Carlos de Bariloche": el municipio principal de lo que devuelve la búsqueda parecida.
    candidatos.push({
      depto: Number(l.departamento_id),
      lugar: l.nombre,
      exacto,
      principal: exacto ? municipios.has(l.municipio_id) : fold(l.municipio_nombre ?? "") === fold(l.nombre),
    });
  }
  for (const d of lista(deps, "departamentos")) candidatos.push({ depto: Number(d.id), lugar: d.nombre, principal: true, exacto: mismoDepto(d.nombre) });

  const habitantes = (d: number) => poblacion([d], POBLACION_DESDE) ?? 0;
  const validos = candidatos.filter((c) => POBLACION[c.depto]);
  if (!validos.length) {
    if (locs.status === "rejected") throw new Error(`No se pudo ubicar '${lugar}': el servicio oficial de lugares (Georef) no respondió. Probá de nuevo en un momento o con el nombre del departamento.`);
    throw new Error(`No encontré '${lugar}'${provBusqueda ? ` en ${provBusqueda}` : ""} entre las localidades y los departamentos de Argentina. Revisá el nombre con georef_normalizar.`);
  }
  // Primero el nombre exacto; después, el que es municipio o departamento; después, el más poblado.
  validos.sort((a, b) => Number(b.exacto) - Number(a.exacto) || Number(b.principal) - Number(a.principal) || habitantes(b.depto) - habitantes(a.depto));
  const elegido = validos[0];
  const datos = (d: number, l?: any) => {
    const x = dicc.find((y) => y.codigo === d);
    const g = l ?? [...lista(locs, "localidades")].find((y) => Number(y.departamento_id) === d);
    const deGeoref = lista(deps, "departamentos").find((y) => Number(y.id) === d);
    return {
      departamento: (g?.departamento_nombre ?? deGeoref?.nombre ?? x?.nombre ?? String(d)) as string,
      provincia: nombreOficialProvincia(g?.provincia_nombre ?? deGeoref?.provincia_nombre ?? x?.provincia ?? ""),
    };
  };
  const vistos = new Set([elegido.depto]);
  const otras: string[] = [];
  for (const c of validos) {
    if (vistos.has(c.depto) || c.exacto !== elegido.exacto) continue;
    vistos.add(c.depto);
    const d = datos(c.depto);
    otras.push(fold(c.lugar) === fold(d.departamento) ? `departamento ${d.departamento}, ${d.provincia}` : `${c.lugar} (departamento ${d.departamento}), ${d.provincia}`);
  }
  const d = datos(elegido.depto);
  return {
    nivel: "departamento",
    nombre: elegido.lugar,
    deptos: [elegido.depto],
    ...d,
    otras: otras.slice(0, 6),
    ...(!elegido.exacto && { nota: `No hay un lugar llamado exactamente '${limpio}': se tomó el más parecido. Confirmarlo con quien pregunta.` }),
  };
}

// ---------- Precios, salarios e índices nacionales ----------

async function serie(ids: string[]): Promise<[string, ...(number | null)[]][]> {
  const r = await fetchJson(buildUrl(SERIES, { ids: ids.join(","), limit: 1000, sort: "desc", format: "json", metadata: "none" }), 20_000, 1, { segundos: 3 * 3600 });
  return (r.data as [string, ...(number | null)[]][]).reverse();
}

/** Valor de la columna `i` en un mes, y el último publicado. */
const valorEn = (datos: [string, ...(number | null)[]][], i: number, mes: string) => datos.find((f) => f[0].slice(0, 7) === mes)?.[i] as number | null | undefined;
const ultimoValor = (datos: [string, ...(number | null)[]][], i: number) => {
  for (let k = datos.length - 1; k >= 0; k--) if (typeof datos[k][i] === "number") return { mes: datos[k][0].slice(0, 7), valor: datos[k][i] as number };
  return undefined;
};

/** El último RIPTE salvo que repita, al centavo, uno de los meses anteriores: es un error de carga (agosto de 2026 igual a junio). */
const ultimoSinRepetir = (datos: [string, ...(number | null)[]][], i: number) => {
  const con = datos.filter((f) => typeof f[i] === "number");
  const repite = con.slice(-6, -1).some((f) => f[i] === con.at(-1)?.[i]);
  return ultimoValor(repite ? datos.slice(0, datos.indexOf(con.at(-1)!)) : datos, i);
};

const trimestre = (fecha: string) => `${["primer", "segundo", "tercer", "cuarto"][Math.floor((Number(fecha.slice(5, 7)) - 1) / 3)]} trimestre de ${fecha.slice(0, 4)}`;

// ---------- Perfil ----------

export interface PedidoPerfil {
  lugar: string;
  rubro?: string;
  provincia?: string;
  nivel?: "departamento" | "provincia";
  codigos_clae?: string[];
}
export interface Diccionarios {
  actividades: Actividad[];
  departamentos: Departamento[];
}

const miles = (n: number) => Math.round(n).toLocaleString("es-AR");
const corta = (d: string) => d.replace(/\s*\((?:No i|I)ncluye.*$/i, "").replace(/\s+/g, " ").trim();
const mesesDesde = (periodo: string, hoy: Date) => (hoy.getUTCFullYear() - Number(periodo.slice(0, 4))) * 12 + hoy.getUTCMonth() + 1 - (Number(periodo.slice(5, 7)) || 12);

export async function perfilLugar(p: PedidoPerfil, diccionarios: Diccionarios, hoy = new Date()): Promise<Record<string, unknown>> {
  const dicc = { ...diccionarios, departamentos: departamentosIndec(diccionarios.departamentos) };
  const lugar = await resolverLugar(p.lugar, p.provincia, p.nivel, dicc.departamentos);
  const pideRubro = !!(p.rubro?.trim() || p.codigos_clae?.length);
  const rubro: RubroInterpretado | undefined = pideRubro ? interpretarRubro(p.rubro, p.codigos_clae, dicc.actividades) : undefined;
  const conRubro = !!rubro?.actividades.length;

  // CABA no se abre por comuna en puestos y salarios.
  const esCaba = lugar.deptos.every(esComuna);
  const deptosEmpleo = esCaba ? [CABA_CIUDAD] : [...new Set(lugar.deptos.map((d) => CEP_EMPLEO[d] ?? d))];
  const unSoloSalario = deptosEmpleo.length === 1;
  const soloCiudad = esCaba && lugar.nivel === "departamento";
  const provincia = deLaProvincia(dicc.departamentos, lugar.provincia);
  const nombreDepto = (cod: number) => {
    const d = INDEC_DE_CEP.get(cod) ?? cod;
    return dicc.departamentos.find((x) => x.codigo === d)?.nombre ?? (esComuna(d) ? `Comuna ${(d - 2000) / 7}` : String(d));
  };
  const donde = lugar.nivel === "provincia" ? lugar.nombre : lugar.departamento!;
  const provinciaTexto = lugar.provincia === "CABA" ? "Ciudad de Buenos Aires" : `provincia de ${lugar.provincia}`;

  const noDisponibles: { dato: string; motivo: string }[] = [];
  const bloque = async <T>(dato: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      noDisponibles.push({ dato, motivo: texto(e) });
      return undefined;
    }
  };
  const nombreRama = (c: string) => dicc.actividades.find((a) => a.clae2 === c)?.clae2_desc.trim() ?? c;
  const ramasPedidas = conRubro ? [...new Set(rubro!.actividades.map((a) => a.clae2))] : [];

  // El nivel de detalle del rubro: 6 dígitos en establecimientos; en puestos y salarios, la rama de 2 dígitos.
  const competencia = bloque(conRubro ? "Competencia (establecimientos del rubro)" : "Establecimientos por actividad", async () => {
    const b = await ultimoBloque(ARCHIVOS.establecimientos, 5_700_000);
    const anio = Number(b.periodo);
    const delLugar = new Set(lugar.deptos);
    if (!conRubro) {
      const total = vacio();
      const porActividad = new Map<string, Conteo>();
      for (const d of lugar.deptos)
        for (const linea of lineasDeDepto(b, CEP_ESTABLECIMIENTOS[d] ?? d)) {
          const l = linea.split(",");
          sumarConteo(total, l);
          if (!porActividad.has(l[5])) porActividad.set(l[5], vacio());
          sumarConteo(porActividad.get(l[5])!, l);
        }
      return {
        anio,
        establecimientos: total.establecimientos,
        empleo_registrado: total.empleo,
        rubros_con_mas_establecimientos: [...porActividad]
          .sort((x, y) => y[1].establecimientos - x[1].establecimientos)
          .slice(0, 8)
          .map(([c, v]) => ({ clae6: c, actividad: corta(dicc.actividades.find((a) => a.clae6 === c)?.clae6_desc ?? "Sin clasificar"), ...v })),
      };
    }
    const { porDepto, detalle } = rubroPorDepto(b, rubro!.actividades);
    const sumar = (deptos: Iterable<number>) => {
      const s = vacio();
      for (const d of deptos) {
        const c = porDepto.get(d);
        if (c) (s.establecimientos += c.establecimientos), (s.empleo += c.empleo);
      }
      return s;
    };
    const actividadesCercanas = rubro!.criterio === "rubro conocido" ? cercanasA(rubro!.actividades, dicc.actividades) : [];
    const cercanas = actividadesCercanas.length ? rubroPorDepto(b, actividadesCercanas) : undefined;
    const sumarDe = (m: Map<number, Conteo>, deptos: number[]) => deptos.reduce((s, d) => s + (m.get(d)?.establecimientos ?? 0), 0);
    const local = sumar(lugar.deptos);
    const enProvincia = sumar(provincia);
    const enPais = sumar(porDepto.keys());
    const habitantesPor = (deptos: number[], c: Conteo) => {
      const hab = poblacion(deptos, anioPoblacion(anio));
      return hab && c.establecimientos ? Math.round(hab / c.establecimientos) : null;
    };
    const ratio = {
      [lugar.nivel === "provincia" ? lugar.nombre : lugar.departamento!]: habitantesPor(lugar.deptos, local),
      ...(lugar.nivel === "departamento" && { [provinciaTexto]: habitantesPor(provincia, enProvincia) }),
      país: habitantesPor(TODOS, enPais),
    };
    const [propio, referencia] = [habitantesPor(lugar.deptos, local), lugar.nivel === "provincia" ? ratio.país : habitantesPor(provincia, enProvincia)];
    const vsReferencia = lugar.nivel === "provincia" ? "en el país" : lugar.provincia === "CABA" ? "en toda la Ciudad de Buenos Aires" : `en la provincia de ${lugar.provincia}`;
    // Más habitantes por establecimiento = menos competencia registrada por persona.
    const lectura = !local.establecimientos
      ? `No figura ningún establecimiento del rubro con empleo registrado en ${donde} en ${anio}. No prueba que no haya: puede haber locales sin empleados registrados.`
      : propio && referencia
        ? `Hay un establecimiento cada ${miles(propio)} habitantes; ${vsReferencia}, uno cada ${miles(referencia)}. ` +
          (Math.abs(propio / referencia - 1) < 0.1
            ? "La cantidad de competidores por habitante es parecida."
            : propio < referencia
              ? `Hay ${referencia / propio >= 2 ? `${red(referencia / propio).toLocaleString("es-AR")} veces la cantidad de` : `${red((referencia / propio - 1) * 100, 0)} % más`} competidores por habitante ${referencia / propio >= 2 ? "que hay" : "que"} ${vsReferencia}.`
              : `Hay ${red((1 - referencia / propio) * 100, 0)} % menos competidores por habitante que ${vsReferencia}.`)
        : undefined;
    // Lugares de tamaño parecido, para tener con qué comparar.
    const habLugar = poblacion(lugar.deptos, anioPoblacion(anio)) ?? 0;
    const parecidos =
      lugar.nivel === "departamento"
        ? provincia
            .filter((d) => !delLugar.has(d))
            .map((d) => ({ d, hab: poblacion([d], anioPoblacion(anio)) ?? 0 }))
            .filter((x) => x.hab > habLugar / 2 && x.hab < habLugar * 2)
            .sort((x, y) => Math.abs(Math.log(x.hab / habLugar)) - Math.abs(Math.log(y.hab / habLugar)))
            .slice(0, 4)
            .map(({ d, hab }) => ({ departamento: nombreDepto(d), habitantes: hab, establecimientos: porDepto.get(d)?.establecimientos ?? 0, habitantes_por_establecimiento: habitantesPor([d], porDepto.get(d) ?? vacio()) }))
        : [];
    const porActividad = rubro!.actividades
      .map((a) => ({ clae6: a.clae6, actividad: corta(a.clae6_desc), ...lugar.deptos.reduce((s, d) => {
        const c = detalle.get(`${d}|${a.clae6}`);
        return c ? { establecimientos: s.establecimientos + c.establecimientos, empleo: s.empleo + c.empleo } : s;
      }, vacio()) }))
      .sort((x, y) => y.establecimientos - x.establecimientos);
    return {
      anio,
      establecimientos: local.establecimientos,
      empleo_registrado: local.empleo,
      ...(local.establecimientos && { empleados_por_establecimiento: red(local.empleo / local.establecimientos) }),
      habitantes_por_establecimiento: ratio,
      habitantes_por_establecimiento_anio: anio,
      lectura,
      ...(rubro!.actividades.length > 1 && { por_actividad: porActividad.filter((x) => x.establecimientos).slice(0, 8) }),
      ...(cercanas && {
        actividades_cercanas: {
          nota: "Muchos negocios de este tipo se registran en estas otras actividades. No están sumadas arriba: mencionarlas para no subestimar la competencia.",
          establecimientos: sumarDe(cercanas.porDepto, lugar.deptos),
          actividades: actividadesCercanas.map((a) => corta(a.clae6_desc)),
        },
      }),
      ...(parecidos.length && { departamentos_de_tamano_parecido: parecidos }),
      ...(lugar.nivel === "provincia" && {
        departamentos_con_mas: lugar.deptos
          .map((d) => ({ departamento: nombreDepto(d), establecimientos: porDepto.get(d)?.establecimientos ?? 0, habitantes_por_establecimiento: habitantesPor([d], porDepto.get(d) ?? vacio()) }))
          .sort((x, y) => y.establecimientos - x.establecimientos)
          .slice(0, 6),
      }),
    };
  });

  const bloquePuestos = ultimoBloque(ARCHIVOS.puestos, 1_100_000);
  const bloqueSalarios = ultimoBloque(ARCHIVOS.salarios, 1_200_000);
  for (const b of [bloquePuestos, bloqueSalarios]) b.catch(() => {}); // cada uso lo informa por su cuenta

  /** Ramas a mostrar: las del rubro, de mayor a menor empleo en el lugar. */
  const ramasEnFoco = (actual: Map<string, { valor: number }>) => [...ramasPedidas].sort((x, y) => (actual.get(y)?.valor ?? 0) - (actual.get(x)?.valor ?? 0)).slice(0, 3);

  const empleo = bloque("Empleo registrado del lugar", async () => {
    const b = await bloquePuestos;
    const antes = await bloqueAnioAnterior(ARCHIVOS.puestos, b).then((x) => sumaRamas(x, deptosEmpleo)).catch(() => undefined);
    const actual = sumaRamas(b, deptosEmpleo);
    if (!actual.size) throw new Error(`el archivo de puestos no tiene datos de ${donde}`);
    const total = [...actual.values()].reduce((s, v) => s + v.valor, 0);
    const totalAntes = antes && [...antes.values()].reduce((s, v) => s + v.valor, 0);
    const base = { periodo: b.periodo.slice(0, 7), puestos_privados_registrados: total, variacion_anual_pct: pct(total, totalAntes) };
    const fila = (c: string) => {
      const v = actual.get(c);
      const prev = antes?.get(c);
      const reservado = v?.reservados ? { nota: unSoloSalario ? "Dato reservado: hay tan pocas empresas que no se publica." : `Suma sin ${v.reservados} departamento(s) con dato reservado.` } : {};
      return {
        clae2: c,
        rama: nombreRama(c),
        ...(v && !(unSoloSalario && v.reservados)
          ? { puestos: v.valor, variacion_anual_pct: prev?.reservados !== v.reservados ? null : pct(v.valor, prev?.valor), peso_en_el_empleo_pct: red((v.valor / total) * 100, v.valor / total < 0.01 ? 2 : 1) }
          : { puestos: v ? null : 0 }),
        ...reservado,
      };
    };
    if (conRubro) return { ...base, ramas_del_rubro: ramasEnFoco(actual).map(fila) };

    // En qué se especializa: peso de cada rama en el lugar frente a su peso en el país.
    const pais = new Map<string, number>();
    let totalPais = 0;
    for (const l of lineas(b.filas)) {
      const c = l.split(",");
      const v = Number(c[4]);
      if (v > 0) pais.set(c[3], (pais.get(c[3]) ?? 0) + v), (totalPais += v);
    }
    const ordenadas = [...actual].filter(([, v]) => v.valor > 0).sort((x, y) => y[1].valor - x[1].valor);
    return {
      ...base,
      ramas_con_mas_empleo: ordenadas.slice(0, 8).map(([c]) => fila(c)),
      ramas_en_las_que_se_especializa: ordenadas
        .filter(([, v]) => v.valor >= Math.max(50, total * 0.01))
        .map(([c, v]) => ({ rama: nombreRama(c), puestos: v.valor, veces_el_peso_nacional: red(v.valor / total / ((pais.get(c) ?? NaN) / totalPais)) }))
        .filter((x) => x.veces_el_peso_nacional >= 1.5)
        .sort((x, y) => y.veces_el_peso_nacional - x.veces_el_peso_nacional)
        .slice(0, 6),
    };
  });

  const salarios = bloque("Salarios del lugar", async () => {
    const [b, totales, indices] = await Promise.all([bloqueSalarios, ultimoBloque(ARCHIVOS.salarioTotal, 60_000).catch(() => undefined), serie([SERIE_IPC, SERIE_RIPTE]).catch(() => undefined)]);
    const antes = await bloqueAnioAnterior(ARCHIVOS.salarios, b).catch(() => undefined);
    const mes = b.periodo.slice(0, 7);
    const mesAntes = `${Number(mes.slice(0, 4)) - 1}${mes.slice(4)}`;
    const [ipcMes, ipcAntes, ipcHoy] = indices ? [valorEn(indices, 1, mes), valorEn(indices, 1, mesAntes), ultimoValor(indices, 1)] : [];
    const [ripteMes, ripteHoy] = indices ? [valorEn(indices, 2, mes), ultimoSinRepetir(indices, 2)] : [];
    const montos = (v: number, previo?: number) => ({
      mediana_bruta: v,
      ...(previo && ipcMes && ipcAntes && { variacion_anual_real_pct: red(((v / previo) * (ipcAntes / ipcMes) - 1) * 100) }),
      ...(ipcMes && ipcHoy && { [`en_pesos_de_${ipcHoy.mes}`]: Math.round((v * ipcHoy.valor) / ipcMes) }),
      ...(ripteMes && ripteHoy && { [`estimacion_a_${ripteHoy.mes}`]: Math.round((v * ripteHoy.valor) / ripteMes) }),
    });
    const base = {
      periodo: mes,
      metodo:
        "Salario mediano (la mitad gana más, la mitad menos), bruto, en pesos de ese mes." +
        (ipcHoy ? " 'en_pesos_de' lo ajusta por inflación (IPC)." : "") +
        (ripteHoy ? " 'estimacion_a' supone que subió igual que el salario registrado promedio del país (RIPTE): es una estimación, no un dato publicado." : ""),
    };
    if (!unSoloSalario) {
      const puestos = await bloquePuestos.catch(() => undefined);
      if (!conRubro || !puestos)
        return { ...base, aviso: "El salario mediano de una provincia no se puede calcular a partir de los departamentos. Pedir el perfil de un departamento o una ciudad." };
      const rama = ramasEnFoco(sumaRamas(puestos, deptosEmpleo))[0];
      return {
        ...base,
        aviso: "El salario mediano de una provincia no se puede calcular a partir de los departamentos: se muestran los que tienen más empleo en la rama principal del rubro.",
        rama: nombreRama(rama),
        departamentos: deptosEmpleo
          .map((d) => ({ d, puestos: ramasDe(puestos, d).get(rama)?.valor ?? 0, v: ramasDe(b, d).get(rama)?.valor }))
          .filter((x) => x.v)
          .sort((x, y) => y.puestos - x.puestos)
          .slice(0, 5)
          .map((x) => ({ departamento: nombreDepto(x.d), puestos: x.puestos, ...montos(x.v!) })),
      };
    }
    const [d] = deptosEmpleo;
    const actual = ramasDe(b, d);
    const previo = antes && ramasDe(antes, d);
    const totalLinea = totales && totales.periodo === b.periodo ? [...lineasDeDepto(totales, d)][0]?.split(",").at(-1) : undefined;
    const todas = totalLinea ? valorRama(totalLinea).valor : undefined;
    const puestos = conRubro ? await bloquePuestos.then((x) => sumaRamas(x, deptosEmpleo)).catch(() => new Map<string, { valor: number }>()) : undefined;
    return {
      ...base,
      ...(todas && { todas_las_actividades: montos(todas) }),
      ...(conRubro
        ? {
            ramas_del_rubro: ramasEnFoco(puestos!).map((c) => {
              const v = actual.get(c)?.valor;
              return { clae2: c, rama: nombreRama(c), ...(v ? montos(v, previo?.get(c)?.valor) : { mediana_bruta: null, nota: actual.has(c) ? "Dato reservado: hay tan pocas empresas que no se publica." : "Sin datos de esta rama en el lugar." }) };
            }),
          }
        : {}),
    };
  });

  // Lo local termina en 2023: qué pasó después en el país, para no leerlo como si fuera hoy.
  const idProv = idProvincia(lugar.deptos[0]);
  const tendenciaProvincia = bloque("Empleo reciente de la provincia", async () => {
    const datos = await serie([SERIES_PROVINCIA[idProv]]);
    const u = ultimoValor(datos, 1)!;
    const enAnio = valorEn(datos, 1, `${Number(u.mes.slice(0, 4)) - 1}${u.mes.slice(4)}`) ?? undefined;
    return {
      que_mide: `Empleo privado registrado de toda la ${provinciaTexto}, sin variaciones estacionales. No es del lugar ni del rubro, pero es más nuevo.`,
      periodo: u.mes,
      puestos: Math.round(u.valor * 1000),
      variacion_un_anio_pct: pct(u.valor, enAnio),
      variacion_desde_2023_11_pct: pct(u.valor, valorEn(datos, 1, "2023-11") ?? undefined),
    };
  });
  const tendencia = bloque("Tendencia nacional reciente", async () => {
    const cuenta = new Map<string, number>();
    for (const a of rubro?.actividades ?? []) cuenta.set(a.letra, (cuenta.get(a.letra) ?? 0) + 1);
    const pedidas = conRubro ? [...new Map([...cuenta.keys()].map((l) => SERIES_EMPLEO[l] ?? SERIE_SERVICIOS).map((s) => [s[0], s])).values()].slice(0, 3) : [];
    const todas = [...pedidas, SERIE_EMPLEO_TOTAL];
    const datos = await serie(todas.map((s) => s[0]));
    return {
      que_mide: "Empleo privado registrado de todo el país, por gran sector. No es del lugar ni del rubro exacto.",
      sectores: todas.map(([, nombre], i) => {
        const u = ultimoValor(datos, i + 1)!;
        const hace = (anios: number) => valorEn(datos, i + 1, `${Number(u.mes.slice(0, 4)) - anios}${u.mes.slice(4)}`) ?? undefined;
        return { sector: nombre, periodo: trimestre(u.mes), puestos: Math.round(u.valor), variacion_un_anio_pct: pct(u.valor, hace(1)), variacion_dos_anios_pct: pct(u.valor, hace(2)) };
      }),
    };
  });

  const [comp, emp, sal, ten, prov] = await Promise.all([competencia, empleo, salarios, tendencia, tendenciaProvincia]);
  if (!comp && !emp && !sal) throw new Error(`No se pudieron leer los datos de ${donde}: ${noDisponibles.map((x) => x.motivo).join("; ")}. Probá de nuevo en un momento.`);

  const anioHab = anioPoblacion(hoy.getUTCFullYear());
  const antiguedad = [comp && `los establecimientos son de ${comp.anio}`, (emp || sal) && `el empleo y los salarios del lugar son de ${(emp ?? sal)!.periodo}`].filter(Boolean).join(" y ");
  const masViejo = Math.max(...[comp && String(comp.anio), emp?.periodo, sal?.periodo].filter((x): x is string => !!x).map((x) => mesesDesde(x, hoy)));

  return {
    lugar: {
      nombre: lugar.nombre,
      nivel: lugar.nivel,
      ...(lugar.departamento && { departamento: lugar.departamento }),
      provincia: lugar.provincia,
      ...(lugar.nivel === "departamento" && { codigo_departamento_indec: lugar.deptos[0] }),
      habitantes: poblacion(lugar.deptos, anioHab),
      habitantes_anio: anioHab,
      ...(lugar.departamento &&
        fold(lugar.nombre) !== fold(lugar.departamento) && { alcance: `Los datos oficiales no se publican por localidad: son de todo el departamento ${lugar.departamento}, que puede incluir otras localidades además de ${lugar.nombre}. Decirlo al responder.` }),
      ...(soloCiudad && { alcance_empleo_y_salarios: "El empleo y los salarios son de toda la Ciudad de Buenos Aires: no se publican por comuna." }),
      ...(!esCaba && lugar.nivel === "departamento" && JUNTOS[lugar.deptos[0]] && { alcance_empleo_y_salarios: `El empleo y los salarios se publican sumados con ${JUNTOS[lugar.deptos[0]]}.` }),
      ...(lugar.nota && { nota: lugar.nota }),
      ...(lugar.otras.length && { otras_coincidencias: lugar.otras, aviso: "Hay otros lugares con ese nombre. Si quien pregunta hablaba de otro, repetir la consulta con 'provincia'." }),
    },
    ...(rubro && {
      rubro: conRubro
        ? {
            pedido: p.rubro ?? p.codigos_clae?.join(", "),
            criterio: rubro.criterio,
            ...(rubro.criterio === "búsqueda en el nomenclador" && { revisar: "Estas actividades salieron de buscar la palabra en el nomenclador: si alguna no corresponde, repetir con codigos_clae." }),
            actividades_incluidas: rubro.actividades.slice(0, 12).map((a) => ({ clae6: a.clae6, actividad: corta(a.clae6_desc) })),
            ...(rubro.actividades.length > 12 && { total_de_actividades: rubro.actividades.length }),
            nota: `Los establecimientos son del rubro exacto. El empleo y los salarios se publican solo por rama, que es más amplia: ${ramasPedidas.slice(0, 3).map((c) => `"${nombreRama(c)}"`).join(", ")}.`,
          }
        : {
            pedido: p.rubro ?? p.codigos_clae?.join(", "),
            aviso: rubro.opciones
              ? `'${p.rubro}' abarca ${rubro.opciones.length} actividades distintas: elegir las que correspondan y repetir con codigos_clae. Esta respuesta es del lugar en general.`
              : "No se encontró ese rubro en el nomenclador de actividades: buscarlo con buscar_codigos (tipo 'actividad') y repetir con codigos_clae. Esta respuesta es del lugar en general.",
            ...(rubro.opciones && { opciones: rubro.opciones.slice(0, 20).map((a) => ({ clae6: a.clae6, actividad: corta(a.clae6_desc) })) }),
          },
    }),
    ...(conRubro && {
      al_responder: "Si preguntan por abrir o evaluar un negocio, la respuesta lleva siempre las tres partes: competencia, empleo y cuánto se paga en el rubro (el monto estimado a hoy y de qué fecha es el original). No omitir los salarios: son el costo de contratar.",
    }),
    ...(comp && { [conRubro ? "competencia" : "establecimientos"]: comp }),
    ...(emp && { empleo: emp }),
    ...(sal && { salarios: sal }),
    ...(prov && { tendencia_de_la_provincia: prov }),
    ...(ten && { tendencia_nacional: ten }),
    ...(noDisponibles.length && { no_disponibles: noDisponibles }),
    ...(masViejo > 12 && { aviso_antiguedad: `Son los últimos datos publicados por localidad, pero no son actuales: ${antiguedad}. Decirlo al responder y no presentarlos como la situación de hoy.` }),
    que_no_dicen_estos_datos: [
      "Cuentan solo establecimientos con empleados registrados: quedan afuera monotributistas sin empleados y negocios informales. En muchos rubros la competencia real es mayor.",
      "Un establecimiento es una sede, no una empresa: una cadena con tres locales cuenta tres veces.",
      ...(conRubro ? ["No incluyen alquileres, ventas, ingresos de los vecinos ni la ubicación de cada local. Sirven para decidir qué averiguar, no para afirmar que conviene o no invertir."] : []),
    ],
    fuentes: [
      ...(comp ? [{ dato: "Establecimientos", organismo: "CEP XXI, Secretaría de Industria y Comercio", periodo: String(comp.anio), ficha_dataset: `${FICHA}/distribucion-geografica-de-los-establecimientos-productivos`, descarga: ARCHIVOS.establecimientos }] : []),
      ...(emp ? [{ dato: "Puestos de trabajo por departamento y rama", organismo: "CEP XXI, Secretaría de Industria y Comercio", periodo: emp.periodo, descarga: ARCHIVOS.puestos }] : []),
      ...(sal ? [{ dato: "Salario mediano por departamento y rama", organismo: "CEP XXI, Secretaría de Industria y Comercio", periodo: sal.periodo, ficha_dataset: `${FICHA}/salarios-por-departamento-partido-y-sector-de-actividad`, descarga: ARCHIVOS.salarios }] : []),
      { dato: "Habitantes", organismo: "INDEC, estimaciones de población por departamento", periodo: String(anioHab) },
      ...(prov ? [{ dato: "Asalariados privados registrados por provincia", organismo: "Secretaría de Trabajo, Empleo y Seguridad Social", periodo: prov.periodo, descarga: buildUrl(SERIES, { ids: SERIES_PROVINCIA[idProv], format: "csv" }) }] : []),
      ...(ten ? [{ dato: "Empleo privado registrado por sector", organismo: "Secretaría de Trabajo, Empleo y Seguridad Social", descarga: buildUrl(SERIES, { ids: [SERIE_EMPLEO_TOTAL[0], ...Object.values(SERIES_EMPLEO).map((s) => s[0]), SERIE_SERVICIOS[0]].filter((x, i, a) => a.indexOf(x) === i).join(","), format: "csv" }) }] : []),
      ...(sal ? [{ dato: "Inflación (IPC, INDEC) y salario registrado promedio (RIPTE)", organismo: "API de Series de Tiempo", descarga: buildUrl(SERIES, { ids: `${SERIE_IPC},${SERIE_RIPTE}`, format: "csv" }) }] : []),
    ],
  };
}
