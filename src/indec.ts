// Catálogo API-INDEC (https://api.indec.gob.ar): los datos del INDEC directo de la fuente, al día antes que la API de
// Series de Tiempo de datos.gob.ar (en dic-2026, IPC a noviembre contra octubre; canastas por región a noviembre contra
// diciembre del año anterior).
//
// - La descripción de las tablas (GET /v1/, OpenAPI) es pública: listar y describir funcionan sin token.
// - Los datos piden un token personal (JWT) en INDEC_API_TOKEN. En la versión publicada es un secreto de Cloudflare;
//   en la local, cada persona usa el suyo. El token nunca va en respuestas, errores ni links.
// - Licencia CC BY-SA 4.0. Los términos piden citar el Catálogo API-INDEC y no usar la identidad del INDEC ni sugerir
//   que el conector es oficial.
import { conCache } from "./cache.js";
import { ApiError, USER_AGENT } from "./http.js";

const BASE = "https://api.indec.gob.ar/v1";
const MAX_FILAS = 1000; // tope de la API por pedido

export const CITA_INDEC =
  "Fuente: elaboración propia con base en datos del Catálogo API-INDEC, disponible en api.indec.gob.ar. Licencia CC BY-SA 4.0. Conector no oficial: no está afiliado al INDEC.";

/** Signos convencionales del INDEC (de la documentación de la API), para leer valor_null y observaciones. */
export const SIGNOS_INDEC: Record<string, string> = {
  "*": "Dato provisorio",
  "**": "Dato preliminar",
  e: "Dato estimado por extrapolación o proyección",
  i: "Dato estimado por imputación",
  u: "Dato de calidad inferior al estándar",
  "-": "Cero absoluto",
  ".": "Dato no registrado",
  "...": "Dato no disponible a la fecha de presentación de los resultados",
  "///": "Dato que no corresponde presentar",
  s: "Dato confidencial por secreto estadístico",
};

export interface ColumnaIndec {
  nombre: string;
  tipo: string;
  descripcion: string;
}

export interface TablaIndec {
  id: string;
  titulo: string;
  descripcion: string;
  columnas: ColumnaIndec[];
  /** Clave completa de la tabla: ordenar por ella da una paginación estable. */
  clave: string[];
  /** Columna con el período del dato (periodo, Periodo o fecha), si la tabla tiene una. */
  columnaPeriodo?: string;
}

