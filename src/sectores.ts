// Industrias estratégicas: petróleo y gas, combustibles, minería, electricidad y telecomunicaciones.
// Para cada una, los datasets que más sirven para decidir (aparecen primero en buscar_datasets) y un panorama con las
// cifras más recientes, calculado en el servidor a partir de archivos chicos y verificados (verificados el 2026-12-19).
// Si un organismo cambia un archivo, la prueba diaria (test/smoke.mjs) lo detecta: cada panorama se prueba en producción.
import { fold } from "./csv.js";
import type { Lectura } from "./archivos.js";

export type SectorId = "petroleo_gas" | "combustibles" | "mineria" | "electricidad" | "telecomunicaciones";

const PORTAL = "https://datos.gob.ar/dataset";
const ENERGIA = "https://datos.energia.gob.ar/dataset";
const SESCO = `${ENERGIA}/95579192-0d22-4915-b37c-ffc0b75c45d9/resource`;
const ENACOM = "https://indicadores.enacom.gob.ar/Files/DatosAbiertos";
const MECON = "https://www.mecon.gob.ar/dataset";

interface Fuente {
  organismo: string;
  dataset: string;
  url: string;
}

const F = {
  petroleoTotal: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/1b8cf5cb-6981-457d-9893-137ca480b642/download/produccion_de_petroleo_promedio_diaria_total_pais_314.csv` },
  gasTotal: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/d99cd1c0-ce63-415b-b3c0-fee28059b4f7/download/produccion_de_gas_promedio_diaria_total_pais_318.csv` },
  petroleoTipo: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/3b1bad42-93e9-478f-a948-f891e30b19e2/download/produccion_petroleo_sesco_tight_y_shale_capitulo_iv_total_pais_231.csv` },
  gasTipo: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/1a71c0b6-f487-4ae3-a5ac-e414fda730f9/download/produccion_gas_sesco_tight_y_shale_capitulo_iv_total_pais_284.csv` },
  petroleoEmpresa: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/7d0daf82-a90c-49ec-beab-998d1c7fa6b2/download/produccion_de_petroleo_promedio_diaria_por_empresa_302.csv` },
  gasEmpresa: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/14aba9b5-72de-4d48-adce-4b0d76f4a152/download/produccion_de_gas_promedio_diaria_por_empresa_180.csv` },
  petroleoProvincia: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/536ac1ee-5487-4d46-a9fb-7cee01cd315f/download/produccion_de_petroleo_promedio_diaria_por_provincia_299.csv` },
  gasProvincia: { organismo: "Secretaría de Energía", dataset: "produccion-de-petroleo-y-gas-tablas-dinamicas", url: `${SESCO}/7e25f7c5-2db4-43b8-9f5f-893e2df3df1b/download/produccion_de_gas_promedio_diaria_por_provincia_287.csv` },
  surtidor: { organismo: "Secretaría de Energía", dataset: "precios-en-surtidor", url: `${ENERGIA}/ae44cdea-0226-4a9d-8821-b32e719de6af/resource/3805dd67-4b26-456f-8d9f-261ccd37bb4a/download/precios_en_surtidor_resolucion_3142016_237.csv` },
  expoMinerales: { organismo: "Secretaría de Minería", dataset: "comercio-de-minerales-de-argentina-siacam", url: `${MECON}/Comercio/expominerales-siacam.csv` },
  expoMineraProvincia: { organismo: "Secretaría de Minería", dataset: "comercio-de-minerales-de-argentina-siacam", url: `${MECON}/Comercio/expo-mineria-por-provincia.csv` },
  expoLitio: { organismo: "Secretaría de Minería", dataset: "exportaciones-argentinas-de-litio-siacam", url: `${MECON}/Tablero-Litio/Exportaciones-litio.csv` },
  produccionLitio: { organismo: "Secretaría de Minería", dataset: "indice-de-produccion-minero-ipim", url: `${MECON}/ipi-minero/ipi-minero-produccion-litio.csv` },
  proyectosMineros: { organismo: "Secretaría de Minería", dataset: "cartera-de-proyectos-mineros-en-argentina-del-siacam", url: `${MECON}/Cartera-de-Proyectos-Mineros-Metaliferos-y-Litio-del-SIACAM.xlsx` },
  centrales: { organismo: "Secretaría de Energía", dataset: "generacion-electrica-centrales-de-generacion", url: `${ENERGIA}/9e32300b-343f-41ac-adce-2566c62721ae/resource/f397bbf6-989e-4688-988f-f0d8ea6a9317/download/generacion_electrica_centrales_de_generacion.csv` },
  renovables: { organismo: "Secretaría de Energía", dataset: "centrales-energia-renovables", url: `${ENERGIA}/7a2390f9-1ec6-4481-83ab-cafa24ea0004/resource/2d26d1e8-c54b-4d42-9b31-f8be59f05e0a/download/centrales_y_proyectos_de_centrales_de_energia_renovable.csv` },
  internetPenetracion: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_accesos_penetracion.csv` },
  internetPenetracionProv: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_accesos_penetracion_provincias.csv` },
  internetVelocidad: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_velocidad_media_descarga.csv` },
  internetVelocidadProv: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_velocidad_media_descarga_provincias.csv` },
  internetTecnologia: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_accesos_tecnologias.csv` },
  internetTecnologiaProv: { organismo: "ENACOM", dataset: "internet-fija", url: `${ENACOM}/internet_accesos_tecnologias_provincias.csv` },
  movilAccesos: { organismo: "ENACOM", dataset: "comunicaciones-moviles", url: `${ENACOM}/comunicaciones_moviles_accesos.csv` },
  establecimientos: { organismo: "Secretaría de Industria y Comercio (CEP XXI)", dataset: "distribucion-geografica-de-los-establecimientos-productivos", url: "https://cdn.produccion.gob.ar/cdn-cep/establecimientos-productivos/Datos_por_departamento_y_actividad.csv" },
  carteraNoMetaliferos: { organismo: "Secretaría de Minería", dataset: "cartera-de-proyectos-mineros-en-argentina-del-siacam", url: `${MECON}/Cartera-de-Proyectos-Mineros-No-Metaliferos-y-Roca-de-Aplicacion-del-SIACAM.xlsx` },
  comprasMineras: { organismo: "Secretaría de Minería", dataset: "compras-realizadas-por-empresas-mineras-siacam", url: `${MECON}/Proveedores/Compras-por-rama-vendedora-agrupada.csv` },
  inversionesPrevistas: { organismo: "Secretaría de Energía", dataset: "inversiones-en-mercado-de-hidrocarburos-upstream", url: `${ENERGIA}/ac74f447-29d9-42a1-a763-f0f3b0912e9c/resource/0da4677a-07bd-4f6b-9118-639ae4925e7d/download/resolucion_2057_inversiones_previstas_ano_actual.csv` },
  fracturas: { organismo: "Secretaría de Energía", dataset: "datos-de-fractura-de-pozos-adjunto-iv", url: `${ENERGIA}/77b0fc80-5850-4b00-bf5b-2fc2bf32c950/resource/499aab37-216e-45b6-9a10-37f765f6bda1/download/datos_de_fractura_de_pozos_de_hidrocarburos_adjunto_iv_actualizacion_diaria_208.csv` },
  movilPenetracion: { organismo: "ENACOM", dataset: "comunicaciones-moviles", url: `${ENACOM}/comunicaciones_moviles_penetracion.csv` },
  proveedores: { organismo: "Secretaría de Industria y Comercio", dataset: "registro-nacional-de-desarrollo-de-proveedores-redepro", url: "https://datos.produccion.gob.ar/dataset/fbc475c7-d4ff-431a-8809-5ff5d6b62130/resource/d7ccc2ae-30da-44e4-9ef6-93a3cde45587/download/proveedores-nacionales-sectores-estrategicos.xlsx" },
} satisfies Record<string, Fuente>;

/** El registro de proveedores: scripts/panoramas.mjs guarda su última lectura, por si el portal no responde. */
export const URL_PROVEEDORES = F.proveedores.url;

/** Todas las fuentes de los panoramas: la prueba diaria verifica que cada una se pueda leer en producción. */
export const FUENTES_SECTORES: Fuente[] = Object.values(F);

/** Archivos que el tablero de industrias lee completos (/api/copia), por el nombre de su dataset. Lista cerrada a propósito. */
export const COPIAS_PUBLICAS: Record<string, string> = Object.fromEntries([F.surtidor, F.centrales, F.renovables].map((f) => [f.dataset, f.url]));

// ---------- Datasets clave por sector (para buscar_datasets) ----------

interface Sector {
  id: SectorId;
  nombre: string;
  /** Palabras que, en una búsqueda, indican esta industria (se comparan sin tildes ni mayúsculas). */
  palabras: RegExp;
  datasets: { id: string; para_que: string }[];
  /** Datos oficiales de portales provinciales (fuera de datos.gob.ar), con el archivo para leer_recurso. */
  provinciales?: { provincia: string; titulo: string; para_que: string; ficha: string; descarga: string; organismo: string }[];
}

