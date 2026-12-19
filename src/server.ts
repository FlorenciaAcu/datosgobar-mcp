import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { buildUrl, fetchJson } from "./http.js";
import { leerArchivo } from "./archivos.js";

const CKAN = "https://datos.gob.ar/api/3/action";
const SERIES = "https://apis.datos.gob.ar/series/api";
const GEOREF = "https://apis.datos.gob.ar/georef/api";
const PORTAL = "https://datos.gob.ar/dataset";

const trunc = (s: unknown, n: number) => {
  const t = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return t.length > n ? t.slice(0, n) + "…" : t;
};

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

/** Envuelve cada handler para que los errores lleguen al modelo como texto legible, no como excepción.
 *  Con `aviso`, se agrega como un texto aparte a la respuesta (y al error). */
function safe<A>(fn: (args: A) => Promise<unknown>, aviso?: string) {
  return async (args: A) => {
    const res: { isError?: boolean; content: { type: "text"; text: string }[] } = await fn(args).then(ok, fail);
    if (aviso) res.content.push({ type: "text", text: aviso });
    return res;
  };
}

/** datos.gob.ar decide qué versión del portal servir según el país de quien hace la consulta original, aunque el pedido
 *  pase por el servidor del conector: desde Argentina responde el portal actual; desde otros países, el anterior, más
 *  lento y con un catálogo distinto (verificado el 19/12/2026). Las APIs de series y Georef no tienen esta diferencia. */
const AVISO_FUERA_DE_ARGENTINA =
  "Aviso: esta consulta llega desde fuera de Argentina (por ejemplo, desde los servidores de un asistente web) y datos.gob.ar responde a esas consultas con la versión anterior de su portal. El catálogo puede estar desactualizado y tardar más. Las series de tiempo y Georef no se ven afectadas. Si el dato es importante, conviene confirmarlo en https://datos.gob.ar o usar el conector desde una app que corra en una computadora en Argentina (Claude Code, Codex o Cursor).";

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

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
const server = new McpServer(
  { name: "datosgobar", version: "0.1.0" },
  {
    instructions: [
      "Acceso al portal de datos abiertos del Estado argentino (datos.gob.ar) y a sus APIs.",
      "Flujo típico para datasets: buscar_datasets → ver_dataset (elegir un recurso CSV, XLSX o ZIP; si hay CSV, preferirlo) → leer_recurso (con filtros para no traer de más).",
      "Para indicadores económicos y sociales en el tiempo (IPC, tipo de cambio, actividad, empleo) usar buscar_series → obtener_series: es más rápido y limpio que leer CSV.",
      "Para lugares usar georef_normalizar (nombres → ids y centroides) y georef_ubicar (coordenadas → provincia/departamento/municipio).",
      "La fecha de modificación de un dataset es la de su metadata, no garantiza que los datos estén actualizados: revisar la cobertura temporal real antes de concluir.",
      "Citar siempre el dataset y el organismo fuente en las respuestas.",
      ...(fueraDeArgentina ? [AVISO_FUERA_DE_ARGENTINA + " Si una respuesta usa el catálogo, mencionarlo al usuario."] : []),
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
    inputSchema: { tipo: z.enum(["temas", "organismos"]).default("temas") },
    annotations: READ_ONLY,
  },
  safe(async ({ tipo }) => {
    const action = tipo === "temas" ? "group_list" : "organization_list";
    const r = await fetchJson(buildUrl(`${CKAN}/${action}`, { all_fields: true, limit: 1000 }));
    return (r.result as any[])
      .map((g) => ({ nombre: g.name, titulo: g.display_name ?? g.title, datasets: g.package_count }))
      .sort((a, b) => (b.datasets ?? 0) - (a.datasets ?? 0));
  }, avisoCatalogo),
);

server.registerTool(
  "buscar_datasets",
  {
    title: "Buscar datasets",
    description:
      "Busca datasets en datos.gob.ar por texto libre, con filtros opcionales por tema u organismo (usar el 'nombre' que devuelve listar_catalogo).",
    inputSchema: {
      consulta: z.string().default("").describe("Texto a buscar, p. ej. 'precios combustibles' o 'establecimientos de salud'"),
      tema: z.string().optional().describe("Nombre del grupo/tema, p. ej. 'salud' o 'energia'"),
      organismo: z.string().optional().describe("Nombre del organismo publicador"),
      formato: z.string().optional().describe("Formato de recurso, p. ej. 'CSV'"),
      orden: z.enum(["relevancia", "recientes"]).default("relevancia"),
      limite: z.number().int().min(1).max(50).default(10),
      pagina: z.number().int().min(1).default(1),
    },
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
    const r = await fetchJson(
      buildUrl(`${CKAN}/package_search`, {
        q: consulta,
        fq,
        rows: limite,
        start: (pagina - 1) * limite,
        sort: orden === "recientes" ? "metadata_modified desc" : "score desc, metadata_modified desc",
      }),
    );
    return {
      total: r.result.count,
      pagina,
      resultados: (r.result.results as any[]).map((p) => ({
        id: p.name,
        titulo: p.title,
        organismo: p.organization?.title,
        temas: (p.groups ?? []).map((g: any) => g.display_name),
        descripcion: trunc(p.notes, 240),
        formatos: [...new Set((p.resources ?? []).map((x: any) => (x.format || "?").toUpperCase()))],
        recursos: (p.resources ?? []).length,
        metadata_modificada: p.metadata_modified?.slice(0, 10),
        url: `${PORTAL}/${p.name}`,
      })),
    };
  }, avisoCatalogo),
);

