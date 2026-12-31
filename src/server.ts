import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { buildUrl, fetchJson } from "./http.js";
import { seriesClave } from "./seriesClave.js";
import { leerArchivo } from "./archivos.js";
import { fold } from "./csv.js";
import { ICONO_BASE } from "./icono.js";
import { conCache } from "./cache.js";
import { claveProvincia, esProvincia, nombreSector, panorama, PROVINCIAS, SECTOR_IDS, sectoresDeConsulta, type Panorama, type SectorId } from "./sectores.js";
import { hayEspejo, panoramaGuardado } from "./espejo.js";
import { copiaCatalogo, type CopiaCatalogo } from "./catalogo.js";
import { perfilLugar } from "./lugares.js";
import type { Actividad } from "./rubros.js";
import { registrarGuias } from "./guias.js";
import { catalogoIndec, consultarIndec, describirIndec, CITA_INDEC } from "./indec.js";

/** Versión del conector: se informa al cliente y separa el caché entre publicaciones. */
const VERSION = "0.7.0";

const CKAN = "https://datos.gob.ar/api/3/action";
const SERIES = "https://apis.datos.gob.ar/series/api";
const GEOREF = "https://apis.datos.gob.ar/georef/api";
const PORTAL = "https://datos.gob.ar/dataset";

const trunc = (s: unknown, n: number) => {
  const t = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return t.length > n ? t.slice(0, n) + "…" : t;
};

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
/** Sin sangría: los mismos datos en cerca de la mitad de texto. Para respuestas largas, que ocupan el contexto del asistente. */
const okCompacto = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
const fail = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

/** Una respuesta con su propio aviso, que reemplaza al de la herramienta. */
class ConAviso {
  constructor(readonly datos: unknown, readonly aviso: string) {}
}

/** Envuelve cada handler para que los errores lleguen al modelo como texto legible, no como excepción.
 *  Con `aviso`, se agrega como un texto aparte a la respuesta (y al error), salvo que la respuesta traiga el suyo (ConAviso).
 *  `formato` arma el texto de la respuesta. */
function safe<A>(fn: (args: A) => Promise<unknown>, aviso?: string, formato = ok) {
  return async (args: A) => {
    let avisar = aviso;
    const res: { isError?: boolean; content: { type: "text"; text: string }[] } = await fn(args).then((r) => {
      if (!(r instanceof ConAviso)) return formato(r);
      avisar = r.aviso;
      return formato(r.datos);
    }, fail);
    if (avisar) res.content.push({ type: "text", text: avisar });
    return res;
  };
}

/** datos.gob.ar decide qué versión del portal servir según el país de quien hace la consulta original, aunque el pedido
 *  pase por el servidor del conector: desde Argentina responde el portal actual; desde otros países, el anterior, más
 *  lento y con un catálogo distinto (verificado el 19/12/2026). Las APIs de series y Georef no tienen esta diferencia. */
const AVISO_FUERA_DE_ARGENTINA =
  "Aviso: esta consulta llega desde fuera de Argentina (por ejemplo, desde los servidores de un asistente web) y datos.gob.ar responde a esas consultas con la versión anterior de su portal. El catálogo puede estar desactualizado y tardar más. Las series de tiempo y Georef no se ven afectadas. Si el dato es importante, conviene confirmarlo en https://datos.gob.ar o usar el conector desde una app que corra en una computadora en Argentina (Claude Code, Codex o Cursor).";

/** Lo mismo, para las instrucciones, cuando el conector tiene su copia del catálogo (src/catalogo.ts). */
const AVISO_COPIA_CATALOGO =
  "Aviso: esta consulta llega desde fuera de Argentina y datos.gob.ar no responde bien a esas consultas. Por eso la búsqueda y el detalle de datasets salen de una copia diaria del catálogo que guarda el conector; cada respuesta dice de qué fecha es. Las series de tiempo y Georef no se ven afectadas.";

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

/** Antigüedad de un dato a partir de su fecha o año ("2023", "2023-11" o "2023-11-01"). Avisa si pasa de 12 meses. */
export function frescura(fecha: unknown, hoy = new Date()): Record<string, unknown> {
  if (fecha === undefined || fecha === null || fecha === "") return {};
  const m = /^(\d{4})(?:-(\d{2}))?/.exec(String(fecha).trim());
  if (!m) return { datos_hasta: fecha };
  const meses = Math.max(0, (hoy.getUTCFullYear() - Number(m[1])) * 12 + (hoy.getUTCMonth() + 1 - (m[2] ? Number(m[2]) : 12)));
  return {
    datos_hasta: fecha,
    meses_de_antiguedad: meses,
    ...(meses > 12 && {
      aviso_antiguedad: `El dato más reciente es de ${fecha} (${meses} meses de antigüedad). Decilo al responder y no lo presentes como la situación actual.`,
    }),
  };
}

// Diccionarios oficiales del CEP XXI (Secretaría de Industria y Comercio), los mismos que usan sus archivos de empleo,
// salarios y establecimientos. Se guardan en memoria: cambian muy poco.
const DICCIONARIOS = {
  actividad: "https://cdn.produccion.gob.ar/cdn-cep/clae_agg.csv",
  departamento: "https://cdn.produccion.gob.ar/cdn-cep/datos-por-departamento/diccionario_cod_depto.csv",
} as const;
const diccionarios = new Map<string, { vence: number; filas: Promise<Record<string, string>[]> }>();

function cargarDiccionario(tipo: keyof typeof DICCIONARIOS, remoto: boolean): Promise<Record<string, string>[]> {
  const guardado = diccionarios.get(tipo);
  if (guardado && guardado.vence > Date.now()) return guardado.filas;
  const filas = leerArchivo({ url: DICCIONARIOS[tipo], filas: 10_000, contar: false, maxBytes: 5e6, timeoutMs: 30_000, remoto }).then((l) =>
    l.filas.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]))),
  );
  filas.catch(() => diccionarios.delete(tipo)); // un error no queda guardado
  diccionarios.set(tipo, { vence: Date.now() + 24 * 3600 * 1000, filas });
  return filas;
}

// IPC nacional, nivel general (INDEC, base diciembre 2016 = 100), mensual.
const SERIE_IPC = "148.3_INIVELNAL_DICI_M_26";

export interface Limites {
  /** Tope de MB que puede pedir leer_recurso. */
  maxMb: number;
  /** MB por defecto de leer_recurso. */
  defaultMb: number;
  /** Tiempo máximo de descarga de un CSV, en ms. */
  csvTimeoutMs: number;
  /** Si corre en la nube: cambia los mensajes cuando un servidor del Estado rechaza la conexión. */
  remoto: boolean;
  /** País (ISO) desde el que llega la consulta, cuando se sabe. Fuera de AR, el catálogo de datos.gob.ar es el anterior. */
  paisCliente?: string;
}

export const LIMITES_LOCAL: Limites = { maxMb: 500, defaultMb: 25, csvTimeoutMs: 90_000, remoto: false };
// En la versión pública cada llamada corre en una función con tiempo acotado y la paga quien la aloja.
export const LIMITES_REMOTO: Limites = { maxMb: 50, defaultMb: 20, csvTimeoutMs: 45_000, remoto: true };