export const SECTORES: Sector[] = [
  {
    id: "petroleo_gas",
    nombre: "Petróleo y gas",
    palabras: /petrol|crudo|\bgas\b|gas natural|hidrocarbur|vaca muerta|shale|no convencional|fracking|fractura|pozo|yacimiento|upstream|operadora/,
    datasets: [
      { id: "produccion-de-petroleo-y-gas-tablas-dinamicas", para_que: "Producción mensual total, por empresa, provincia y cuenca, y shale/tight (SESCO)" },
      { id: "produccion-de-petroleo-y-gas-por-pozo", para_que: "Producción pozo por pozo (Capítulo IV); los archivos completos son muy grandes" },
      { id: "datos-de-fractura-de-pozos-adjunto-iv", para_que: "Fracturas de pozos no convencionales" },
      { id: "inversiones-en-mercado-de-hidrocarburos-upstream", para_que: "Inversiones realizadas y previstas por empresa y área" },
      { id: "reservas-de-petroleo-y-gas", para_que: "Reservas comprobadas por cuenca, provincia y empresa" },
      { id: "regalias-de-petroleo-crudo-gas-natural-glp-gasolina-y-de-condensado", para_que: "Regalías pagadas por provincia y empresa" },
    ],
    provinciales: [
      {
        provincia: "Neuquén",
        titulo: "Áreas hidrocarburíferas",
        para_que: "Las áreas de Neuquén (incluida Vaca Muerta) con titular, operador, participación de cada socio, tipo de concesión y fechas del contrato",
        organismo: "Gobierno de la Provincia del Neuquén, portal de datos abiertos",
        ficha: "https://portaldatosabiertos.neuquen.gov.ar/dataset/hidrocarburos",
        descarga:
          "https://portaldatosabiertos.neuquen.gov.ar/dataset/d726d6de-bf79-4302-bc5e-1f2b975fc9a3/resource/82e85c53-dc9e-4f7f-a68b-0a36c115f341/download/areas.csv",
      },
    ],
  },
  {
    id: "combustibles",
    nombre: "Combustibles",
    palabras: /combustible|nafta|gasoil|gas oil|diesel|gnc|surtidor|estacion(es)? de servicio|precio(s)? de (la )?nafta/,
    datasets: [
      { id: "precios-en-surtidor", para_que: "Precio vigente en cada estación de servicio, por producto y provincia" },
      { id: "refinacion-y-comercializacion-de-petroleo-gas-y-derivados-tablas-dinamicas", para_que: "Ventas y refinación de combustibles por empresa y provincia" },
      { id: "precios-mayoristas-resolucion-1104-04", para_que: "Precios mayoristas de combustibles" },
    ],
  },
  {
    id: "mineria",
    nombre: "Minería",
    palabras: /miner|litio|\boro\b|\bplata\b|cobre|mineral|siacam|carbonato/,
    datasets: [
      { id: "comercio-de-minerales-de-argentina-siacam", para_que: "Exportaciones mensuales por mineral y por provincia" },
      { id: "cartera-de-proyectos-mineros-en-argentina-del-siacam", para_que: "Proyectos mineros: mineral, provincia, etapa y empresas controlantes" },
      { id: "exportaciones-argentinas-de-litio-siacam", para_que: "Exportaciones de litio por año y destino" },
      { id: "indice-de-produccion-minero-ipim", para_que: "Índice de producción minera y producción de carbonato de litio" },
      { id: "empleos-generados-en-proyectos-de-litio-siacam", para_que: "Empleo en proyectos de litio por provincia" },
      { id: "proyectos-mineros-ubicacion-aproximada", para_que: "Ubicación aproximada de proyectos mineros" },
    ],
    provinciales: [
      {
        provincia: "San Juan",
        titulo: "Padrón de minas (Catastro Minero Digital)",
        para_que:
          "Las minas registradas en San Juan con titular, minerales, departamento, tipo de yacimiento y superficie; fecha_baja vacía = vigente. Algunos titulares son personas: al responder, nombrar solo empresas",
        organismo: "Ministerio de Minería de la Provincia de San Juan, Catastro Minero Digital",
        ficha: "https://mineria.sanjuan.gob.ar/",
        descarga:
          "https://catastrominero.sanjuan.gob.ar/geoserver/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=mineria:vw_minas_padron&outputFormat=csv&propertyName=denominacion,titular,minerales,departamento,tipoYacimiento,sup_reg_ha,fecha_baja",
      },
    ],
  },
  {
    id: "electricidad",
    nombre: "Electricidad y renovables",
    palabras: /electric|energia renovable|renovable|solar|eolic|hidroelectric|central(es)? de generacion|potencia instalada|megavatio|\bmw\b|transmision/,
    datasets: [
      { id: "generacion-electrica-centrales-de-generacion", para_que: "Centrales de generación con tecnología, potencia y ubicación" },
      { id: "centrales-energia-renovables", para_que: "Centrales y proyectos renovables: tecnología, potencia y estado" },
      { id: "irradiancia-normal-directa", para_que: "Recurso solar por zona" },
      { id: "anuarios-de-energia-electrica", para_que: "Generación y demanda anual por región" },
    ],
  },
  {
    id: "telecomunicaciones",
    nombre: "Telecomunicaciones",
    palabras: /telecomunic|internet|conectividad|banda ancha|fibra|movil(es)?|celular|telefon|enacom|\btic\b/,
    datasets: [
      { id: "internet-fija", para_que: "Accesos, penetración, velocidad y tecnología por provincia y localidad (trimestral)" },
      { id: "comunicaciones-moviles", para_que: "Líneas móviles, penetración, ingresos y tráfico (trimestral)" },
      { id: "telefonia-fija", para_que: "Accesos y penetración de telefonía fija por provincia" },
      { id: "tv-por-suscripcion", para_que: "Accesos y penetración de TV paga por provincia" },
    ],
  },
];

/** Sectores a los que apunta una búsqueda, en orden de aparición en SECTORES. */
export function sectoresDeConsulta(consulta: string): Sector[] {
  const t = fold(consulta);
  return t ? SECTORES.filter((s) => s.palabras.test(t)) : [];
}

// ---------- Panoramas ----------

/** Lee un archivo completo (son chicos) y devuelve sus filas y los datos para citar la fuente. */
export type Leer = (url: string) => Promise<Pick<Lectura, "filas" | "copia"> & { archivo_completo?: boolean }>;

export interface Indicador {
  indicador: string;
  valor?: number;
  unidad?: string;
  periodo?: string;
  comparacion?: { periodo: string; valor: number; variacion_pct: number | null };
  /** Evolución reciente, del período más viejo al más nuevo (24 meses, 8 trimestres o 10 años), en la misma unidad que valor.
   *  Si el valor suma 12 meses, la serie es mes a mes. La usa el tablero de industrias; panorama_sector no la entrega al
   *  asistente para no alargar la respuesta. */
  serie?: { periodo: string; valor: number }[];
  detalle?: Record<string, unknown>[];
  nota?: string;
  fuente: { organismo: string; ficha_dataset: string; descarga: string; copia_descargada?: string };
}

/** Última lectura buena del indicador de proveedores del país, para cuando su portal no responde (scripts/panoramas.mjs la guarda). */
export interface UltimaLectura {
  /** Cuándo se leyó el archivo original (ISO). */
  leido: string;
  indicador: Indicador;
}

export interface Panorama {
  sector: string;
  provincia?: string;
  indicadores: Indicador[];
  /** Indicadores que no se pudieron calcular, con el motivo: el resto del panorama sigue siendo válido. */
  no_disponibles: { indicador: string; motivo: string }[];
  /** Cuándo se calculó, si se entrega uno ya calculado (scripts/panoramas.mjs). Sin este campo, se calculó en el momento. */
  calculado?: string;
}

const num = (v: unknown): number => {
  const s = String(v ?? "").trim();
  if (!s) return NaN;
  // Los archivos de este módulo usan punto decimal; algunos XLSX traen "1.0".
  return Number(s.replace(/,/g, ""));
};
const r = (n: number, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : n);
const pct = (a: number, b: number): number | null => (b ? r(((a - b) / b) * 100, 1) : null);
const mediana = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length ? (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) : NaN;
};

/** Nombre de provincia comparable entre organismos: "Neuquén", "NEUQUEN" y "Provincia del Neuquén" coinciden; CABA tiene varios nombres. */
export function claveProvincia(nombre: string): string {
  let t = fold(nombre).replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^provincia (de |del )?/, "");
  if (/^(caba|capital federal|ciudad (autonoma )?de buenos aires|ciudad autonoma|c a b a)$/.test(t)) return "caba";
  if (t.startsWith("tierra del fuego")) return "tierra del fuego";
  return t;
}

/** Las 24 jurisdicciones, con el nombre que se muestra. */
export const PROVINCIAS = [
  "Buenos Aires", "Catamarca", "Chaco", "Chubut", "CABA", "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy", "La Pampa", "La Rioja",
  "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan", "San Luis", "Santa Cruz", "Santa Fe", "Santiago del Estero",
  "Tierra del Fuego", "Tucumán",
];
export const esProvincia = (nombre: string) => PROVINCIAS.some((p) => claveProvincia(p) === claveProvincia(nombre));

const mismaProvincia = (a: string, b: string) => claveProvincia(a) === claveProvincia(b);