server.registerTool(
  "ver_dataset",
  {
    title: "Ver dataset",
    description:
      "Devuelve el detalle de un dataset: descripción, organismo, licencia, periodicidad, cobertura temporal y la lista de recursos (archivos) con su id, formato y URL.",
    inputSchema: { id: z.string().describe("id o nombre del dataset (campo 'id' de buscar_datasets)") },
    annotations: READ_ONLY,
  },
  safe(async ({ id }) => {
    const r = await fetchJson(buildUrl(`${CKAN}/package_show`, { id })).catch((e) => {
      throw new Error(`No encontré el dataset '${id}'. Usá buscar_datasets para obtener el id exacto. (${e.message})`);
    });
    const p = r.result;
    const extras = Object.fromEntries((p.extras ?? []).map((e: any) => [e.key, e.value]));
    return {
      id: p.name,
      titulo: p.title,
      descripcion: trunc(p.notes, 1500),
      organismo: p.organization?.title,
      fuente: p.source ?? extras.source,
      temas: (p.groups ?? []).map((g: any) => g.display_name),
      licencia: p.license_title,
      periodicidad: p.accrualPeriodicity ?? extras.accrualPeriodicity,
      cobertura_temporal: p.temporal ?? extras.temporal,
      emitido: p.issued ?? extras.issued,
      metadata_modificada: p.metadata_modified?.slice(0, 10),
      url: `${PORTAL}/${p.name}`,
      recursos: (p.resources ?? []).map((x: any) => ({
        id: x.id,
        nombre: x.name,
        formato: (x.format || "").toUpperCase(),
        descripcion: trunc(x.description, 300),
        url: x.url,
        modificado: (x.last_modified ?? x.modified ?? x.created ?? "").slice(0, 10) || undefined,
        tamano_bytes: x.size ?? undefined,
      })),
    };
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
      "No lee XLS antiguos, PDF ni JSON.",
    inputSchema: {
      recurso_id: z.string().optional().describe("id del recurso (de ver_dataset). Preferido."),
      url: z.string().optional().describe("URL directa del archivo (solo dominios *.gob.ar)"),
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
      max_mb: z.number().min(1).max(limites.maxMb).default(limites.defaultMb),
    },
    annotations: READ_ONLY,
  },
  safe(async ({ recurso_id, url, filas, columnas, filtros, contar, archivo, hoja, fila_encabezado, max_mb }) => {
    let target = url;
    let formato: string | undefined;
    let meta: Record<string, unknown> = {};
    if (recurso_id) {
      const r = await fetchJson(buildUrl(`${CKAN}/resource_show`, { id: recurso_id }));
      const res = r.result;
      const fmt: string = (res.format || "").toUpperCase();
      formato = fmt;
      if (["PDF", "JSON", "XML", "SHP", "KML", "GEOJSON", "API"].includes(fmt)) {
        throw new Error(`El recurso es ${formato}; se leen CSV, XLSX y ZIP con CSV adentro. Buscá otro recurso del mismo dataset en uno de esos formatos.`);
      }
      target = res.url;
      meta = { recurso: res.name, formato, url: res.url };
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
      maxBytes: max_mb * 1e6,
      timeoutMs: limites.csvTimeoutMs,
      remoto: limites.remoto,
    });
    return { ...meta, ...lectura };
  }),
);

// ---------- Series de tiempo ----------