/** Lee el catálogo desde la descripción OpenAPI de la API (pública). Se guarda 6 horas. */
export async function catalogoIndec(): Promise<TablaIndec[]> {
  const texto = await conCache("indec|catalogo", 6 * 3600, async () => {
    const res = await fetch(`${BASE}/`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new ApiError(`El Catálogo API-INDEC respondió ${res.status}. Probá de nuevo en un momento.`);
    const spec = (await res.json()) as any;
    const tablas: TablaIndec[] = Object.entries(spec.paths ?? {}).map(([ruta, op]: [string, any]) => {
      const id = ruta.replace(/^\//, "");
      const props = spec.components?.schemas?.[id]?.properties ?? {};
      const columnas = Object.entries(props).map(([nombre, p]: [string, any]) => ({
        nombre,
        tipo: String(p.type ?? ""),
        descripcion: String(p.description ?? "").replace(/\s+/g, " ").trim(),
      }));
      const desc = String(op.get?.description ?? "");
      const clave = (/order=([^&`\s]+)/.exec(desc)?.[1] ?? "").split(",").filter(Boolean);
      const nombres = columnas.map((c) => c.nombre);
      return {
        id,
        titulo: String(op.get?.summary ?? id),
        // El primer párrafo: el resto son ejemplos de uso de la API y links a la metodología.
        descripcion: desc.split(/\n\s*\n|\nPara más información|\n###/)[0].replace(/\s+/g, " ").trim(),
        columnas,
        clave,
        columnaPeriodo: ["periodo", "Periodo", "fecha"].find((c) => nombres.includes(c)),
      };
    });
    if (!tablas.length) throw new ApiError("El Catálogo API-INDEC no informó tablas. Probá de nuevo en un momento.");
    return JSON.stringify(tablas);
  });
  return JSON.parse(texto) as TablaIndec[];
}

export async function tablaIndec(id: string): Promise<TablaIndec> {
  const tablas = await catalogoIndec();
  const t = tablas.find((x) => x.id === id) ?? tablas.find((x) => x.id.toLowerCase() === id.trim().toLowerCase());
  if (!t) throw new ApiError(`No hay una tabla '${id}' en el Catálogo API-INDEC. Tablas: ${tablas.map((x) => x.id).join(", ")}`);
  return t;
}

const token = () => (typeof process !== "undefined" ? process.env?.INDEC_API_TOKEN?.trim() : undefined) || undefined;

export const hayTokenIndec = () => !!token();

export type OperadorIndec = "igual" | "distinto" | "mayor" | "mayor_o_igual" | "menor" | "menor_o_igual" | "contiene" | "en";

export interface FiltroIndec {
  columna: string;
  operador: OperadorIndec;
  valor: string | number | (string | number)[];
}

const OPERADORES: Record<OperadorIndec, string> = {
  igual: "eq",
  distinto: "neq",
  mayor: "gt",
  mayor_o_igual: "gte",
  menor: "lt",
  menor_o_igual: "lte",
  contiene: "ilike",
  en: "in",
};

// En la sintaxis de PostgREST las comas, paréntesis y comillas separan valores: entre comillas dobles quedan literales.
const literal = (v: string | number) => {
  const s = String(v);
  return /[,()"\\:]/.test(s) ? `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : s;
};

function filtroPostgrest(f: FiltroIndec): string {
  const op = OPERADORES[f.operador];
  if (f.operador === "en") {
    const valores = Array.isArray(f.valor) ? f.valor : String(f.valor).split(",").map((v) => v.trim());
    return `in.(${valores.map(literal).join(",")})`;
  }
  if (Array.isArray(f.valor)) throw new ApiError(`El operador '${f.operador}' recibe un solo valor; para varios, usá 'en'.`);
  if (f.operador === "contiene") return `ilike.*${String(f.valor).replace(/\*/g, "")}*`;
  return `${op}.${literal(f.valor)}`;
}

// La descripción OpenAPI no lista todas las columnas (ipc_nacional trae valor_null y no figura): las columnas las valida
// la API, y si rechaza la consulta, el error suma las columnas conocidas.
const columnasConocidas = (t: TablaIndec) => t.columnas.map((c) => c.nombre).join(", ");

interface Pedido {
  select?: string;
  order?: string;
  limit: number;
  offset?: number;
  filtros?: FiltroIndec[];
}

/** URL de la consulta, sin token: se devuelve para que se pueda repetir. */
function urlConsulta(t: TablaIndec, p: Pedido): string {
  const q = new URLSearchParams();
  if (p.select) q.set("select", p.select);
  for (const f of p.filtros ?? []) q.append(f.columna, filtroPostgrest(f));
  if (p.order) q.set("order", p.order);
  q.set("limit", String(p.limit));
  if (p.offset) q.set("offset", String(p.offset));
  return `${BASE}/${encodeURIComponent(t.id)}?${q.toString()}`;
}

async function pedir(url: string, ayuda = ""): Promise<{ filas: Record<string, unknown>[]; total?: number }> {
  const t = token();
  if (!t)
    throw new ApiError(
      "Para traer datos del INDEC hace falta un token personal y gratuito: registrate en https://api.indec.gob.ar, generá el token desde tu perfil " +
        "y guardalo en la variable de entorno INDEC_API_TOKEN del conector. Sin token igual se pueden listar y describir las tablas.",
    );
  let ultimo: unknown;
  for (let intento = 0; intento < 2; intento++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", Authorization: `Bearer ${t}`, Prefer: "count=exact" },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 401 || res.status === 403)
        throw new ApiError("El Catálogo API-INDEC rechazó el token (vencido o inválido). Hay que generar uno nuevo en https://api.indec.gob.ar.");
      if (res.status >= 500) throw new ApiError(`El Catálogo API-INDEC respondió ${res.status}: es una falla del lado del INDEC. Probá de nuevo en un momento.`);
      const cuerpo = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(`El Catálogo API-INDEC rechazó la consulta (${res.status}): ${cuerpo?.message ?? "revisá filtros y columnas"}.${ayuda ? ` ${ayuda}` : ""}`);
      if (!Array.isArray(cuerpo)) throw new ApiError("La respuesta del Catálogo API-INDEC no es una lista de filas.");
      const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
      return { filas: cuerpo, total: Number.isFinite(total) ? total : undefined };
    } catch (e) {
      ultimo = e;
      const reintentar = (e instanceof ApiError && /respondió 5\d\d/.test(e.message)) || (e instanceof Error && e.name === "TimeoutError");
      if (!reintentar) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (ultimo instanceof Error && ultimo.name === "TimeoutError") throw new ApiError("El Catálogo API-INDEC no respondió a tiempo. Probá de nuevo en unos minutos.");
  throw ultimo;
}

/** Período del INDEC (AAAAMM, AAAA1S, AAAA3T o AAAA) como fecha AAAA-MM, para medir su antigüedad. */
export function periodoComoFecha(p: unknown): string | undefined {
  const s = String(p ?? "").trim();
  let m = /^(\d{4})(\d{2})$/.exec(s);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${m[1]}-${m[2]}`;
  m = /^(\d{4})([1-4])T$/i.exec(s);
  if (m) return `${m[1]}-${String(Number(m[2]) * 3).padStart(2, "0")}`;
  m = /^(\d{4})([12])S$/i.exec(s);
  if (m) return `${m[1]}-${m[2] === "1" ? "06" : "12"}`;
  return undefined;
}

/** El período más reciente con datos para estos filtros (la API ordena el texto; dentro de una tabla el formato es fijo). */
async function ultimoPeriodo(t: TablaIndec, filtros: FiltroIndec[]): Promise<string | undefined> {
  if (!t.columnaPeriodo) return undefined;
  const { filas } = await pedir(urlConsulta(t, { select: t.columnaPeriodo, order: `${t.columnaPeriodo}.desc`, limit: 1, filtros }), `Columnas de ${t.id}: ${columnasConocidas(t)}.`);
  const v = filas[0]?.[t.columnaPeriodo];
  return v === undefined || v === null ? undefined : String(v);
}

export interface ConsultaIndec {
  filtros?: FiltroIndec[];
  columnas?: string[];
  orden?: string;
  limite: number;
  desde_fila?: number;
  ultimo_periodo?: boolean;
}

export async function consultarIndec(id: string, c: ConsultaIndec) {
  const t = await tablaIndec(id);
  const filtros = [...(c.filtros ?? [])];
  const orden = c.orden?.trim();
  if (c.ultimo_periodo) {
    if (!t.columnaPeriodo) throw new ApiError(`La tabla ${t.id} no tiene columna de período: no se puede pedir el último.`);
    const ultimo = await ultimoPeriodo(t, filtros);
    if (ultimo === undefined) return { tabla: t.id, titulo: t.titulo, filas: [], total: 0, aviso: "Ninguna fila cumple los filtros.", cita: CITA_INDEC };
    filtros.push({ columna: t.columnaPeriodo, operador: "igual", valor: ultimo });
  }
  const limite = Math.min(MAX_FILAS, c.limite);
  // Sin orden explícito, la clave completa de la tabla: así la paginación con desde_fila no repite ni saltea filas.
  const order = orden || t.clave.join(",") || undefined;
  const url = urlConsulta(t, { select: c.columnas?.length ? c.columnas.join(",") : undefined, order, limit: limite, offset: c.desde_fila, filtros });
  const { filas, total } = await pedir(url, `Columnas de ${t.id}: ${columnasConocidas(t)}. Para ver los valores de cada una, usá accion='describir'.`);

  const periodos = t.columnaPeriodo ? filas.map((f) => f[t.columnaPeriodo!]).filter((v) => v !== null && v !== undefined).map(String) : [];
  const ultimoDevuelto = periodos.sort().at(-1);
  const signos = new Set<string>();
  for (const f of filas) for (const k of ["valor_null", "observaciones"]) if (typeof f[k] === "string" && SIGNOS_INDEC[f[k] as string]) signos.add(f[k] as string);
  const desde = c.desde_fila ?? 0;
  if (!filas.length && desde === 0)
    return { tabla: t.id, titulo: t.titulo, filas: [], total_que_cumple_los_filtros: 0, aviso: "Ninguna fila cumple los filtros. Revisá los valores con accion='describir' o probá el operador 'contiene'.", consulta: url, cita: CITA_INDEC };
  return {
    tabla: t.id,
    titulo: t.titulo,
    total_que_cumple_los_filtros: total,
    filas_devueltas: filas.length,
    ...(total !== undefined &&
      total > desde + filas.length && {
        aviso: `Hay ${total} filas que cumplen los filtros y se devolvieron ${filas.length} (desde la fila ${desde}). Acotá con filtros o pedí la siguiente página con desde_fila=${desde + filas.length}.`,
      }),
    ...(ultimoDevuelto && { periodo_mas_reciente_devuelto: ultimoDevuelto }),
    ...(signos.size && { signos_convencionales: Object.fromEntries([...signos].map((s) => [s, SIGNOS_INDEC[s]])) }),
    filas,
    consulta: url,
    cita: CITA_INDEC,
  };
}

/** Columnas, clave y, con token, los valores que toma cada columna de texto en el período más reciente. */
export async function describirIndec(id: string) {
  const t = await tablaIndec(id);
  const base = {
    tabla: t.id,
    titulo: t.titulo,
    descripcion: t.descripcion,
    columna_de_periodo: t.columnaPeriodo,
    clave: t.clave,
    columnas: t.columnas,
    cita: CITA_INDEC,
  };
  if (!hayTokenIndec()) return { ...base, aviso: "Sin token del INDEC no se pueden mostrar valores de ejemplo." };
  const ultimo = await ultimoPeriodo(t, []);
  const filtros: FiltroIndec[] = ultimo && t.columnaPeriodo ? [{ columna: t.columnaPeriodo, operador: "igual", valor: ultimo }] : [];
  const { filas, total } = await pedir(urlConsulta(t, { order: t.clave.join(",") || undefined, limit: MAX_FILAS, filtros }));
  const conocidas = new Set(t.columnas.map((c) => c.nombre));
  const extra = [...new Set(filas.flatMap((f) => Object.keys(f)))].filter((k) => !conocidas.has(k));
  const columnas = [
    ...t.columnas,
    ...extra.map((nombre) => ({ nombre, tipo: "string", descripcion: "Columna presente en los datos y no en la documentación de la API" })),
  ];
  const textos = columnas.filter((c) => c.tipo === "string" && c.nombre !== t.columnaPeriodo && !/^(valor_null|observaciones)$|_null$/.test(c.nombre));
  const valores = Object.fromEntries(
    textos.map((c) => {
      const distintos = [...new Set(filas.map((f) => f[c.nombre]).filter((v) => v !== null && v !== undefined && v !== "").map(String))];
      return [c.nombre, distintos.length > 40 ? { primeros_40: distintos.slice(0, 40), distintos: distintos.length } : distintos];
    }),
  );
  return {
    ...base,
    columnas,
    ...(ultimo && { periodo_mas_reciente: ultimo }),
    valores_en_el_periodo_mas_reciente: valores,
    nota_valores:
      `Valores tomados de ${filas.length} filas${total && total > filas.length ? ` de ${total}` : ""}${ultimo ? ` del período ${ultimo}` : ""}. ` +
      "Sirven para armar filtros con operador 'igual'; si falta uno, probá 'contiene'.",
  };
}