/** Período "AAAA-MM" de una fila con anio y mes. */
const mesDe = (f: Record<string, string>) => `${f.anio}-${String(f.mes).padStart(2, "0")}`;
const mesAnterior = (p: string, meses: number) => {
  const [a, m] = p.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 - meses, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const trimestreDe = (f: Record<string, string>) => `${f.anio}-T${f.trimestre}`;

function fuente(f: Fuente, l?: Pick<Lectura, "copia">): Indicador["fuente"] {
  return { organismo: f.organismo, ficha_dataset: `${PORTAL}/${f.dataset}`, descarga: f.url, ...(l?.copia && { copia_descargada: l.copia.descargada }) };
}

/** Último período y el mismo período un año antes, de una tabla con una fila por período (o filtrada a una). */
function ultimoYAnio(filas: Record<string, string>[], periodo: (f: Record<string, string>) => string, valor: (f: Record<string, string>) => number, anterior: (p: string) => string) {
  const porPeriodo = new Map<string, number>();
  for (const f of filas) {
    const v = valor(f);
    if (Number.isFinite(v)) porPeriodo.set(periodo(f), (porPeriodo.get(periodo(f)) ?? 0) + v);
  }
  const periodos = [...porPeriodo.keys()].sort();
  const ultimo = periodos.at(-1);
  if (!ultimo) throw new Error("el archivo no trae datos");
  const previo = anterior(ultimo);
  const vu = porPeriodo.get(ultimo)!;
  const vp = porPeriodo.get(previo);
  const largo = ultimo.includes("-T") ? 8 : ultimo.includes("-") ? 24 : 10;
  const serie = periodos.slice(-largo).map((p) => ({ periodo: p, valor: porPeriodo.get(p)! }));
  return { periodo: ultimo, valor: vu, serie, comparacion: vp === undefined ? undefined : { periodo: previo, valor: vp, variacion_pct: pct(vu, vp) } };
}

/** La serie de ultimoYAnio en la unidad y el redondeo del indicador. */
const enUnidad = (u: { serie: { periodo: string; valor: number }[] }, f: (v: number) => number) => u.serie.map((x) => ({ periodo: x.periodo, valor: f(x.valor) }));

const anioAntes = (p: string) => (p.includes("-T") ? `${Number(p.slice(0, 4)) - 1}${p.slice(4)}` : mesAnterior(p, 12));

/** Ranking del último mes por una columna (empresa, provincia), con participación sobre el total y el mismo mes un año antes.
 *  Las variaciones se calculan acá y no en el modelo: cruzar dos meses a mano es donde aparecen errores de transcripción. */
function ranking(filas: Record<string, string>[], col: string, valorCol: string, top: number, d = 0) {
  const ultimo = filas.map(mesDe).sort().at(-1)!;
  const previo = mesAnterior(ultimo, 12);
  const sumar = (mes: string) => {
    const m = new Map<string, number>();
    for (const f of filas) if (mesDe(f) === mes) m.set(f[col], (m.get(f[col]) ?? 0) + (num(f[valorCol]) || 0));
    return m;
  };
  const actual = sumar(ultimo);
  const antes = sumar(previo);
  const hayPrevio = antes.size > 0;
  const total = [...actual.values()].reduce((s, v) => s + v, 0);
  const totalPrevio = [...antes.values()].reduce((s, v) => s + v, 0);
  const fila = (nombre: string) => {
    const v = actual.get(nombre) ?? 0;
    const p = antes.get(nombre) ?? 0;
    return {
      [col]: nombre,
      valor: r(v, d),
      participacion_pct: r((v / total) * 100, 1),
      ...(hayPrevio && { valor_un_anio_antes: r(p, d), cambio: r(v - p, d), variacion_pct: p > 0 ? pct(v, p) : null }),
    };
  };
  const filasTop = [...actual].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, top).map(([n]) => fila(n));
  // Quién explica el cambio total: las mayores subas y bajas, entre todos (no solo los primeros del ranking).
  const nombres = [...new Set([...actual.keys(), ...antes.keys()])];
  const cambios = nombres.map((n) => ({ n, c: (actual.get(n) ?? 0) - (antes.get(n) ?? 0) })).filter((x) => x.c !== 0);
  return {
    periodo: ultimo,
    previo: hayPrevio ? previo : undefined,
    total,
    cambioTotal: hayPrevio ? total - totalPrevio : undefined,
    filas: filasTop,
    subas: hayPrevio ? [...cambios].sort((a, b) => b.c - a.c).slice(0, 5).filter((x) => x.c > 0).map((x) => fila(x.n)) : [],
    bajas: hayPrevio ? [...cambios].sort((a, b) => a.c - b.c).slice(0, 5).filter((x) => x.c < 0).map((x) => fila(x.n)) : [],
  };
}

/** Indicador con las mayores subas y bajas de un ranking, frente al mismo mes un año antes. */
function indicadorCambios(k: ReturnType<typeof ranking>, que: string, unidad: string, f: Fuente, l: Pick<Lectura, "copia">, nota: string): Indicador | undefined {
  if (!k.previo || k.cambioTotal === undefined) return undefined;
  return {
    indicador: `Quién explica el cambio de ${que} en un año`,
    valor: r(k.cambioTotal, 0),
    unidad: `${unidad} de diferencia entre ${k.previo} y ${k.periodo}`,
    periodo: k.periodo,
    detalle: [{ mayores_subas: k.subas }, { mayores_bajas: k.bajas }],
    nota,
    fuente: fuente(f, l),
  };
}

type Calculo = (leer: Leer, provincia?: string, ultimaLectura?: UltimaLectura) => Promise<Indicador | Indicador[]>;

/** Rubros de servicios que se cuentan en cada zona, por código de actividad a dos dígitos (CLAE de AFIP). */
const RUBROS: { rubro: string; clae2: number[] }[] = [
  { rubro: "Informática y servicios de información", clae2: [62, 63] },
  { rubro: "Servicios contables, jurídicos y de consultoría de gestión", clae2: [69, 70] },
  { rubro: "Ingeniería, arquitectura y ensayos técnicos", clae2: [71] },
  { rubro: "Reparación e instalación de maquinaria y equipos", clae2: [33] },
  { rubro: "Transporte terrestre de cargas y pasajeros", clae2: [49] },
  { rubro: "Alquiler de vehículos, maquinaria y equipos", clae2: [77] },
  { rubro: "Seguridad e investigación", clae2: [80] },
  { rubro: "Limpieza y mantenimiento de edificios", clae2: [81] },
  { rubro: "Comidas y bebidas (restaurantes y catering)", clae2: [56] },
];

/** Quién le da servicios a la industria en cada zona y cuántas empresas de otros rubros hay: lo que necesita saber quien
 *  quiere ofrecerle un servicio. Sale de los establecimientos con empleo registrado (CEP XXI, datos de AFIP). */
/** Código de provincia del INDEC: el registro de proveedores trae los nombres con acentos rotos, el código no. */
const PROVINCIA_INDEC: Record<number, string> = {
  2: "CABA", 6: "Buenos Aires", 10: "Catamarca", 14: "Córdoba", 18: "Corrientes", 22: "Chaco", 26: "Chubut", 30: "Entre Ríos", 34: "Formosa",
  38: "Jujuy", 42: "La Pampa", 46: "La Rioja", 50: "Mendoza", 54: "Misiones", 58: "Neuquén", 62: "Río Negro", 66: "Salta", 70: "San Juan",
  74: "San Luis", 78: "Santa Cruz", 82: "Santa Fe", 86: "Santiago del Estero", 90: "Tucumán", 94: "Tierra del Fuego",
};
/** Palabras con acento que el archivo del REDEPRO trae rotas (un carácter de reemplazo en lugar de la vocal). */
const ACENTOS: Record<string, string> = {
  "petr?leo": "petróleo", "miner?a": "minería", "construcci?n": "construcción", "tecnolog?as": "tecnologías", "informaci?n": "información",
  "aeron?utica": "aeronáutica", "alimentaci?n": "alimentación", "electr?nica": "electrónica", "farmac?utica": "farmacéutica", "gr?fica": "gráfica",
  "metal?rgica": "metalúrgica", "petroqu?mica": "petroquímica", "pl?stica": "plástica", "qu?mica": "química", "rob?tica": "robótica",
  "sider?rgica": "siderúrgica", "energias": "energías",
};
const conAcentos = (t: string) =>
  t.replace(/\s+/g, " ").trim().replace(/[\p{L}\uFFFD]+/gu, (w) => {
    const bien = ACENTOS[w.toLowerCase().replace(/\uFFFD/g, "?")];
    return bien ? (w[0] === w[0].toUpperCase() ? bien[0].toUpperCase() + bien.slice(1) : bien) : w;
  });

/** Proveedores con nombre del REDEPRO que abastecen al sector. Es el único listado abierto de pymes proveedoras con razón social,
 *  pero el archivo no se actualiza desde 2021. El CUIT se da solo de empresas (30-, 33-, 34-): el de una persona es un dato personal. */
function proveedoresRegistrados(sector: string): Calculo {
  return async (leer, provincia, ultimaLectura) => {
    let l: Awaited<ReturnType<Leer>>;
    try {
      l = await leer(F.proveedores.url);
    } catch (err) {
      // El archivo no cambia desde 2021: si el portal está caído, vale la última lectura, con su fecha a la vista.
      const empresas = ultimaLectura?.indicador.detalle?.find((d) => Array.isArray(d.empresas))?.empresas as Proveedor[] | undefined;
      if (!empresas?.length) throw err;
      return armarProveedores(sector, empresas, { ...fuente(F.proveedores), copia_descargada: ultimaLectura!.leido }, provincia);
    }
    const empresas: Proveedor[] = l.filas
      .map((x) => ({
        empresa: String(x.razon_social ?? "").replace(/\s+/g, " ").trim(),
        cuit: String(x.cuit ?? "").replace(/\D/g, ""),
        provincia: PROVINCIA_INDEC[num(x.provincia_id)] ?? "",
        localidad: String(x.localidad_nombre ?? "").replace(/\s+/g, " ").trim(),
        sectores: [x.sector_abastecido_1, x.sector_abastecido_2, x.sector_abastecido_3].map((t) => conAcentos(String(t ?? ""))).filter(Boolean),
      }))
      .filter((e) => e.empresa && e.sectores.some((t) => fold(t) === fold(sector)))
      .map(({ cuit, ...e }) => ({ ...e, ...(/^3[034]\d{9}$/.test(cuit) && { cuit }), otros_sectores: e.sectores.filter((t) => fold(t) !== fold(sector)) }))
      .map(({ sectores: _s, ...e }) => e)
      .sort((a, b) => a.empresa.localeCompare(b.empresa, "es"));
    if (!empresas.length) throw new Error(`el registro no trae proveedores de ${sector}`);
    return armarProveedores(sector, empresas, fuente(F.proveedores, l), provincia);
  };
}