server.registerTool(
  "buscar_series",
  {
    title: "Buscar series de tiempo",
    description:
      "Busca series de tiempo oficiales (IPC, tipo de cambio, EMAE, salarios, empleo, comercio exterior, etc.) en la API de Series de Tiempo. Devuelve ids para obtener_series.",
    inputSchema: {
      consulta: z.string().describe("p. ej. 'ipc nacional nivel general' o 'tipo de cambio'"),
      limite: z.number().int().min(1).max(50).default(10),
    },
    annotations: READ_ONLY,
  },
  safe(async ({ consulta, limite }) => {
    // Pido de más y dejo las discontinuadas al final: la API las rankea primero con frecuencia.
    const r = await fetchJson(buildUrl(`${SERIES}/search/`, { q: consulta, limit: Math.min(100, limite * 3) }), 40_000, 2);
    const isDisc = (s: any) => /discontinuada/i.test(s.dataset?.title ?? "");
    const sorted = [...(r.data as any[])].sort((a, b) => Number(isDisc(a)) - Number(isDisc(b))).slice(0, limite);
    return sorted.map((s) => ({
      id: s.field.id,
      descripcion: s.field.description,
      unidades: s.field.units,
      frecuencia: s.field.frequency,
      desde: s.field.time_index_start,
      hasta: s.field.time_index_end,
      dataset: s.dataset?.title,
      fuente: s.dataset?.source,
      discontinuada: isDisc(s) || undefined,
    }));
  }),
);

server.registerTool(
  "obtener_series",
  {
    title: "Obtener valores de series",
    description:
      "Trae valores de una o más series por id. Permite rango de fechas, últimos N valores, variaciones y cambio de frecuencia.",
    inputSchema: {
      ids: z.array(z.string()).min(1).max(10),
      desde: z.string().optional().describe("YYYY-MM-DD"),
      hasta: z.string().optional().describe("YYYY-MM-DD"),
      ultimos: z.number().int().min(1).max(1000).optional().describe("Solo los últimos N valores"),
      representacion: z
        .enum(["value", "change", "percent_change", "percent_change_a_year_ago"])
        .default("value")
        .describe("value=nivel; percent_change=var. % vs período anterior; percent_change_a_year_ago=var. % interanual"),
      frecuencia: z.enum(["day", "week", "month", "quarter", "semester", "year"]).optional().describe("Agregar a una frecuencia menor"),
      agregacion: z.enum(["avg", "sum", "end_of_period", "min", "max"]).optional(),
    },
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
        metadata: "simple",
      }),
      40_000,
      2,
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
    const truncado = !ultimos && r.count > (r.data as unknown[]).length;
    return {
      ...(truncado && { aviso: `Se devolvieron los ${datos.length} valores más recientes de ${r.count}. Usá 'desde'/'hasta' o 'frecuencia' para acotar.` }),
      ...(computed && { nota: "Variación calculada por este servidor a partir de los valores de nivel (proporción: 0.31 = 31%)." }),
      datos_hasta: datos.at(-1)?.[0],
      series: metas.map((m, i) => ({
        id: ids[i],
        descripcion: m.field?.description,
        unidades: m.field?.units,
        dataset: m.dataset?.title,
        fuente: m.dataset?.source,
      })),
      frecuencia: r.meta?.[0]?.frequency,
      representacion,
      columnas: ["fecha", ...ids],
      datos,
      total_disponible: r.count,
    };
  }),
);

// ---------- Georef ----------

server.registerTool(
  "georef_ubicar",
  {
    title: "Ubicar coordenadas",
    description: "Dadas coordenadas, devuelve provincia, departamento y municipio (con sus ids oficiales).",
    inputSchema: { lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) },
    annotations: READ_ONLY,
  },
  safe(async ({ lat, lon }) => {
    const r = await fetchJson(buildUrl(`${GEOREF}/ubicacion`, { lat, lon }));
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
      "Normaliza nombres de provincias, departamentos, municipios, localidades, calles o direcciones a su forma oficial, con id y centroide. Útil para cruzar datasets que escriben los lugares distinto.",
    inputSchema: {
      tipo: z.enum(["provincia", "departamento", "municipio", "localidad", "calle", "direccion"]),
      nombre: z.string().describe("p. ej. 'cordoba', 'la matanza', 'Av. Corrientes 1500'"),
      provincia: z.string().optional().describe("Acota la búsqueda a una provincia (nombre o id)"),
      max: z.number().int().min(1).max(50).default(5),
    },
    annotations: READ_ONLY,
  },
  safe(async ({ tipo, nombre, provincia, max }) => {
    const [endpoint, param] = GEOREF_TIPOS[tipo];
    const r = await fetchJson(buildUrl(`${GEOREF}/${endpoint}`, { [param]: nombre, provincia, max, aplanar: true }));
    return { total: r.total, resultados: r[endpoint] };
  }),
);

return server;
}