export function createServer(limites: Limites = LIMITES_LOCAL): McpServer {
const fueraDeArgentina = limites.remoto && !!limites.paisCliente && limites.paisCliente !== "AR";
const avisoCatalogo = fueraDeArgentina ? AVISO_FUERA_DE_ARGENTINA : undefined;
// Tiempo que se guardan las respuestas. El catálogo se separa por origen: fuera de Argentina datos.gob.ar responde otro.
const CACHE_CATALOGO = { segundos: 3600, grupo: fueraDeArgentina ? "fuera-de-ar" : "ar" };
const CACHE_SERIES = { segundos: 3 * 3600 };
const CACHE_GEOREF = { segundos: 24 * 3600 };

/** Consulta el catálogo en vivo o en la copia diaria (src/catalogo.ts). Desde fuera de Argentina va directo a la copia: ahí el
 *  portal responde con error o con su catálogo anterior. Desde Argentina, la copia se usa solo si el portal está caído.
 *  Un dataset que no existe o un pedido mal armado (404, 400, 409) no es una caída: se informa tal cual. Sin copia, todo es en vivo. */
async function delCatalogo<T>(
  accion: string,
  params: Record<string, string | number | boolean | undefined>,
  enCopia: (c: CopiaCatalogo) => T | Promise<T>,
  { timeoutMs = 30_000, reintentos = 1, cache = CACHE_CATALOGO } = {},
): Promise<{ r: T; aviso?: string }> {
  const deCopia = async (c: CopiaCatalogo) => ({ r: await enCopia(c), aviso: c.aviso });
  if (fueraDeArgentina) {
    const copia = await copiaCatalogo();
    if (copia) return deCopia(copia);
  }
  try {
    // Con copia de respaldo no conviene esperar un minuto a un portal que no contesta: los asistentes cortan antes.
    const [espera, intentos] = hayEspejo() ? [Math.min(timeoutMs, 15_000), 0] : [timeoutMs, reintentos];
    return { r: (await fetchJson(buildUrl(`${CKAN}/${accion}`, params), espera, intentos, cache)).result };
  } catch (e) {
    if (e instanceof Error && /^Error (400|404|409)/.test(e.message)) throw e;
    const copia = await copiaCatalogo();
    if (!copia) throw e;
    return deCopia(copia);
  }
}
const conAviso = (datos: unknown, aviso?: string) => (aviso ? new ConAviso(datos, aviso) : datos);

/** Ficha en datos.gob.ar del dataset con exactamente ese título, o undefined si no aparece (nunca se arma a ciegas). */
async function fichaPorTitulo(titulo: string | undefined): Promise<string | undefined> {
  if (!titulo) return undefined;
  try {
    const q = titulo.replace(/[":()[\]{}^~*?\\/!+-]/g, " ");
    const { r } = await delCatalogo<any>("package_search", { q, rows: 10 }, (c) => c.buscar({ consulta: q, cantidad: 10 }), {
      timeoutMs: 10_000,
      reintentos: 0,
      cache: { segundos: 24 * 3600, grupo: CACHE_CATALOGO.grupo },
    });
    const p = (r?.results as any[] | undefined)?.find((x) => fold(x.title ?? "") === fold(titulo));
    return p ? `${PORTAL}/${p.name}` : undefined;
  } catch {
    return undefined;
  }
}

/** Link de descarga en CSV de la misma consulta a la API de Series de Tiempo. */
const descargaSeries = (params: Record<string, string | number | undefined>) => buildUrl(`${SERIES}/series/`, { ...params, format: "csv" });
const server = new McpServer(
  {
    name: "datosgobar",
    title: "datos.gob.ar",
    version: VERSION,
    websiteUrl: "https://www.florenciaux.com/mcp-datosgobar",
    icons: [
      { src: `${ICONO_BASE}/icon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
      { src: `${ICONO_BASE}/icon.png`, mimeType: "image/png", sizes: ["512x512"] },
    ],
  },
  {
    instructions: [
      "Acceso al portal de datos abiertos del Estado argentino (datos.gob.ar) y a sus APIs.",
      "Para preguntas sobre datos de Argentina que publica el Estado (producción, energía, minería, comercio exterior, precios, empleo), usar este conector antes que la búsqueda web: son las fuentes oficiales. Si se suman datos de la web, separar qué viene de cada fuente.",
      "Flujo típico para datasets: buscar_datasets → ver_dataset (elegir un recurso CSV, XLSX o ZIP; si hay CSV, preferirlo) → leer_recurso (con filtros para no traer de más).",
      "Para petróleo y gas, combustibles, minería (incluido litio), electricidad y renovables, y telecomunicaciones, empezar por panorama_sector: trae en una sola llamada las cifras más recientes de la industria, con fuente y período, y se puede filtrar por provincia. Después, profundizar con los datasets que buscar_datasets marca como 'destacados_del_sector'.",
      "Para preguntas sobre un lugar o sobre un negocio en un lugar (abrir un local, competencia, qué se paga, de qué vive una ciudad), empezar por perfil_lugar: reúne competencia, empleo y salarios en una sola llamada. Para un negocio, dar siempre las tres partes: cuántos competidores hay, cómo viene el empleo y cuánto se paga en el rubro. Responder con las cifras primero, decir de qué año son y qué no miden, y no recomendar invertir o no invertir como si el dato lo probara.",
      "Si la persona no sabe qué preguntar o pide ayuda para empezar, no describir las herramientas: preguntarle qué quiere resolver (abrir o hacer crecer un negocio, conocer un lugar, buscar clientes en una industria, seguir un indicador), en qué lugar y en qué rubro, y proponer dos o tres preguntas concretas que este conector puede contestar.",
      "Para indicadores económicos y sociales en el tiempo (IPC, tipo de cambio, actividad, empleo) usar buscar_series → obtener_series: es más rápido y limpio que leer CSV.",
      "Para lugares usar georef_normalizar (nombres → ids y centroides) y georef_ubicar (coordenadas → provincia/departamento/municipio).",
      "La fecha de modificación de un dataset es la de su metadata, no garantiza que los datos estén actualizados: revisar la cobertura temporal real antes de concluir.",
      "Citar siempre la fuente como link Markdown: [título del dataset](ficha_dataset) y el organismo. Si la respuesta trae 'descarga' o 'descarga_csv', ofrecerlo para bajar los datos. Usar solo los links que vienen en las respuestas: no inventar ni completar URLs.",
      "Empleo, salarios, empresas y sectores por lugar: los datasets del CEP XXI (Secretaría de Industria y Comercio) por provincia y por departamento. Usar buscar_codigos para traducir actividades (CLAE, letra) y departamentos, y leer_recurso con agrupar_por, medidas y solo_ultimo_periodo para obtener totales del último período sin traer miles de filas.",
      "Estos datos cubren el empleo registrado (asalariados en blanco): no incluyen el empleo no registrado. Mencionarlo cuando se hable de empleo de un lugar o sector.",
      "Para comparar montos en pesos de fechas distintas (salarios, precios, facturación), usar ajustar_por_inflacion: con la inflación argentina, comparar pesos corrientes lleva a conclusiones falsas.",
      "Si una respuesta trae aviso_antiguedad, decir de qué fecha es el dato.",
      "Visualización: si el resultado es una evolución en el tiempo o una comparación entre categorías y la app permite gráficos, armar uno. Línea para el tiempo, barras para categorías (eje desde cero); sin tortas de muchas partes ni 3D. Mostrar el período pedido completo. En el gráfico o debajo: unidades, fuente con link y fecha de los datos; avisar cortes, cambios de metodología o períodos incompletos. Agregar una o dos líneas de lectura simple, sin conclusiones que los datos no sostengan. Para un dato puntual, alcanza con el número y la fuente.",
      ...(fueraDeArgentina ? [(hayEspejo() ? AVISO_COPIA_CATALOGO : AVISO_FUERA_DE_ARGENTINA) + " Si una respuesta usa el catálogo, mencionarlo al usuario."] : []),
    ].join("\n"),
  },
);

// ---------- Catálogo (CKAN) ----------

server.registerTool(
  "listar_catalogo",
  {
    title: "Listar temas u organismos",
    description:
      "Lista los temas (grupos) u organismos publicadores del portal con su cantidad de datasets. Los valores de 'nombre' sirven como filtro en buscar_datasets.",
    inputSchema: z.object({ tipo: z.enum(["temas", "organismos"]).default("temas") }),
    annotations: READ_ONLY,
  },
  safe(async ({ tipo }) => {
    const action = tipo === "temas" ? "group_list" : "organization_list";
    const { r, aviso } = await delCatalogo<any[]>(action, { all_fields: true, limit: 1000 }, (c) => c.listar(tipo));
    const lista = r
      .map((g) => ({ nombre: g.name, titulo: g.display_name ?? g.title, datasets: g.package_count }))
      .sort((a, b) => (b.datasets ?? 0) - (a.datasets ?? 0));
    return conAviso(lista, aviso);
  }, avisoCatalogo),
);

server.registerTool(
  "buscar_datasets",
  {
    title: "Buscar datasets",
    description:
      "Busca datasets oficiales de Argentina en datos.gob.ar (energía, petróleo y gas, minería, economía, comercio exterior, empleo, salud, educación, transporte, conectividad y más) por texto libre, con filtros opcionales por tema u organismo (usar el 'nombre' que devuelve listar_catalogo). " +
      "Para ver novedades del portal, dejá la consulta vacía y usá orden 'recientes' (fichas actualizadas) o 'creados' (datasets nuevos). " +
      "Ojo: metadata_modificada es la fecha de la ficha, no garantiza que los datos sean nuevos.",
    inputSchema: z.object({
          consulta: z.string().default("").describe("Texto a buscar, p. ej. 'precios combustibles' o 'establecimientos de salud'"),
          tema: z.string().optional().describe("Nombre del grupo/tema, p. ej. 'salud' o 'energia'"),
          organismo: z.string().optional().describe("Nombre del organismo publicador"),
          formato: z.string().optional().describe("Formato de recurso, p. ej. 'CSV'"),
          orden: z.enum(["relevancia", "recientes", "creados"]).default("relevancia"),
          limite: z.number().int().min(1).max(50).default(10),
          pagina: z.number().int().min(1).default(1),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ consulta, tema, organismo, formato, orden, limite, pagina }) => {
    const fq = [
      tema && `groups:"${tema}"`,
      organismo && `organization:"${organismo}"`,
      formato && `res_format:"${formato.toUpperCase()}"`,
    ]
      .filter(Boolean)
      .join(" AND ");
    // Los datasets destacados y las fuentes provinciales son una lista propia: si el buscador del portal falla, se ofrecen igual.
    const sectores = pagina === 1 && !tema && !organismo ? sectoresDeConsulta(consulta) : [];
    const pedido = delCatalogo<any>(
      "package_search",
      {
        q: consulta,
        fq,
        rows: limite,
        start: (pagina - 1) * limite,
        sort:
          orden === "recientes" ? "metadata_modified desc" : orden === "creados" ? "metadata_created desc" : "score desc, metadata_modified desc",
      },
      (c) => c.buscar({ consulta, tema, organismo, formato, orden, desde: (pagina - 1) * limite, cantidad: limite }),
    );
    let r: any;
    let aviso: string | undefined;
    let fallaPortal: string | undefined;
    try {
      ({ r, aviso } = await pedido);
    } catch (e) {
      if (!sectores.length) throw e;
      fallaPortal = e instanceof Error ? e.message : String(e);
    }
    // Para las industrias estratégicas, los datasets que más sirven para decidir van primero, aunque el buscador del portal no los rankee arriba.
    const destacados = sectores.flatMap((s) =>
      s.datasets.map((d) => ({ id: d.id, sector: s.nombre, para_que: d.para_que, ficha_dataset: `${PORTAL}/${d.id}` })),
    );
    const provinciales = sectores.flatMap((s) => (s.provinciales ?? []).map((p) => ({ sector: s.nombre, ...p })));
    return conAviso({
      ...(destacados.length && {
        destacados_del_sector: destacados,
        ...(provinciales.length && {
          fuentes_provinciales: provinciales,
          nota_fuentes_provinciales: "Datos oficiales de portales provinciales, fuera de datos.gob.ar: leer el archivo con leer_recurso (url = descarga) y citar al organismo provincial.",
        }),
        sugerencia: `Para un resumen con cifras: panorama_sector con sector ${sectores.map((s) => `'${s.id}'`).join(" o ")}.`,
      }),
      ...(fallaPortal && {
        aviso_buscador: `El buscador de datos.gob.ar no respondió (${fallaPortal.split(":")[0]}). Abajo van solo los datasets destacados y las fuentes provinciales de la industria; para el resto, probá de nuevo en un momento.`,
      }),
      total: r?.count ?? 0,
      pagina,
      resultados: ((r?.results ?? []) as any[]).map((p) => ({
        id: p.name,
        titulo: p.title,
        organismo: p.organization?.title,
        temas: (p.groups ?? []).map((g: any) => g.display_name),
        descripcion: trunc(p.notes, 240),
        formatos: [...new Set((p.resources ?? []).map((x: any) => (x.format || "?").toUpperCase()))],
        recursos: (p.resources ?? []).length,
        metadata_modificada: p.metadata_modified?.slice(0, 10),
        creado: p.metadata_created?.slice(0, 10),
        ficha_dataset: `${PORTAL}/${p.name}`,
      })),
    }, aviso);
  }, avisoCatalogo),
);

/** Mes en que termina un período de los panoramas: "2026-T2" → "2026-06", "2025-12 a 2026-11" → "2026-11", "2026-12-15" → "2026-12". */
const finDePeriodo = (p: string) => {
  const ultimo = p.split(" a ").at(-1)!.trim();
  const t = /^(\d{4})-T([1-4])$/.exec(ultimo);
  return t ? `${t[1]}-${String(Number(t[2]) * 3).padStart(2, "0")}` : ultimo.slice(0, 7);
};

/** Un panorama sale de archivos que cambian una vez por mes o por trimestre: se guarda 3 horas. Si algún indicador falló, no se guarda. */
class PanoramaParcial extends Error {
  constructor(readonly panorama: Panorama) {
    super("panorama parcial");
  }
}

server.registerTool(
  "panorama_sector",
  {
    title: "Panorama de una industria",
    description:
      "Cifras más recientes de una industria estratégica de Argentina, calculadas en el servidor a partir de los archivos oficiales, cada una con período, comparación con un año antes y link a la fuente. " +
      "petroleo_gas: producción de petróleo y gas, peso del no convencional (Vaca Muerta), principales operadoras y provincias. " +
      "combustibles: precios en surtidor por producto. " +
      "mineria: exportaciones por mineral y provincia, litio (exportaciones y producción) y cartera de proyectos. " +
      "electricidad: potencia instalada por tecnología y centrales y proyectos renovables. " +
      "telecomunicaciones: penetración, velocidad y tecnología de internet fija, y líneas móviles. " +
      "Con provincia, filtra los indicadores que tienen apertura provincial y explica cuáles no. Sirve como primer paso para evaluar un negocio o una inversión en la industria.",
    inputSchema: z.object({
      sector: z.enum(SECTOR_IDS as [SectorId, ...SectorId[]]).describe("Industria"),
      provincia: z.string().optional().describe("Provincia, p. ej. 'Neuquén', 'Santa Cruz' o 'CABA'. Sin provincia, total del país."),
    }),
    annotations: READ_ONLY,
  },
  safe(async ({ sector, provincia }) => {
    const leer = (url: string) =>
      leerArchivo({ url, filas: 300_000, contar: false, maxBytes: 20e6, timeoutMs: limites.csvTimeoutMs, remoto: limites.remoto });
    const prov = provincia?.trim() || undefined;
    // Una provincia que no existe no tiene panorama guardado: se responde antes de calcular en vivo, que lee archivos grandes.
    if (prov && !esProvincia(prov)) {
      return {
        sector: nombreSector(sector),
        provincia: prov,
        indicadores: [],
        no_disponibles: [{ indicador: "Todos", motivo: `No se reconoce la provincia '${prov}'. Provincias válidas: ${PROVINCIAS.join(", ")}.` }],
      };
    }
    let resultado: Panorama;
    try {
      resultado = JSON.parse(
        // La versión va en la clave: un panorama guardado por la versión anterior no se sirve después de publicar una nueva.
        await conCache(`panorama|${VERSION}|${sector}|${prov ? fold(prov) : ""}`, 3 * 3600, async () => {
          // Primero el panorama calculado una vez por día (scripts/panoramas.mjs): calcularlo en vivo lee varios archivos
          // y puede pasarse del límite de CPU y memoria de un pedido en Cloudflare.
          const guardado = await panoramaGuardado(sector, prov ? claveProvincia(prov) : "", VERSION);
          if (guardado) return JSON.stringify(guardado);
          const p = await panorama(sector, leer, prov);
          if (p.no_disponibles.length) throw new PanoramaParcial(p);
          return JSON.stringify(p);
        }),
      );
    } catch (e) {
      if (!(e instanceof PanoramaParcial)) throw e;
      resultado = e.panorama;
    }
    return {
      ...resultado,
      // La serie de evolución es para el tablero de industrias (/api/panorama): al asistente le alcanza con el último dato y la comparación.
      indicadores: resultado.indicadores.map(({ serie: _serie, ...i }) => ({ ...i, ...(i.periodo ? frescura(finDePeriodo(i.periodo)) : {}) })),
      como_citar: "Citar cada cifra con su organismo y el link de ficha_dataset; si trae copia_descargada, aclarar que se leyó una copia de esa fecha porque el servidor original no respondió (varios no aceptan conexiones desde fuera de Argentina).",
    };
  }, undefined, okCompacto),
);

server.registerTool(
  "ver_dataset",
  {
    title: "Ver dataset",
    description:
      "Devuelve el detalle de un dataset del catálogo: descripción, organismo, licencia, periodicidad, cobertura temporal y la lista de recursos (archivos) con su id, formato y URL. " +
      "Se usa después de buscar_datasets, para elegir qué archivo leer: el contenido de un archivo se lee con leer_recurso (CSV, XLSX o ZIP). " +
      "Para indicadores en el tiempo (IPC, tipo de cambio, actividad) suele ser más directo buscar_series. " +
      "Si el id no existe, devuelve un error que pide buscarlo con buscar_datasets. 'metadata_modificada' es la fecha de la ficha, no garantiza que los datos estén al día.",
    inputSchema: z.object({
      id: z.string().describe("id del dataset: el campo 'id' de buscar_datasets, que es el mismo nombre corto de su URL en el portal (p. ej. 'produccion-de-petroleo-y-gas-tablas-dinamicas')"),
    }),
    annotations: READ_ONLY,
  },
  safe(async ({ id }) => {
    const { r: p, aviso } = await delCatalogo<any>("package_show", { id }, (c) => c.dataset(id)).catch((e) => {
      // Solo un 404 quiere decir que no existe: si el portal está caído, decir "no lo encontré" manda a buscar otro dataset.
      if (!/^Error 404/.test(e.message)) throw e;
      throw new Error(`No encontré el dataset '${id}'. Usá buscar_datasets para obtener el id exacto. (${e.message})`);
    });
    const extras = Object.fromEntries((p.extras ?? []).map((e: any) => [e.key, e.value]));
    return conAviso({
      id: p.name,
      titulo: p.title,
      descripcion: trunc(p.notes, 1500),
      organismo: p.organization?.title,
      fuente: p.source ?? extras.source ?? (p.dataset_source || undefined),
      temas: (p.groups ?? []).map((g: any) => g.display_name),
      licencia: p.license_title,
      periodicidad: p.accrualPeriodicity ?? extras.accrualPeriodicity ?? (p.dataset_accrualPeriodicity || undefined),
      cobertura_temporal: p.temporal ?? extras.temporal ?? ([p.temporal_start, p.temporal_end].filter(Boolean).join("/") || undefined),
      emitido: p.issued ?? extras.issued ?? (p.dataset_issued || undefined),
      metadata_modificada: p.metadata_modified?.slice(0, 10),
      ficha_dataset: `${PORTAL}/${p.name}`,
      recursos: (p.resources ?? []).map((x: any) => ({
        id: x.id,
        nombre: x.name,
        formato: (x.format || "").toUpperCase(),
        descripcion: trunc(x.description, 300),
        descarga: x.url,
        modificado: (x.last_modified ?? x.modified ?? x.created ?? "").slice(0, 10) || undefined,
        tamano_bytes: x.size ?? undefined,
      })),
    }, aviso);
  }, avisoCatalogo),
);

const filtroSchema = z.object({
  columna: z.string(),
  operador: z.enum(["igual", "distinto", "contiene", "mayor", "menor"]),
  valor: z.string().describe("Comparación sin distinguir mayúsculas. 'mayor'/'menor' comparan como número o, si no lo son, como texto (sirve para fechas ISO)"),
});

server.registerTool(
  "leer_recurso",
  {
    title: "Leer recurso",
    description:
      "Lee un recurso tabular (CSV, XLSX o ZIP con CSV adentro) y devuelve columnas y filas, con filtros opcionales. " +
      "Los CSV, también dentro de un ZIP, se leen en streaming sin bajarlos completos; los XLSX se bajan completos hasta max_mb. " +
      "Primero llamalo con pocas filas para ver las columnas; después filtrá. Con contar=true recorre el archivo (hasta max_mb) para contar coincidencias. " +
      "En un ZIP con varios archivos, la respuesta trae archivos_en_zip: elegí uno con 'archivo'. En un XLSX con varias hojas, trae hojas: elegí una con 'hoja'. " +
      "Para obtener información y no filas: 'agrupar_por' + 'medidas' calculan totales, promedios o conteos por grupo (devuelve 'grupos', ordenados por la primera medida), " +
      "y 'solo_ultimo_periodo' (columna de fecha o año) se queda con el período más reciente del archivo. Las dos opciones recorren el archivo completo, hasta max_mb. " +
      "No lee XLS antiguos, PDF ni JSON.",
    inputSchema: z.object({
          recurso_id: z.string().optional().describe("id del recurso (de ver_dataset). Preferido."),
          url: z.string().optional().describe("URL directa del archivo (solo dominios del Estado: *.gob.ar o *.gov.ar, como los portales de Neuquén, Mendoza o Río Negro)"),
          filas: z.number().int().min(1).max(200).default(15),
          columnas: z.array(z.string()).optional().describe("Columnas a devolver; por defecto todas"),
          filtros: z.array(filtroSchema).optional().describe("Se combinan con AND"),
          contar: z.boolean().default(false),
          archivo: z.string().optional().describe("Solo ZIP: nombre o parte del nombre del CSV a leer. Por defecto, el primero"),
          hoja: z.string().optional().describe("Solo XLSX: nombre de la hoja. Por defecto, la primera"),
          fila_encabezado: z
            .number()
            .int()
            .min(1)
            .max(1000)
            .optional()
            .describe("Solo XLSX: número de fila con los nombres de las columnas, si la planilla tiene títulos arriba. Por defecto, la primera fila con datos"),
          agrupar_por: z
            .array(z.string())
            .max(5)
            .optional()
            .describe("Columnas para agrupar, p. ej. ['letra'] o ['codigo_departamento_indec']. Con [] o sin indicar, y con 'medidas', calcula un total general"),
          medidas: z
            .array(
              z.object({
                operacion: z.enum(["suma", "promedio", "minimo", "maximo", "contar"]),
                columna: z.string().optional().describe("Columna numérica; no hace falta para 'contar'"),
              }),
            )
            .max(5)
            .optional()
            .describe("Qué calcular por grupo, p. ej. [{operacion:'suma', columna:'puestos'}]. Por defecto, contar filas"),
          orden: z.enum(["mayor", "menor", "grupo"]).default("mayor").describe("Orden de los grupos: por la primera medida (mayor o menor) o por el grupo"),
          solo_ultimo_periodo: z
            .string()
            .optional()
            .describe("Columna de fecha o año (p. ej. 'fecha' o 'anio'): usa solo las filas del período más reciente. Ideal para 'el último dato disponible'"),
          max_mb: z.number().min(1).max(limites.maxMb).default(limites.defaultMb),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ recurso_id, url, filas, columnas, filtros, contar, archivo, hoja, fila_encabezado, agrupar_por, medidas, orden, solo_ultimo_periodo, max_mb }) => {
    const sinColumna = (medidas ?? []).find((m) => m.operacion !== "contar" && !m.columna);
    if (sinColumna) throw new Error(`La medida '${sinColumna.operacion}' necesita una columna numérica, p. ej. {operacion:'${sinColumna.operacion}', columna:'puestos'}.`);
    const agrupar =
      agrupar_por?.length || medidas?.length
        ? { por: agrupar_por ?? [], medidas: medidas?.length ? medidas : [{ operacion: "contar" as const }], orden }
        : undefined;
    let target = url;
    let formato: string | undefined;
    let meta: Record<string, unknown> = {};
    if (recurso_id) {
      const { r: res } = await delCatalogo<any>("resource_show", { id: recurso_id }, (c) => c.recurso(recurso_id));
      const fmt: string = (res.format || "").toUpperCase();
      formato = fmt;
      if (["PDF", "JSON", "XML", "SHP", "KML", "GEOJSON", "API"].includes(fmt)) {
        throw new Error(`El recurso es ${formato}; se leen CSV, XLSX y ZIP con CSV adentro. Buscá otro recurso del mismo dataset en uno de esos formatos.`);
      }
      target = res.url;
      meta = { recurso: res.name, formato, ficha_dataset: res.package_id ? `${PORTAL}/${res.package_id}` : undefined };
    }
    if (!target) throw new Error("Indicá recurso_id o url.");
    const lectura = await leerArchivo({
      url: target,
      formato,
      archivo,
      hoja,
      filaEncabezado: fila_encabezado,
      filas,
      columnas,
      filtros,
      contar,
      agrupar,
      soloUltimo: solo_ultimo_periodo,
      maxBytes: max_mb * 1e6,
      timeoutMs: limites.csvTimeoutMs,
      remoto: limites.remoto,
    });
    // Con agrupación, las filas sueltas no aportan: se omiten para que la respuesta sea corta.
    const { filas: filasLeidas, ...resto } = lectura;
    return {
      ...meta,
      descarga: target,
      ...resto,
      ...(agrupar ? {} : { filas: filasLeidas }),
      ...(lectura.periodo ? frescura(lectura.periodo) : {}),
    };
  }),
);

// ---------- Series de tiempo ----------

server.registerTool(
  "buscar_series",
  {
    title: "Buscar series de tiempo",
    description:
      "Busca series de tiempo oficiales de Argentina en la API de Series de Tiempo: producción de petróleo y gas (total y por empresa), energía, minería, exportaciones e importaciones, IPC, tipo de cambio, EMAE, salarios, empleo, canastas básicas, entre otras. " +
      "Devuelve ids, no valores: los valores se traen con obtener_series. Cada resultado trae descripción, unidades, frecuencia, primera y última fecha con datos ('desde' y 'hasta'), dataset y fuente. " +
      "Orden: primero los indicadores clave (destacada: true), después las series vigentes y al final las marcadas 'desactualizada' (sin datos hace más de 18 meses) o 'discontinuada'. Revisar 'hasta' antes de elegir. " +
      "Si nada coincide, devuelve una lista vacía: probar con menos palabras o sinónimos. Para IPC, canastas, salarios, pobreza, EMAE y comercio exterior, datos_indec suele tener el último dato antes que esta API. Para archivos y tablas (no series) usar buscar_datasets; para traducir actividades o departamentos a códigos, buscar_codigos.",
    inputSchema: z.object({
          consulta: z.string().describe("Palabras clave en español, sin necesidad de tildes. p. ej. 'ipc nacional nivel general', 'tipo de cambio', 'canasta basica total', 'produccion petroleo neuquen'"),
          limite: z.number().int().min(1).max(50).default(10).describe("Cantidad máxima de series a devolver, de 1 a 50 (10 por defecto)"),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ consulta, limite }) => {
    // Pido de más y dejo las discontinuadas al final: la API las rankea primero con frecuencia.
    const idsClave = seriesClave(consulta);
    const [r, clave] = await Promise.all([
      fetchJson(buildUrl(`${SERIES}/search/`, { q: consulta, limit: Math.min(100, limite * 3) }), 40_000, 2, CACHE_SERIES),
      idsClave.length
        ? fetchJson(buildUrl(`${SERIES}/series/`, { ids: idsClave.join(","), metadata: "full", limit: 1 }), 30_000, 1, CACHE_SERIES).catch(() => null)
        : null,
    ]);
    // Los indicadores clave van primero, con sus datos actuales de la API; si esa consulta falla, queda solo la búsqueda.
    const destacadas = ((clave?.meta as any[] | undefined) ?? []).slice(1).map((m) => ({
      id: m.field.id,
      descripcion: m.field.description,
      unidades: m.field.units,
      frecuencia: m.field.frequency,
      desde: m.field.time_index_start,
      hasta: m.field.time_index_end,
      dataset: m.dataset?.title,
      fuente: m.dataset?.source,
      descarga_csv: descargaSeries({ ids: m.field.id }),
      destacada: true,
    }));
    const yaEstan = new Set(destacadas.map((d) => d.id));
    const isDisc = (s: any) => /discontinuada/i.test(s.dataset?.title ?? "");
    // Una serie sin datos en los últimos 18 meses probablemente dejó de actualizarse: va después de las vigentes.
    const isVieja = (s: any) => ((frescura(s.field?.time_index_end).meses_de_antiguedad as number | undefined) ?? 0) > 18;
    const peso = (s: any) => Number(isDisc(s)) * 2 + Number(isVieja(s));
    const sorted = [...(r.data as any[])]
      .filter((s) => !yaEstan.has(s.field.id))
      .sort((a, b) => peso(a) - peso(b))
      .slice(0, Math.max(0, limite - destacadas.length));
    return [...destacadas, ...sorted.map((s) => ({
      id: s.field.id,
      descripcion: s.field.description,
      unidades: s.field.units,
      frecuencia: s.field.frequency,
      desde: s.field.time_index_start,
      hasta: s.field.time_index_end,
      dataset: s.dataset?.title,
      fuente: s.dataset?.source,
      descarga_csv: descargaSeries({ ids: s.field.id }),
      discontinuada: isDisc(s) || undefined,
      desactualizada: (!isDisc(s) && isVieja(s)) || undefined,
    }))];
  }),
);

server.registerTool(
  "obtener_series",
  {
    title: "Obtener valores de series",
    description:
      "Trae los valores de una a diez series por id (ids que da buscar_series). Permite rango de fechas, últimos N valores, variaciones y cambio de frecuencia. " +
      "Devuelve 'datos' como filas [fecha, valor de cada serie en el orden de 'ids'], de la más antigua a la más reciente, más la ficha y la fuente de cada serie, la fecha del último dato y un link de descarga en CSV. " +
      "Las variaciones son proporciones (0.31 = 31 %). Sin 'ultimos' trae como máximo los 1000 valores más recientes y avisa si hay más. " +
      "Al agregar por año o trimestre, la API omite el período en curso: si pasa, la respuesta trae aviso_periodo_incompleto. " +
      "Para llevar montos en pesos a valores de hoy usar ajustar_por_inflacion; para buscar ids, buscar_series.",
    inputSchema: z.object({
          ids: z.array(z.string()).min(1).max(10).describe("De 1 a 10 ids de series (campo 'id' de buscar_series), p. ej. ['148.3_INIVELNAL_DICI_M_26']"),
          desde: z.string().optional().describe("YYYY-MM-DD"),
          hasta: z.string().optional().describe("YYYY-MM-DD"),
          ultimos: z.number().int().min(1).max(1000).optional().describe("Solo los últimos N valores"),
          representacion: z
            .enum(["value", "change", "percent_change", "percent_change_a_year_ago"])
            .default("value")
            .describe("value=nivel; percent_change=var. % vs período anterior; percent_change_a_year_ago=var. % interanual"),
          frecuencia: z.enum(["day", "week", "month", "quarter", "semester", "year"]).optional().describe("Agregar a una frecuencia menor"),
          agregacion: z
            .enum(["avg", "sum", "end_of_period", "min", "max"])
            .optional()
            .describe("Cómo agregar al cambiar de frecuencia: avg=promedio (por defecto de la API), sum=suma (para flujos como producción o ventas), end_of_period=último valor del período (para precios o stocks), min, max"),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ ids, desde, hasta, ultimos, representacion, frecuencia, agregacion }) => {
    // Las variaciones se calculan acá a partir del nivel: la API omite los últimos 12 meses
    // cuando se le pide percent_change_a_year_ago (verificado en dic-2026).
    const computed = representacion !== "value";
    const shiftYear = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
    const r = await fetchJson(
      buildUrl(`${SERIES}/series/`, {
        ids: ids.join(","),
        start_date: desde && computed ? shiftYear(desde) : desde,
        end_date: hasta,
        // Orden descendente + limit = los valores más recientes (la API no admite combinar last con limit).
        sort: "desc",
        limit: computed ? 1000 : (ultimos ?? 1000),
        collapse: frecuencia,
        collapse_aggregation: agregacion,
        format: "json",
        // "full" trae time_index_end: la fecha real del último dato, que la API oculta al agregar por un período incompleto.
        metadata: "full",
      }),
      40_000,
      2,
      CACHE_SERIES,
    );
    let datos = [...(r.data as (string | number | null)[][])].reverse();

    if (computed) {
      const byDate = new Map(datos.map((row) => [row[0] as string, row]));
      datos = datos.map((row, i) => {
        const ref = representacion === "percent_change_a_year_ago" ? byDate.get(shiftYear(row[0] as string)) : datos[i - 1];
        return [
          row[0],
          ...row.slice(1).map((v, j) => {
            const prev = ref?.[j + 1];
            if (typeof v !== "number" || typeof prev !== "number") return null;
            return representacion === "change" ? v - prev : prev === 0 ? null : v / prev - 1;
          }),
        ];
      });
      if (desde) datos = datos.filter((row) => (row[0] as string) >= desde);
      datos = datos.filter((row) => row.slice(1).some((v) => v !== null));
      if (ultimos) datos = datos.slice(-ultimos);
    }

    const metas = (r.meta as any[]).slice(1);
    const fichas = await Promise.all(metas.map((m) => fichaPorTitulo(m.dataset?.title)));
    const truncado = !ultimos && r.count > (r.data as unknown[]).length;
    // Al agregar (p. ej. por año), la API descarta el último período si está incompleto: 2025 no aparece aunque haya datos
    // hasta noviembre. Se avisa para que el modelo no tome el año anterior como el último dato.
    const finSerie = metas.map((m) => m.field?.time_index_end as string | undefined).filter(Boolean).sort().at(-1);
    const ultimaFila = datos.at(-1)?.[0] as string | undefined;
    const clavePeriodo = (d: string) => {
      const [y, m] = [Number(d.slice(0, 4)), Number(d.slice(5, 7))];
      const meses = { year: 12, semester: 6, quarter: 3, month: 1 }[frecuencia as string];
      return meses ? y * 12 + Math.floor((m - 1) / meses) * meses : d;
    };
    const periodoIncompleto =
      frecuencia && !hasta && finSerie && ultimaFila && clavePeriodo(finSerie) > clavePeriodo(ultimaFila) ? finSerie : undefined;
    return {
      ...(truncado && { aviso: `Se devolvieron los ${datos.length} valores más recientes de ${r.count}. Usá 'desde'/'hasta' o 'frecuencia' para acotar.` }),
      ...(computed && { nota: "Variación calculada por este servidor a partir de los valores de nivel (proporción: 0.31 = 31%)." }),
      ...(hasta ? { datos_hasta: ultimaFila } : frescura(finSerie ?? ultimaFila)),
      ...(periodoIncompleto && {
        aviso_periodo_incompleto: `La serie tiene datos hasta ${periodoIncompleto}, pero la API no incluye ese período al agregar por '${frecuencia}' porque está incompleto. Para usarlo, pedí la serie en su frecuencia original desde el inicio del período, sumá o promediá esos valores y aclará que es un período parcial (por ejemplo, enero a noviembre). Para comparar con años completos, usá promedios mensuales o el mismo tramo de meses.`,
      }),
      series: metas.map((m, i) => ({
        id: ids[i],
        descripcion: m.field?.description,
        unidades: m.field?.units,
        dataset: m.dataset?.title,
        fuente: m.dataset?.source,
        ficha_dataset: fichas[i],
      })),
      descarga_csv: descargaSeries({
        ids: ids.join(","),
        start_date: desde,
        end_date: hasta,
        ...(ultimos && !computed ? { last: ultimos } : {}),
        collapse: frecuencia,
        collapse_aggregation: agregacion,
      }),
      frecuencia: r.meta?.[0]?.frequency,
      representacion,
      columnas: ["fecha", ...ids],
      datos,
      total_disponible: r.count,
    };
  }),
);

// ---------- INDEC: Catálogo API-INDEC ----------

server.registerTool(
  "datos_indec",
  {
    title: "Datos del INDEC",
    description:
      "Consulta el Catálogo API-INDEC, la API oficial del INDEC: IPC por región y rubro, canastas básicas (CBA y CBT), canasta de crianza, salarios, pobreza e indigencia y mercado de trabajo (EPH), EMAE, producción industrial y minera, costo de la construcción, precios mayoristas, comercio exterior por país y proyecciones de población. " +
      "Suele tener el último dato antes que la API de Series de Tiempo: para esos indicadores, preferir esta herramienta cuando importa el dato más reciente. " +
      "Tres acciones: 'listar' (tablas disponibles), 'describir' (columnas, clave y los valores que toma cada columna en el período más reciente, para armar filtros) y 'consultar' (filas con filtros). " +
      "Flujo habitual: describir la tabla, después consultar con filtros y ultimo_periodo=true. Cada respuesta trae la cita que exige la licencia (CC BY-SA 4.0); al usar los datos, citarla. " +
      "Los valores pueden traer signos convencionales del INDEC (provisorio, estimado…): la respuesta los explica. Para series largas de otros organismos, usar buscar_series y obtener_series.",
    inputSchema: z.object({
      accion: z.enum(["listar", "describir", "consultar"]).default("consultar").describe("listar: tablas disponibles; describir: columnas y valores de una tabla; consultar: filas"),
      tabla: z.string().optional().describe("id de la tabla (de 'listar'), p. ej. 'ipc_nacional' o 'valorizacion_canastas_cba_cbt'. Obligatoria para describir y consultar"),
      filtros: z
        .array(
          z.object({
            columna: z.string().describe("Nombre exacto de la columna (de 'describir')"),
            operador: z
              .enum(["igual", "distinto", "mayor", "mayor_o_igual", "menor", "menor_o_igual", "contiene", "en"])
              .describe("'contiene' no distingue mayúsculas; 'en' recibe una lista de valores"),
            valor: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]).describe("Valor a comparar; con 'en', una lista"),
          }),
        )
        .max(10)
        .optional()
        .describe("Se combinan con Y. Los períodos se comparan como texto en el formato de la tabla (p. ej. '202611', '20261S' o '20263T')"),
      columnas: z.array(z.string()).max(30).optional().describe("Columnas a devolver; por defecto, todas"),
      orden: z.string().optional().describe("Orden en sintaxis 'columna.desc,otra.asc'. Por defecto, la clave de la tabla"),
      limite: z.number().int().min(1).max(1000).default(100).describe("Filas a devolver, de 1 a 1000 (100 por defecto). La respuesta informa el total"),
      desde_fila: z.number().int().min(0).optional().describe("Para paginar: cuántas filas saltear"),
      ultimo_periodo: z.boolean().default(false).describe("true: solo el período más reciente que cumple los filtros (lo busca la herramienta)"),
    }),
    annotations: READ_ONLY,
  },
  safe(async ({ accion, tabla, filtros, columnas, orden, limite, desde_fila, ultimo_periodo }) => {
    if (accion === "listar") {
      const tablas = await catalogoIndec();
      return {
        tablas: tablas.map((t) => ({ id: t.id, titulo: t.titulo, descripcion: trunc(t.descripcion, 300), columna_de_periodo: t.columnaPeriodo })),
        cita: CITA_INDEC,
      };
    }
    if (!tabla) throw new Error("Falta 'tabla'. Usá accion='listar' para ver las tablas del INDEC.");
    if (accion === "describir") return describirIndec(tabla);
    return consultarIndec(tabla, { filtros, columnas, orden, limite, desde_fila, ultimo_periodo });
  }),
);

// ---------- Inteligencia: códigos e inflación ----------

server.registerTool(
  "buscar_codigos",
  {
    title: "Buscar códigos de actividad o departamento",
    description:
      "Traduce entre palabras y los códigos que usan los datos de empleo, salarios y establecimientos (CEP XXI). " +
      "tipo='actividad': busca en el nomenclador de actividades de AFIP (CLAE a 6, 3 y 2 dígitos, y letra de sector) por palabras como 'panadería' o 'informática', o por código. " +
      "tipo='departamento': busca departamentos/partidos y devuelve el codigo_departamento_indec de esos archivos y el id de Georef. " +
      "Usalo antes de filtrar o agrupar un archivo del CEP XXI, y para mostrar nombres en lugar de códigos.",
    inputSchema: z.object({
          tipo: z.enum(["actividad", "departamento"]),
          buscar: z.string().min(1).describe("Palabras o código, p. ej. 'panaderia', '1071', 'G', 'general san martin'"),
          provincia: z.string().optional().describe("Solo departamentos: acota a una provincia (nombre)"),
          max: z.number().int().min(1).max(100).default(15),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ tipo, buscar, provincia, max }) => {
    const filas = await cargarDiccionario(tipo, limites.remoto);
    const q = fold(buscar);
    const palabras = q.split(/\s+/).filter(Boolean);
    const esCodigo = /^[a-z]$|^\d+$/.test(q);
    const codigos = tipo === "actividad" ? ["clae6", "clae3", "clae2", "letra"] : ["codigo_departamento_indec"];
    const prov = provincia ? fold(provincia) : undefined;
    const coinciden = filas.filter((f) => {
      if (prov && !fold(f.nombre_provincia_indec ?? "").includes(prov)) return false;
      if (esCodigo) return codigos.some((c) => fold(f[c] ?? "") === q || fold(f[c] ?? "").replace(/^0+/, "") === q.replace(/^0+/, ""));
      const texto = fold(Object.values(f).join(" "));
      return palabras.every((p) => texto.includes(p));
    });
    if (!coinciden.length) {
      throw new Error(
        tipo === "actividad"
          ? `No encontré actividades con '${buscar}'. El nomenclador usa términos formales: probá con otra palabra (p. ej. 'informática' en vez de 'software', 'comidas' en vez de 'restaurante') o con una sola palabra.`
          : `No encontré el departamento '${buscar}'. Si es una ciudad, buscá su departamento con georef_normalizar (tipo 'localidad' o 'municipio') y usá ese nombre.`,
      );
    }
    const resultados =
      tipo === "actividad"
        ? coinciden.map((f) => ({
            clae6: f.clae6,
            actividad: f.clae6_desc,
            clae3: f.clae3,
            grupo: f.clae3_desc,
            clae2: f.clae2,
            rama: f.clae2_desc,
            letra: f.letra,
            sector: f.letra_desc,
          }))
        : coinciden.map((f) => ({
            codigo_departamento_indec: f.codigo_departamento_indec,
            departamento: f.nombre_departamento_indec,
            provincia: f.nombre_provincia_indec,
            id_provincia_indec: f.id_provincia_indec,
            id_georef: f.codigo_departamento_indec === "2000" ? undefined : f.codigo_departamento_indec.padStart(5, "0"),
          }));
    return {
      total: resultados.length,
      resultados: resultados.slice(0, max),
      fuente: "CEP XXI, Secretaría de Industria y Comercio (diccionarios de sus datasets en datos.gob.ar)",
      ficha_dataset:
        tipo === "actividad"
          ? `${PORTAL}/puestos-de-trabajo-asalariados-registrados-por-provincia-y-sector-de-actividad`
          : `${PORTAL}/salarios-por-departamento-partido-y-sector-de-actividad`,
      descarga: DICCIONARIOS[tipo],
      nota:
        tipo === "actividad"
          ? "En los archivos del CEP XXI, 'letra' es el sector (p. ej. G = comercio) y 'clae2' la rama. Los códigos de 6 dígitos solo están en los datos de establecimientos."
          : "En los archivos del CEP XXI el código va sin cero inicial (6007) y CABA usa el código ficticio 2000, sin desagregar por comuna. Georef usa 5 dígitos (06007).",
    };
  }),
);

server.registerTool(
  "perfil_lugar",
  {
    title: "Perfil de un lugar y un rubro",
    description:
      "Reúne en una sola respuesta lo que se sabe de una ciudad, departamento o provincia de Argentina y, si se indica un rubro, de ese rubro en ese lugar: " +
      "cuántos competidores hay y cuántos habitantes por cada uno (comparado con la provincia y el país), empleo registrado, salario mediano actualizado por inflación y tendencia nacional. " +
      "Usalo primero para preguntas como '¿cómo está Villa María para abrir una panadería?', '¿cuántas veterinarias hay en Rosario?', '¿cuánto se paga en gastronomía en Bariloche?' o '¿de qué vive Rafaela?' (sin rubro: principales actividades y especialización). " +
      "Entiende nombres comunes de rubros ('gimnasio', 'software'); si el rubro que interpretó no es el correcto, repetir con codigos_clae (de buscar_codigos). " +
      "Para comparar lugares, llamarlo una vez por lugar. Para petróleo, minería o energía usar panorama_sector.",
    inputSchema: z.object({
      lugar: z.string().min(2).max(120).describe("Ciudad, departamento, partido o provincia, p. ej. 'Villa María', 'La Matanza', 'Villa María, Córdoba'"),
      rubro: z.string().max(120).optional().describe("Negocio o actividad en palabras comunes, p. ej. 'panadería', 'estudio contable'. Sin rubro, perfil general del lugar"),
      provincia: z.string().max(60).optional().describe("Provincia, si el nombre del lugar se repite, p. ej. 'Córdoba'"),
      nivel: z.enum(["departamento", "provincia"]).optional().describe("Solo si el nombre es ciudad y provincia a la vez: 'departamento' toma la ciudad (Mendoza, Salta, Neuquén…)"),
      codigos_clae: z.array(z.string().regex(/^\d{5,6}$/)).max(30).optional().describe("Códigos CLAE de 6 dígitos, para fijar el rubro exacto en lugar de 'rubro'"),
    }),
    annotations: READ_ONLY,
  },
  safe(
    async (pedido) => {
      const [actividades, departamentos] = await Promise.all([cargarDiccionario("actividad", limites.remoto), cargarDiccionario("departamento", limites.remoto)]);
      return perfilLugar(pedido, {
        actividades: actividades as unknown as Actividad[],
        departamentos: departamentos.map((d) => ({ codigo: Number(d.codigo_departamento_indec), nombre: d.nombre_departamento_indec, provincia: d.nombre_provincia_indec })),
      });
    },
    undefined,
    okCompacto,
  ),
);

server.registerTool(
  "ajustar_por_inflacion",
  {
    title: "Ajustar montos por inflación",
    description:
      "Lleva montos en pesos de distintas fechas a pesos de una misma fecha, con el IPC nacional del INDEC (desde diciembre de 2016). " +
      "Usalo siempre antes de comparar salarios, precios o facturación de fechas distintas. " +
      "Las fechas pueden ser mes ('2023-11' o '2023-11-01') o año ('2022', que usa el IPC promedio de ese año).",
    inputSchema: z.object({
          valores: z
            .array(z.object({ fecha: z.string().describe("YYYY-MM, YYYY-MM-DD o YYYY"), valor: z.number() }))
            .min(1)
            .max(200),
          a_fecha: z.string().optional().describe("Fecha de los pesos de destino (YYYY-MM). Por defecto, el último IPC publicado"),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ valores, a_fecha }) => {
    const r = await fetchJson(
      buildUrl(`${SERIES}/series/`, { ids: SERIE_IPC, limit: 1000, format: "json", metadata: "none" }),
      40_000,
      2,
      CACHE_SERIES,
    );
    const ipc = new Map<string, number>();
    for (const [fecha, v] of r.data as [string, number | null][]) if (typeof v === "number") ipc.set(fecha.slice(0, 7), v);
    const meses = [...ipc.keys()].sort();
    const [primero, ultimo] = [meses[0], meses.at(-1)!];
    const promedioAnual = (anio: string) => {
      const vals = meses.filter((m) => m.startsWith(anio + "-")).map((m) => ipc.get(m)!);
      return vals.length === 12 ? vals.reduce((a, b) => a + b, 0) / 12 : undefined;
    };
    const indice = (fecha: string): { valor?: number; nota?: string } => {
      const t = fecha.trim();
      if (/^\d{4}$/.test(t)) {
        const v = promedioAnual(t);
        return v ? { valor: v } : { nota: `No hay IPC de los 12 meses de ${t} (la serie va de ${primero} a ${ultimo}).` };
      }
      const mes = t.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(mes)) return { nota: `Fecha no válida: '${fecha}'. Usá YYYY-MM o YYYY.` };
      if (mes < primero) return { nota: `El IPC nacional empieza en ${primero}; no se puede ajustar ${mes}.` };
      if (mes > ultimo) return { valor: ipc.get(ultimo), nota: `Todavía no hay IPC de ${mes}: se usó el último publicado (${ultimo}).` };
      return { valor: ipc.get(mes) };
    };
    const destinoFecha = a_fecha ? a_fecha.slice(0, 7) : ultimo;
    const destino = indice(destinoFecha);
    if (destino.valor === undefined) throw new Error(destino.nota ?? "No se pudo determinar el IPC de destino.");
    const resultados = valores.map(({ fecha, valor }) => {
      const origen = indice(fecha);
      if (origen.valor === undefined) return { fecha, valor_original: valor, valor_ajustado: null, nota: origen.nota };
      const factor = destino.valor! / origen.valor;
      return {
        fecha,
        valor_original: valor,
        valor_ajustado: Math.round(valor * factor * 100) / 100,
        factor: Math.round(factor * 10000) / 10000,
        ...(origen.nota && { nota: origen.nota }),
      };
    });
    return {
      pesos_de: destinoFecha,
      ...(destino.nota && { nota_destino: destino.nota }),
      resultados,
      metodo: "valor_ajustado = valor_original × IPC(destino) / IPC(fecha). Para un año completo se usa el IPC promedio de sus 12 meses.",
      fuente: `INDEC, Índice de Precios al Consumidor nacional, nivel general (serie ${SERIE_IPC}, API de Series de Tiempo)`,
      ficha_dataset: await fichaPorTitulo("Índice de Precios al Consumidor Nacional (IPC). Base diciembre 2016."),
      descarga_csv: descargaSeries({ ids: SERIE_IPC }),
      ipc_disponible: { desde: primero, hasta: ultimo },
    };
  }),
);

// ---------- Georef ----------

server.registerTool(
  "georef_ubicar",
  {
    title: "Ubicar coordenadas",
    description:
      "Dadas unas coordenadas, devuelve la provincia, el departamento y el municipio donde caen, con sus ids oficiales (API Georef). " +
      "Fuera de Argentina, o en el mar, esos campos vuelven con id y nombre en null. " +
      "Para el camino inverso (de un nombre o una dirección a su forma oficial y coordenadas) usar georef_normalizar.",
    inputSchema: z.object({
      lat: z.number().min(-90).max(90).describe("Latitud en grados decimales (WGS84). En Argentina es negativa, p. ej. -38.95"),
      lon: z.number().min(-180).max(180).describe("Longitud en grados decimales (WGS84). En Argentina es negativa, p. ej. -68.06"),
    }),
    annotations: READ_ONLY,
  },
  safe(async ({ lat, lon }) => {
    const r = await fetchJson(buildUrl(`${GEOREF}/ubicacion`, { lat, lon }), 30_000, 1, CACHE_GEOREF);
    return r.ubicacion;
  }),
);

const GEOREF_TIPOS = {
  provincia: ["provincias", "nombre"],
  departamento: ["departamentos", "nombre"],
  municipio: ["municipios", "nombre"],
  localidad: ["localidades", "nombre"],
  calle: ["calles", "nombre"],
  direccion: ["direcciones", "direccion"],
} as const;

server.registerTool(
  "georef_normalizar",
  {
    title: "Normalizar lugar",
    description:
      "Normaliza nombres de provincias, departamentos, municipios, localidades, calles o direcciones a su forma oficial, con id y centroide (API Georef). " +
      "Sirve para cruzar datasets que escriben los lugares distinto y para obtener los ids que usan otros datos oficiales. " +
      "Devuelve 'total' (cuántos lugares coinciden) y 'resultados' (los primeros, ordenados por parecido). Un nombre repetido en varias provincias, como 'San Martín', trae varios resultados: acotar con 'provincia'. " +
      "Si nada coincide, total es 0. Para el camino inverso (de coordenadas a provincia y municipio) usar georef_ubicar.",
    inputSchema: z.object({
          tipo: z
            .enum(["provincia", "departamento", "municipio", "localidad", "calle", "direccion"])
            .describe("Qué tipo de lugar es. 'direccion' espera calle y altura; 'calle', solo el nombre de la calle"),
          nombre: z.string().describe("Nombre o dirección tal como aparece en los datos, con o sin tildes. p. ej. 'cordoba', 'la matanza', 'Av. Corrientes 1500'"),
          provincia: z.string().optional().describe("Acota la búsqueda a una provincia (nombre o id oficial, p. ej. 'Neuquén' o '58')"),
          max: z.number().int().min(1).max(50).default(5).describe("Cantidad máxima de resultados, de 1 a 50 (5 por defecto). 'total' informa cuántos hay en realidad"),
        }),
    annotations: READ_ONLY,
  },
  safe(async ({ tipo, nombre, provincia, max }) => {
    const [endpoint, param] = GEOREF_TIPOS[tipo];
    const r = await fetchJson(buildUrl(`${GEOREF}/${endpoint}`, { [param]: nombre, provincia, max, aplanar: true }), 30_000, 1, CACHE_GEOREF);
    return { total: r.total, resultados: r[endpoint] };
  }),
);

registrarGuias(server);

return server;
}