interface Proveedor {
  empresa: string;
  cuit?: string;
  provincia: string;
  localidad: string;
  otros_sectores: string[];
}

/** El indicador de proveedores, del país o de una provincia, a partir de la lista completa del sector. */
function armarProveedores(sector: string, empresas: Proveedor[], origen: Indicador["fuente"], provincia?: string): Indicador {
  const nota =
    "Registro Nacional de Desarrollo de Proveedores (REDEPRO): empresas anotadas en el programa de desarrollo de proveedores que declararon abastecer al sector. No es el total de proveedores. Es el último año publicado: el archivo se modificó por última vez en abril de 2021. Sin CUIT de personas humanas.";
  if (provincia) {
    const suyas = empresas.filter((e) => mismaProvincia(e.provincia, provincia)).map(({ provincia: _p, ...e }) => e);
    // Cero es un dato: en esa provincia no se anotó ningún proveedor del sector.
    return { indicador: `Proveedores registrados de ${sector.toLowerCase()}`, valor: suyas.length, unidad: "empresas", periodo: "2021", detalle: [{ empresas: suyas }], nota, fuente: origen };
  }
  const porProvincia = Object.entries(empresas.reduce<Record<string, number>>((acc, e) => ((acc[e.provincia || "Sin dato"] = (acc[e.provincia || "Sin dato"] ?? 0) + 1), acc), {}))
    .sort((a, b) => b[1] - a[1])
    .map(([provincia, n]) => ({ provincia, empresas: n }));
  return {
    indicador: `Proveedores registrados de ${sector.toLowerCase()} (todo el país)`,
    valor: empresas.length,
    unidad: "empresas",
    periodo: "2021",
    detalle: [{ por_provincia: porProvincia }, { empresas }],
    nota,
    fuente: origen,
  };
}

/** `apoyo`: los códigos de actividad (CLAE de seis dígitos) de los clientes posibles; `extraccion`: los de dos dígitos de la industria misma. */
function serviciosEnLaZona(clientes: { apoyo: number[]; extraccion: number[]; nombreApoyo: string; nombreExtraccion: string }): Calculo {
  return async (leer, provincia) => {
    const f = F.establecimientos;
    const l = await leer(f.url);
    if (l.archivo_completo === false) throw new Error("el archivo de establecimientos no se leyó completo");
    const anio = l.filas.map((x) => x.anio).filter((a) => /^\d{4}$/.test(a)).sort().at(-1);
    if (!anio) throw new Error("el archivo no trae años legibles");
    const filas = l.filas.filter((x) => x.anio === anio && (!provincia || mismaProvincia(x.provincia, provincia)));
    if (!filas.length) throw new Error(`no hay establecimientos informados en ${provincia}`);
    type Cuenta = { establecimientos: number; empleo: number };
    const vacia = (): Cuenta => ({ establecimientos: 0, empleo: 0 });
    const zonas = new Map<string, { servicios: Cuenta; extraccion: Cuenta; rubros: Cuenta[] }>();
    const total = { servicios: vacia(), extraccion: vacia(), rubros: RUBROS.map(vacia) };
    for (const x of filas) {
      const clae6 = Number(x.clae6);
      const clae2 = Number(x.clae2);
      const est = num(x.Establecimientos) || 0;
      const emp = num(x.Empleo) || 0;
      const nombre = provincia ? x.departamento : x.provincia;
      if (!zonas.has(nombre)) zonas.set(nombre, { servicios: vacia(), extraccion: vacia(), rubros: RUBROS.map(vacia) });
      const z = zonas.get(nombre)!;
      const sumar = (c: Cuenta[]) => c.forEach((k) => ((k.establecimientos += est), (k.empleo += emp)));
      if (clientes.apoyo.includes(clae6)) sumar([z.servicios, total.servicios]);
      if (clientes.extraccion.includes(clae2)) sumar([z.extraccion, total.extraccion]);
      RUBROS.forEach((r, i) => r.clae2.includes(clae2) && sumar([z.rubros[i], total.rubros[i]]));
    }
    const rubros = (c: Cuenta[]) => RUBROS.map((r, i) => ({ rubro: r.rubro, ...c[i] }));
    const porZona = [...zonas]
      .filter(([, z]) => z.servicios.establecimientos + z.extraccion.establecimientos > 0)
      .sort((a, b) => b[1].servicios.establecimientos - a[1].servicios.establecimientos || b[1].extraccion.establecimientos - a[1].extraccion.establecimientos)
      .slice(0, 24)
      .map(([nombre, z]) => ({ [provincia ? "departamento" : "provincia"]: nombre, servicios: z.servicios, extraccion: z.extraccion, rubros: rubros(z.rubros) }));
    return {
      indicador: `${clientes.nombreApoyo}, empresas que extraen y otros servicios en la zona (${anio})`,
      valor: total.servicios.establecimientos,
      unidad: `establecimientos de ${clientes.nombreApoyo.toLowerCase()}`,
      periodo: anio,
      detalle: [
        { zona: { servicios: total.servicios, extraccion: total.extraccion, rubros: rubros(total.rubros) } },
        { [provincia ? "por_departamento" : "por_provincia"]: porZona },
        { nombres: { servicios: clientes.nombreApoyo, extraccion: clientes.nombreExtraccion } },
      ],
      nota: `Establecimientos con empleo registrado en ${anio}, según AFIP: cuenta sedes, no empresas (una empresa puede tener varias), y no incluye monotributistas ni trabajo informal. Es el último año publicado.`,
      fuente: fuente(f, l),
    };
  };
}

const M3_A_BARRILES = 6.2898;

const PANORAMAS: Record<SectorId, { nombre: string; calculos: { indicador: string; calcular: Calculo }[] }> = {
  petroleo_gas: {
    nombre: "Petróleo y gas",
    calculos: [
      {
        indicador: "Producción de petróleo",
        async calcular(leer, provincia) {
          const f = provincia ? F.petroleoProvincia : F.petroleoTotal;
          const l = await leer(f.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`no hay producción de petróleo informada para ${provincia}`);
          const u = ultimoYAnio(filas, mesDe, (x) => num(x.produccion_petroleo_promedio_dia_m3), anioAntes);
          return {
            indicador: "Producción de petróleo (promedio diario del mes)",
            valor: r(u.valor, 0),
            unidad: "m³ por día",
            periodo: u.periodo,
            comparacion: u.comparacion && { ...u.comparacion, valor: r(u.comparacion.valor, 0) },
            serie: enUnidad(u, (v) => r(v, 0)),
            nota: `Equivale a unos ${Math.round((u.valor * M3_A_BARRILES) / 1000)} mil barriles por día (1 m³ = 6,29 barriles).`,
            fuente: fuente(f, l),
          };
        },
      },
      {
        indicador: "Producción de gas",
        async calcular(leer, provincia) {
          const f = provincia ? F.gasProvincia : F.gasTotal;
          const l = await leer(f.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`no hay producción de gas informada para ${provincia}`);
          const u = ultimoYAnio(filas, mesDe, (x) => num(x.produccion_gas_promedio_dia_mm3), anioAntes);
          return {
            indicador: "Producción de gas natural (promedio diario del mes)",
            valor: r(u.valor / 1000, 1),
            unidad: "millones de m³ por día",
            periodo: u.periodo,
            comparacion: u.comparacion && { ...u.comparacion, valor: r(u.comparacion.valor / 1000, 1) },
            serie: enUnidad(u, (v) => r(v / 1000, 1)),
            fuente: fuente(f, l),
          };
        },
      },
      {
        indicador: "Peso del no convencional",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("este archivo es solo del total del país");
          const res: Indicador[] = [];
          for (const [f, nombre] of [
            [F.petroleoTipo, "petróleo"],
            [F.gasTipo, "gas"],
          ] as const) {
            const l = await leer(f.url);
            const ultimo = l.filas.map(mesDe).sort().at(-1)!;
            const del = l.filas.filter((x) => mesDe(x) === ultimo);
            const total = del.reduce((s, x) => s + (num(x.cantidad_m3) || 0), 0);
            const noConv = del.filter((x) => !/convencional/i.test(x.concepto) || /no convencional/i.test(x.concepto)).reduce((s, x) => s + (num(x.cantidad_m3) || 0), 0);
            res.push({
              indicador: `Participación del no convencional (shale y tight) en la producción de ${nombre}`,
              valor: r((noConv / total) * 100, 1),
              unidad: "% de la producción del mes",
              periodo: ultimo,
              detalle: del.map((x) => ({ concepto: x.concepto, m3: r(num(x.cantidad_m3), 0) })),
              fuente: fuente(f, l),
            });
          }
          return res;
        },
      },
      {
        indicador: "Principales operadoras",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("el archivo por empresa no se abre por provincia");
          const res: Indicador[] = [];
          for (const [f, col, nombre, unidad] of [
            [F.petroleoEmpresa, "produccion_petroleo_promedio_dia_m3", "petróleo", "m³ por día"],
            [F.gasEmpresa, "produccion_gas_promedio_dia_mm3", "gas", "miles de m³ por día"],
          ] as const) {
            const l = await leer(f.url);
            const k = ranking(l.filas, "empresa", col, 10);
            const notaEmpresas =
              "Una misma compañía puede figurar con más de una razón social, y la compra o venta de áreas pasa producción de una empresa a otra: un cambio por empresa no siempre es producción nueva.";
            res.push({
              indicador: `Principales operadoras de ${nombre} (último mes, con el mismo mes un año antes)`,
              periodo: k.periodo,
              unidad,
              detalle: k.filas,
              nota: `Participación sobre el total producido por todas las empresas ese mes. ${notaEmpresas}`,
              fuente: fuente(f, l),
            });
            const cambios = indicadorCambios(k, `la producción de ${nombre} por empresa`, unidad, f, l, notaEmpresas);
            if (cambios) res.push(cambios);
          }
          return res;
        },
      },
      {
        indicador: "Provincias productoras",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("ya se filtró por provincia");
          const l = await leer(F.petroleoProvincia.url);
          const k = ranking(l.filas, "provincia", "produccion_petroleo_promedio_dia_m3", 10);
          const res: Indicador[] = [
            { indicador: "Producción de petróleo por provincia (último mes, con el mismo mes un año antes)", periodo: k.periodo, unidad: "m³ por día", detalle: k.filas, fuente: fuente(F.petroleoProvincia, l) },
          ];
          const cambios = indicadorCambios(k, "la producción de petróleo por provincia", "m³ por día", F.petroleoProvincia, l, "Diferencia de producción diaria promedio entre los dos meses.");
          if (cambios) res.push(cambios);
          return res;
        },
      },
      {
        indicador: "Servicios a la industria en la zona",
        calcular: serviciosEnLaZona({ apoyo: [91000], extraccion: [6], nombreApoyo: "Servicios de apoyo al petróleo y el gas", nombreExtraccion: "Operadoras petroleras" }),
      },
      { indicador: "Proveedores registrados", calcular: proveedoresRegistrados("Petróleo y Gas") },
      {
        indicador: "Inversión prevista",
        async calcular(leer, provincia) {
          const f = F.inversionesPrevistas;
          const l = await leer(f.url);
          const col = (x: Record<string, string>, nombre: string) => x[Object.keys(x).find((k) => fold(k) === fold(nombre)) ?? nombre];
          const anio = (x: Record<string, string>) => String(col(x, "Año de presentación de la DDJJ") ?? "").trim();
          const ultimo = l.filas.map(anio).filter((a) => /^\d{4}$/.test(a)).sort().at(-1);
          if (!ultimo) throw new Error("el archivo no trae años legibles");
          let filas = l.filas.filter((x) => anio(x) === ultimo);
          // "Estado Nacional" es el mar argentino (costa afuera), que no pertenece a ninguna provincia.
          if (provincia) filas = filas.filter((x) => mismaProvincia(col(x, "Provincia"), provincia));
          if (!filas.length) throw new Error(`no hay inversiones previstas en ${provincia} para ${ultimo}`);
          const monto = (x: Record<string, string>) =>
            ["Millones u$s Exploracion", "Millones u$s Explotacion", "Millones u$s Exp. Complementaria"].reduce((s, k) => s + (num(col(x, k)) || 0), 0);
          const cant = (x: Record<string, string>) => ["Cant. Exploracion", "Cant. Explotacion", "Cant. Exploracion Complementaria"].reduce((s, k) => s + (num(col(x, k)) || 0), 0);
          const concepto = (x: Record<string, string>) => fold(col(x, "Descripción del plan de acción (Conceptos)") ?? "");
          const total = filas.reduce((s, x) => s + monto(x), 0);
          const sumar = (clave: (x: Record<string, string>) => string) => {
            const m = new Map<string, number>();
            for (const x of filas) m.set(clave(x), (m.get(clave(x)) ?? 0) + monto(x));
            return [...m].filter(([k, v]) => v > 0 && !/^no aplica$/i.test(k ?? "")).sort((a, b) => b[1] - a[1]);
          };
          const fila = (campo: string) => ([nombre, v]: [string, number]) => ({ [campo]: nombre, valor: r(v, 1), participacion_pct: r((v / total) * 100, 1) });
          // Rubros para quien provee bienes y servicios: agrupan los conceptos de la declaración jurada.
          const rubro = (x: Record<string, string>) => {
            const c = concepto(x);
            if (/^perforacion/.test(c)) return "Perforación de pozos";
            if (/^(reparacion de pozos|conversion de pozos|abandono de pozos)/.test(c)) return "Reparación, conversión y abandono de pozos";
            if (/telecomunic|informatic|sistemas|software|automatizacion/.test(c)) return "Telecomunicaciones, sistemas y automatización";
            if (/ducto|redes de captacion/.test(c)) return "Ductos y redes de captación";
            if (/planta|bateria|instalacion|equipo|motor|compresor/.test(c)) return "Plantas, instalaciones y equipos";
            if (/sismic|geolog|geofis/.test(c)) return "Estudios sísmicos y geológicos";
            if (/medio ambiente/.test(c)) return "Medio ambiente";
            if (/edificio|obras civiles|camino/.test(c)) return "Obras civiles y caminos";
            return "Otras inversiones";
          };
          const tipo = sumar((x) => (/no convencional/i.test(col(x, "Tipo de explotación") ?? "") ? "No convencional" : "Convencional"));
          const noConv = tipo.find(([t]) => t === "No convencional")?.[1] ?? 0;
          const pozos = filas.filter((x) => /^perforacion pozos/.test(concepto(x))).reduce((s, x) => s + cant(x), 0);
          const provinciaDe = (x: Record<string, string>) => (/estado nacional/i.test(col(x, "Provincia") ?? "") ? "Costa afuera (jurisdicción nacional)" : col(x, "Provincia"));
          return {
            indicador: `Inversión prevista para ${ultimo}${provincia ? "" : " (todo el país)"}`,
            valor: r(total, 0),
            unidad: "millones de dólares",
            periodo: ultimo,
            detalle: [
              // Todas las empresas, no solo las primeras: es la lista de a quién venderle en la zona.
              {
                por_empresa: sumar((x) => col(x, "Empresa informante")).map(([empresa, v]) => {
                  const suyas = filas.filter((x) => col(x, "Empresa informante") === empresa);
                  const sistemas = suyas.filter((x) => rubro(x) === "Telecomunicaciones, sistemas y automatización").reduce((s, x) => s + monto(x), 0);
                  return {
                    ...fila("empresa")([empresa, v]),
                    pozos: r(suyas.filter((x) => /^perforacion pozos/.test(concepto(x))).reduce((s, x) => s + cant(x), 0), 0),
                    areas: [...new Set(suyas.map((x) => String(col(x, "Área/Permiso/Concesión") ?? "").trim()).filter(Boolean))].sort(),
                    sistemas: r(sistemas, 1),
                  };
                }),
              },
              ...(provincia ? [] : [{ por_provincia: sumar(provinciaDe).slice(0, 10).map(fila("provincia")) }]),
              { por_rubro: sumar(rubro).map(fila("rubro")) },
              { no_convencional_pct: r((noConv / total) * 100, 1), pozos_a_perforar: r(pozos, 0), empresas: new Set(filas.map((x) => col(x, "Empresa informante"))).size },
            ],
            nota: "Lo que cada empresa declaró que va a invertir en el año (Resolución 2057): es un plan, no una inversión realizada. Una misma compañía puede declarar con más de una razón social.",
            fuente: fuente(f, l),
          };
        },
      },
      {
        indicador: "Fracturas de pozos",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("el archivo informa por cuenca y yacimiento, no por provincia");
          const f = F.fracturas;
          const l = await leer(f.url);
          // El año es el de fin de la fractura: la fecha de inicio a veces viene con día y mes invertidos.
          const anio = (x: Record<string, string>) => String(x.fecha_fin_fractura ?? "").slice(0, 4);
          // Se descartan las fechas de fin futuras, que son errores de carga: con una sola (un pozo con fin en octubre de 2027,
          // visto el 30/12/2026) el año en curso pasaba por cerrado y se informaba una caída que no existía.
          const hoy = new Date().toISOString().slice(0, 10);
          const filas = l.filas.filter((x) => /^\d{4}$/.test(anio(x)) && String(x.fecha_fin_fractura).slice(0, 10) <= hoy);
          const anios = [...new Set(filas.map(anio))].sort();
          // El año en curso llega incompleto y con atraso: la comparación es entre los dos últimos años cerrados.
          const enCurso = anios.at(-1)!;
          const cerrado = anios.at(-2);
          if (!cerrado) throw new Error("el archivo no trae dos años de datos");
          const etapas = (x: Record<string, string>) => num(x.cantidad_fracturas) || 0;
          const porAnio = new Map<string, { pozos: number; etapas: number }>();
          for (const x of filas) {
            const a = porAnio.get(anio(x)) ?? { pozos: 0, etapas: 0 };
            a.pozos++;
            a.etapas += etapas(x);
            porAnio.set(anio(x), a);
          }
          const del = filas.filter((x) => anio(x) === cerrado);
          const vu = porAnio.get(cerrado)!.etapas;
          const previo = String(Number(cerrado) - 1);
          const vp = porAnio.get(previo)?.etapas;
          const sumar = (clave: (x: Record<string, string>) => string, valor: (x: Record<string, string>) => number) => {
            const m = new Map<string, number>();
            for (const x of del) m.set(clave(x), (m.get(clave(x)) ?? 0) + valor(x));
            return [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
          };
          const pozosDe = (campo: string, nombre: string) => del.filter((x) => x[campo] === nombre).length;
          const arenaNac = del.reduce((s, x) => s + (num(x.arena_bombeada_nacional_tn) || 0), 0);
          const arenaImp = del.reduce((s, x) => s + (num(x.arena_bombeada_importada_tn) || 0), 0);
          const agua = del.reduce((s, x) => s + (num(x.agua_inyectada_m3) || 0), 0);
          const largo = filas.reduce((m, x) => ((num(x.longitud_rama_horizontal_m) || 0) > (num(m?.longitud_rama_horizontal_m) || 0) ? x : m), filas[0]);
          const hace10 = porAnio.get(String(Number(cerrado) - 10));
          return {
            indicador: `Etapas de fractura en ${cerrado} (todo el país)`,
            valor: vu,
            unidad: "etapas de fractura",
            periodo: cerrado,
            comparacion: vp === undefined ? undefined : { periodo: previo, valor: vp, variacion_pct: pct(vu, vp) },
            serie: anios.slice(-10).map((a) => ({ periodo: a, valor: porAnio.get(a)!.etapas })),
            detalle: [
              { por_empresa: sumar((x) => x.empresa_informante, etapas).slice(0, 8).map(([empresa, v]) => ({ empresa, valor: v, participacion_pct: r((v / vu) * 100, 1), pozos: pozosDe("empresa_informante", empresa) })) },
              { por_cuenca: sumar((x) => x.cuenca, etapas).map(([cuenca, v]) => ({ cuenca, valor: v, participacion_pct: r((v / vu) * 100, 1), pozos: pozosDe("cuenca", cuenca) })) },
              {
                pozos: del.length,
                etapas_por_pozo: r(vu / del.length, 1),
                ...(hace10 && { etapas_por_pozo_diez_anios_antes: r(hace10.etapas / hace10.pozos, 1), anio_diez_anios_antes: String(Number(cerrado) - 10) }),
                arena_t: r(arenaNac + arenaImp, 0),
                arena_nacional_pct: r((arenaNac / (arenaNac + arenaImp)) * 100, 1),
                agua_m3: r(agua, 0),
              },
              {
                rama_mas_larga: {
                  metros: r(num(largo.longitud_rama_horizontal_m), 0),
                  empresa: largo.empresa_informante,
                  yacimiento: largo.yacimiento,
                  formacion: largo.formacion_productiva,
                  anio: anio(largo),
                },
              },
              { en_curso: { anio: enCurso, ...porAnio.get(enCurso)!, hasta: filas.map((x) => String(x.fecha_fin_fractura).slice(0, 10)).sort().at(-1) } },
            ],
            nota: `Datos preliminares de la Secretaría de Energía. ${enCurso} llega incompleto y con atraso, por eso la comparación es entre ${previo} y ${cerrado}. El archivo informa por cuenca, no por provincia.`,
            fuente: fuente(f, l),
          };
        },
      },
    ],
  },

  combustibles: {
    nombre: "Combustibles",
    calculos: [
      {
        indicador: "Servicios a la industria en la zona",
        // Venta al por menor de combustible (estaciones de servicio); la industria misma, las refinerías (CLAE 19).
        calcular: serviciosEnLaZona({ apoyo: [473000], extraccion: [19], nombreApoyo: "Estaciones de servicio", nombreExtraccion: "Refinerías" }),
      },
      {
        indicador: "Precios en surtidor",
        async calcular(leer, provincia) {
          const l = await leer(F.surtidor.url);
          let filas = l.filas.filter((x) => /diurno/i.test(x.tipohorario));
          if (provincia) filas = filas.filter((x) => mismaProvincia(x.provincia, provincia));
          if (!filas.length) throw new Error(`no hay estaciones informadas en ${provincia}`);
          // Cada estación informa su precio vigente; algunas dejaron de actualizarlo. Solo cuentan los de los últimos 90 días.
          const fecha = (x: Record<string, string>) => String(x.fecha_vigencia ?? "").slice(0, 10);
          const ultima = filas.map(fecha).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1);
          if (!ultima) throw new Error("el archivo no trae fechas de vigencia legibles");
          const desde = new Date(Date.parse(ultima) - 90 * 864e5).toISOString().slice(0, 10);
          const recientes = filas.filter((x) => fecha(x) >= desde);
          const porProducto = new Map<string, number[]>();
          for (const x of recientes) {
            const p = num(x.precio);
            if (p > 0) porProducto.set(x.producto, [...(porProducto.get(x.producto) ?? []), p]);
          }
          return {
            indicador: `Precio en surtidor por producto${provincia ? "" : " (todo el país)"}`,
            unidad: "pesos por litro (GNC: por m³)",
            periodo: ultima,
            detalle: [...porProducto]
              .sort((a, b) => b[1].length - a[1].length)
              .map(([producto, ps]) => ({ producto, mediana: r(mediana(ps), 0), minimo: r(Math.min(...ps), 0), maximo: r(Math.max(...ps), 0), estaciones: ps.length })),
            nota: `Mediana de los precios diurnos informados por cada estación con vigencia entre ${desde} y ${ultima}; las estaciones que no actualizaron su precio en ese lapso no se cuentan.`,
            fuente: fuente(F.surtidor, l),
          };
        },
      },
    ],
  },

  mineria: {
    nombre: "Minería",
    calculos: [
      {
        indicador: "Servicios a la industria en la zona",
        calcular: serviciosEnLaZona({ apoyo: [99000], extraccion: [7, 8], nombreApoyo: "Servicios de apoyo a la minería", nombreExtraccion: "Mineras y canteras" }),
      },
      { indicador: "Proveedores registrados", calcular: proveedoresRegistrados("Minería") },
      {
        indicador: "Cartera de proyectos",
        async calcular(leer, provincia) {
          const [lm, ln] = await Promise.all([leer(F.proyectosMineros.url), leer(F.carteraNoMetaliferos.url)]);
          const limpio = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim();
          // El archivo escribe el mismo estado con y sin mayúsculas ("Evaluación Económica Preliminar").
          const estado = (t: unknown) => limpio(t).toLowerCase().replace(/^./, (c) => c.toUpperCase());
          const proyectos = [
            ...lm.filas.map((x) => ({ x, tipo: "Metalíferos y litio", empresa: [x["CONTROLANTE (1°)"], x["CONTROLANTE (2°)"], x["CONTROLANTE (3°)"]].map(limpio).filter((c) => c && c !== "-").join(", ") })),
            ...ln.filas.map((x) => ({ x, tipo: "No metalíferos y rocas de aplicación", empresa: limpio(x.OPERADOR).replace(/^-$/, "") })),
          ]
            .filter(({ x }) => limpio(x.NOMBRE))
            .map(({ x, tipo, empresa }) => ({
              proyecto: limpio(x.NOMBRE),
              empresa,
              mineral: limpio(x["MINERAL PRINCIPAL"]),
              estado: estado(x.ESTADO),
              provincia: limpio(x.PROVINCIA),
              tipo,
            }));
          if (!proyectos.length) throw new Error("los archivos no traen proyectos");
          // Un proyecto puede estar en dos provincias ("Catamarca - Salta").
          const esDe = (p: { provincia: string }, prov: string) => p.provincia.split(/\s+-\s+/).some((x) => mismaProvincia(x, prov));
          // Primero los que ya producen o construyen: son los que más compran.
          const ORDEN = ["producción", "construcción", "factibilidad", "prefactibilidad", "evaluación económica preliminar", "reingeniería", "exploración avanzada", "exploración inicial", "prospección", "mantenimiento", "cese de operaciones"];
          const orden = (e: string) => (ORDEN.indexOf(e.toLowerCase()) + 1 || 99);
          const porEtapa = (a: { estado: string; proyecto: string }, b: { estado: string; proyecto: string }) => orden(a.estado) - orden(b.estado) || a.proyecto.localeCompare(b.proyecto, "es");
          const activo = (p: { estado: string }) => orden(p.estado) <= 2;
          const contar = (lista: typeof proyectos, campo: "estado" | "mineral") =>
            Object.entries(lista.reduce<Record<string, number>>((acc, p) => ((acc[p[campo] || "Sin dato"] = (acc[p[campo] || "Sin dato"] ?? 0) + 1), acc), {}))
              .sort((a, b) => b[1] - a[1])
              .map(([k, n]) => ({ [campo]: k, proyectos: n }));
          const resumen = (lista: typeof proyectos) => {
            const metal = lista.filter((p) => p.tipo === "Metalíferos y litio");
            return metal.length ? [{ metaliferos_por_etapa: contar(metal, "estado") }, { metaliferos_por_mineral: contar(metal, "mineral").slice(0, 8) }] : [];
          };
          const nota =
            "Cartera de proyectos del SIACAM: metalíferos y litio por empresa controlante; no metalíferos y rocas de aplicación (canteras) por operador. El archivo no informa fecha de corte; según el catálogo, se modificó por última vez en diciembre de 2022.";
          if (provincia) {
            const suyos = proyectos.filter((p) => esDe(p, provincia)).sort(porEtapa);
            if (!suyos.length) throw new Error(`la cartera del SIACAM no tiene proyectos en ${provincia}`);
            return {
              indicador: "Proyectos mineros de la cartera del SIACAM",
              valor: suyos.length,
              unidad: "proyectos",
              detalle: [
                { proyectos: suyos.slice(0, 80).map(({ provincia: _p, ...p }) => p) },
                { en_produccion_o_construccion: suyos.filter(activo).length, metaliferos: suyos.filter((p) => p.tipo === "Metalíferos y litio").length, mostrados: Math.min(80, suyos.length) },
                ...resumen(suyos),
              ],
              nota,
              fuente: fuente(F.proyectosMineros, lm),
            };
          }
          const provincias = new Map<string, { proyectos: number; metaliferos: number; en_produccion_o_construccion: number }>();
          for (const p of proyectos)
            for (const prov of p.provincia.split(/\s+-\s+/)) {
              const nombre = PROVINCIAS.find((x) => mismaProvincia(x, prov)) ?? prov;
              const c = provincias.get(nombre) ?? { proyectos: 0, metaliferos: 0, en_produccion_o_construccion: 0 };
              c.proyectos++;
              if (p.tipo === "Metalíferos y litio") c.metaliferos++;
              if (activo(p)) c.en_produccion_o_construccion++;
              provincias.set(nombre, c);
            }
          return {
            indicador: "Proyectos mineros de la cartera del SIACAM (todo el país)",
            valor: proyectos.length,
            unidad: "proyectos",
            detalle: [
              { por_provincia: [...provincias].map(([provincia, c]) => ({ provincia, ...c })).sort((a, b) => b.metaliferos - a.metaliferos || b.proyectos - a.proyectos) },
              // Del país se listan solo los metalíferos y de litio que producen o construyen; por provincia, todos.
              { proyectos: proyectos.filter((p) => p.tipo === "Metalíferos y litio" && activo(p)).sort(porEtapa) },
              { en_produccion_o_construccion: proyectos.filter(activo).length, metaliferos: proyectos.filter((p) => p.tipo === "Metalíferos y litio").length },
              ...resumen(proyectos),
            ],
            nota,
            fuente: fuente(F.proyectosMineros, lm),
          };
        },
      },
      {
        indicador: "A quién le compran las mineras",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("el archivo es solo del total del país");
          const f = F.comprasMineras;
          const l = await leer(f.url);
          const col = (x: Record<string, string>, k: string) => x[Object.keys(x).find((c) => fold(c).startsWith(fold(k))) ?? k];
          const filas = l.filas
            .map((x) => ({ rama: col(x, "Rama vendedora"), participacion_pct: r(num(col(x, "Indicador")) * 100, 1) }))
            .filter((x) => x.rama && Number.isFinite(x.participacion_pct))
            .sort((a, b) => b.participacion_pct - a.participacion_pct);
          if (!filas.length) throw new Error("el archivo no trae datos");
          return {
            indicador: "A quién le compran las empresas mineras, por rubro del vendedor (2019)",
            periodo: "2019",
            unidad: "% de las compras a proveedores",
            detalle: filas,
            nota: "Parte de lo que las empresas mineras les compraron a sus proveedores en 2019, según el rubro del vendedor (CEP XXI con datos de AFIP). Es el último año publicado.",
            fuente: fuente(f, l),
          };
        },
      },
      {
        indicador: "Exportaciones mineras",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("las exportaciones mensuales por mineral no se abren por provincia (ver la siguiente)");
          const l = await leer(F.expoMinerales.url);
          const mes = (x: Record<string, string>) => `${x.ANYO}-${String(x.MES).padStart(2, "0")}`;
          const meses = [...new Set(l.filas.map(mes))].sort();
          const ultimo = meses.at(-1)!;
          const ult12 = new Set(Array.from({ length: 12 }, (_, i) => mesAnterior(ultimo, i)));
          const prev12 = new Set(Array.from({ length: 12 }, (_, i) => mesAnterior(ultimo, i + 12)));
          const suma = (set: Set<string>, grupo?: string) =>
            l.filas.filter((x) => set.has(mes(x)) && (!grupo || x.GRUPO === grupo)).reduce((s, x) => s + (num(x.FOB) || 0), 0);
          const total = suma(ult12);
          const totalPrev = suma(prev12);
          const grupos = [...new Set(l.filas.filter((x) => ult12.has(mes(x))).map((x) => x.GRUPO))]
            .map((g) => ({ mineral: g, actual: suma(ult12, g), previo: suma(prev12, g) }))
            .sort((a, b) => b.actual - a.actual)
            .slice(0, 8)
            .map((g) => ({ mineral: g.mineral, usd_millones: r(g.actual / 1e6, 1), participacion_pct: r((g.actual / total) * 100, 1), variacion_pct: pct(g.actual, g.previo) }));
          return {
            indicador: "Exportaciones mineras de los últimos 12 meses",
            valor: r(total / 1e6, 0),
            unidad: "millones de USD FOB",
            periodo: `${mesAnterior(ultimo, 11)} a ${ultimo}`,
            comparacion: { periodo: `${mesAnterior(ultimo, 23)} a ${mesAnterior(ultimo, 12)}`, valor: r(totalPrev / 1e6, 0), variacion_pct: pct(total, totalPrev) },
            // Mes a mes (el valor suma 12 meses).
            serie: meses.slice(-24).map((m) => ({ periodo: m, valor: r(suma(new Set([m])) / 1e6, 1) })),
            detalle: grupos,
            fuente: fuente(F.expoMinerales, l),
          };
        },
      },
      {
        indicador: "Exportaciones mineras por provincia",
        async calcular(leer, provincia) {
          const l = await leer(F.expoMineraProvincia.url);
          const anio = l.filas.map((x) => x.ANYO).sort().at(-1)!;
          const del = l.filas.filter((x) => x.ANYO === anio);
          const total = del.reduce((s, x) => s + (num(x.USD_FOB) || 0), 0);
          if (provincia) {
            const filas = l.filas.filter((x) => mismaProvincia(x.PROVINCIA, provincia));
            if (!filas.length) throw new Error(`no hay exportaciones mineras informadas para ${provincia}`);
            const u = ultimoYAnio(filas, (x) => x.ANYO, (x) => num(x.USD_FOB), (p) => String(Number(p) - 1));
            return {
              indicador: "Exportaciones mineras de la provincia (año)",
              valor: r(u.valor, 1),
              unidad: "millones de USD FOB",
              periodo: u.periodo,
              comparacion: u.comparacion && { ...u.comparacion, valor: r(u.comparacion.valor, 1) },
              serie: enUnidad(u, (v) => r(v, 1)),
              nota: u.periodo === anio ? `Es el ${r((u.valor / total) * 100, 1)} % de las exportaciones mineras del país ese año.` : undefined,
              fuente: fuente(F.expoMineraProvincia, l),
            };
          }
          return {
            indicador: "Exportaciones mineras por provincia (año)",
            periodo: anio,
            unidad: "millones de USD FOB",
            detalle: del
              .map((x) => ({ provincia: x.PROVINCIA, usd_millones: r(num(x.USD_FOB), 1), participacion_pct: r((num(x.USD_FOB) / total) * 100, 1) }))
              .sort((a, b) => b.usd_millones - a.usd_millones)
              .slice(0, 10),
            fuente: fuente(F.expoMineraProvincia, l),
          };
        },
      },
      {
        indicador: "Litio",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("los datos de litio de este panorama son del total del país");
          const [le, lp] = await Promise.all([leer(F.expoLitio.url), leer(F.produccionLitio.url)]);
          const expo = ultimoYAnio(le.filas, (x) => x["Año"], (x) => num(x.Exportaciones_FOB), (p) => String(Number(p) - 1));
          const ultExpo = le.filas.find((x) => x["Año"] === expo.periodo)!;
          // Período "1/6/2023" (día/mes/año).
          const per = (x: Record<string, string>) => {
            const [, m, a] = String(x.Periodo).split("/");
            return `${a}-${String(m).padStart(2, "0")}`;
          };
          const prod = ultimoYAnio(lp.filas, per, (x) => num(x.Carbonato_de_Litio_TN), anioAntes);
          return [
            {
              indicador: "Exportaciones de litio (año)",
              valor: r(expo.valor, 0),
              unidad: "millones de USD FOB",
              periodo: expo.periodo,
              comparacion: expo.comparacion && { ...expo.comparacion, valor: r(expo.comparacion.valor, 0) },
              serie: enUnidad(expo, (v) => r(v, 0)),
              nota: `Fue el ${r(num(ultExpo["Participación_sobre_total_exportado"]) * 100, 1)} % de las exportaciones mineras.`,
              fuente: fuente(F.expoLitio, le),
            },
            {
              indicador: "Producción de carbonato de litio (mes)",
              valor: r(prod.valor, 0),
              unidad: "toneladas",
              periodo: prod.periodo,
              comparacion: prod.comparacion && { ...prod.comparacion, valor: r(prod.comparacion.valor, 0) },
              serie: enUnidad(prod, (v) => r(v, 0)),
              fuente: fuente(F.produccionLitio, lp),
            },
          ];
        },
      },
    ],
  },

  electricidad: {
    nombre: "Electricidad y renovables",
    calculos: [
      {
        indicador: "Servicios a la industria en la zona",
        // Generación, transporte y distribución de electricidad (CLAE 351…); sin la distribución de gas ni el vapor del mismo grupo 35.
        calcular: serviciosEnLaZona({
          apoyo: [351110, 351120, 351130, 351190, 351201, 351310, 351320],
          extraccion: [],
          nombreApoyo: "Empresas eléctricas",
          nombreExtraccion: "Empresas eléctricas",
        }),
      },
      {
        indicador: "Potencia instalada",
        async calcular(leer, provincia) {
          const l = await leer(F.centrales.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`no hay centrales informadas en ${provincia}`);
          const porTec = new Map<string, { mw: number; n: number }>();
          for (const x of filas) {
            const t = x.tecnologia_etiqueta || x.tecnologia || "Sin dato";
            const a = porTec.get(t) ?? { mw: 0, n: 0 };
            a.mw += num(x.potencia_instalada_mw) || 0;
            a.n += 1;
            porTec.set(t, a);
          }
          const total = [...porTec.values()].reduce((s, a) => s + a.mw, 0);
          return {
            indicador: "Potencia instalada por tecnología",
            valor: r(total, 0),
            unidad: "MW",
            detalle: [...porTec]
              .sort((a, b) => b[1].mw - a[1].mw)
              .map(([tecnologia, a]) => ({ tecnologia, mw: r(a.mw, 0), participacion_pct: r((a.mw / total) * 100, 1), centrales: a.n })),
            nota: "Padrón de centrales publicado por la Secretaría de Energía; el archivo no indica a qué fecha corresponde: ver la fecha de actualización en la ficha.",
            fuente: fuente(F.centrales, l),
          };
        },
      },
      {
        indicador: "Renovables",
        async calcular(leer, provincia) {
          const l = await leer(F.renovables.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`no hay centrales ni proyectos renovables informados en ${provincia}`);
          const NOMBRES: Record<string, string> = { EOL: "Eólica", SFV: "Solar fotovoltaica", HI: "Hidroeléctrica", PAH: "Pequeño aprovechamiento hidroeléctrico", BG: "Biogás", BM: "Biomasa", BGRS: "Biogás de relleno sanitario" };
          const agrupar = (col: string, nombre = (s: string) => s) => {
            const m = new Map<string, { mw: number; n: number }>();
            for (const x of filas) {
              const k = nombre(x[col] || "Sin dato");
              const a = m.get(k) ?? { mw: 0, n: 0 };
              a.mw += num(x.potencia_mw) || 0;
              a.n += 1;
              m.set(k, a);
            }
            return [...m].sort((a, b) => b[1].mw - a[1].mw).map(([k, a]) => ({ [col]: k, mw: r(a.mw, 0), proyectos: a.n }));
          };
          const conPotencia = filas.filter((x) => num(x.potencia_mw) > 0);
          const sinDato = filas.length - conPotencia.length;
          return {
            indicador: "Centrales y proyectos de energía renovable",
            ...(conPotencia.length && { valor: r(conPotencia.reduce((s, x) => s + num(x.potencia_mw), 0), 0), unidad: "MW informados (en operación, en construcción y proyectados)" }),
            detalle: [{ por_estado: agrupar("estado") }, { por_tecnologia: agrupar("tecnologia", (s) => NOMBRES[s] ?? s) }, ...(provincia ? [] : [{ por_provincia: agrupar("provincia").slice(0, 10) }])],
            nota:
              `${filas.length} registros en el archivo; ${sinDato} no informan potencia${sinDato ? " y no se suman" : ""}. ` +
              "Muchos registros tampoco informan estado ('Sin dato'): no se puede saber por este archivo cuáles están en operación. Para la potencia en operación, ver 'Potencia instalada por tecnología'.",
            fuente: fuente(F.renovables, l),
          };
        },
      },
    ],
  },

  telecomunicaciones: {
    nombre: "Telecomunicaciones",
    calculos: [
      {
        indicador: "Internet fija: penetración",
        async calcular(leer, provincia) {
          const f = provincia ? F.internetPenetracionProv : F.internetPenetracion;
          const l = await leer(f.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`ENACOM no informa ${provincia}`);
          const u = ultimoYAnio(filas, trimestreDe, (x) => num(x.accesos_cada_100_hogares), anioAntes);
          const res: Indicador[] = [
            { indicador: "Accesos a internet fija cada 100 hogares", valor: r(u.valor, 1), unidad: "accesos cada 100 hogares", periodo: u.periodo, comparacion: u.comparacion, serie: enUnidad(u, (v) => r(v, 1)), fuente: fuente(f, l) },
          ];
          if (!provincia) {
            const lp = await leer(F.internetPenetracionProv.url);
            const ult = lp.filas.map(trimestreDe).sort().at(-1)!;
            const del = lp.filas.filter((x) => trimestreDe(x) === ult).map((x) => ({ provincia: x.provincia, cada_100_hogares: r(num(x.accesos_cada_100_hogares), 1) }));
            del.sort((a, b) => b.cada_100_hogares - a.cada_100_hogares);
            res.push({
              indicador: "Provincias con más y menos penetración de internet fija",
              periodo: ult,
              unidad: "accesos cada 100 hogares",
              detalle: [{ mas_conectadas: del.slice(0, 5) }, { menos_conectadas: del.slice(-5).reverse() }],
              nota: "Más de 100 accesos cada 100 hogares indica más de un acceso por hogar o accesos de empresas.",
              fuente: fuente(F.internetPenetracionProv, lp),
            });
          }
          return res;
        },
      },
      {
        indicador: "Internet fija: velocidad",
        async calcular(leer, provincia) {
          const f = provincia ? F.internetVelocidadProv : F.internetVelocidad;
          const l = await leer(f.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`ENACOM no informa ${provincia}`);
          const u = ultimoYAnio(filas, trimestreDe, (x) => num(x.Mbps), anioAntes);
          return { indicador: "Velocidad media de descarga de internet fija", valor: r(u.valor, 1), unidad: "Mbps", periodo: u.periodo, comparacion: u.comparacion, serie: enUnidad(u, (v) => r(v, 1)), fuente: fuente(f, l) };
        },
      },
      {
        indicador: "Internet fija: tecnología",
        async calcular(leer, provincia) {
          const f = provincia ? F.internetTecnologiaProv : F.internetTecnologia;
          const l = await leer(f.url);
          const filas = provincia ? l.filas.filter((x) => mismaProvincia(x.provincia, provincia)) : l.filas;
          if (!filas.length) throw new Error(`ENACOM no informa ${provincia}`);
          const ult = filas.map(trimestreDe).sort().at(-1)!;
          const x = filas.find((y) => trimestreDe(y) === ult)!;
          const prev = filas.find((y) => trimestreDe(y) === anioAntes(ult));
          const total = num(x.total);
          const techs = ["fibra_optica", "cablemodem", "adsl", "wireless", "otros"];
          return {
            indicador: "Accesos a internet fija por tecnología",
            valor: total,
            unidad: "accesos",
            periodo: ult,
            comparacion: prev ? { periodo: anioAntes(ult), valor: num(prev.total), variacion_pct: pct(total, num(prev.total)) } : undefined,
            detalle: techs.map((t) => ({ tecnologia: t, accesos: num(x[t]), participacion_pct: r((num(x[t]) / total) * 100, 1), ...(prev && { variacion_anual_pct: pct(num(x[t]), num(prev[t])) }) })),
            fuente: fuente(f, l),
          };
        },
      },
      {
        indicador: "Telefonía móvil",
        async calcular(leer, provincia) {
          if (provincia) throw new Error("ENACOM publica los datos móviles solo para el total del país");
          const [la, lp] = await Promise.all([leer(F.movilAccesos.url), leer(F.movilPenetracion.url)]);
          const u = ultimoYAnio(la.filas, trimestreDe, (x) => num(x.operativos), anioAntes);
          const ult = la.filas.find((x) => trimestreDe(x) === u.periodo)!;
          const pen = lp.filas.find((x) => trimestreDe(x) === u.periodo);
          return {
            indicador: "Líneas móviles operativas",
            valor: u.valor,
            unidad: "líneas",
            periodo: u.periodo,
            comparacion: u.comparacion,
            serie: u.serie,
            detalle: [{ prepago: num(ult.prepago), pospago: num(ult.pospago), lineas_cada_100_habitantes: pen ? num(pen.accesos_100_hab) : null }],
            fuente: fuente(F.movilAccesos, la),
          };
        },
      },
    ],
  },
};

export const SECTOR_IDS = Object.keys(PANORAMAS) as SectorId[];

/** Calcula el panorama de un sector. Cada indicador falla por separado: si un archivo no responde, el resto se entrega igual. */
export const nombreSector = (sector: SectorId) => PANORAMAS[sector].nombre;

export async function panorama(sector: SectorId, leer: Leer, provincia?: string, ultimaLectura?: UltimaLectura): Promise<Panorama> {
  const p = PANORAMAS[sector];
  // Cada archivo se lee una sola vez aunque lo usen varios indicadores.
  const leidos = new Map<string, ReturnType<Leer>>();
  const leerUnaVez: Leer = (url) => {
    if (!leidos.has(url)) leidos.set(url, leer(url));
    return leidos.get(url)!;
  };
  const resultados = await Promise.allSettled(p.calculos.map((c) => c.calcular(leerUnaVez, provincia, ultimaLectura)));
  const indicadores: Indicador[] = [];
  const no_disponibles: Panorama["no_disponibles"] = [];
  resultados.forEach((res, i) => {
    if (res.status === "fulfilled") indicadores.push(...(Array.isArray(res.value) ? res.value : [res.value]));
    else no_disponibles.push({ indicador: p.calculos[i].indicador, motivo: res.reason instanceof Error ? res.reason.message : String(res.reason) });
  });
  return { sector: p.nombre, ...(provincia && { provincia }), indicadores, no_disponibles };
}
