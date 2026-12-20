import { ApiError, assertAllowedHost, USER_AGENT } from "./http.js";
import { HOSTS_CON_COPIA, hayEspejo, leerCopia } from "./espejo.js";

export type Operador = "igual" | "distinto" | "contiene" | "mayor" | "menor";
export interface Filtro {
  columna: string;
  operador: Operador;
  valor: string;
}

export interface LecturaCsv {
  columnas: string[];
  filas: Record<string, string>[];
  filas_leidas: number;
  coincidencias: number;
  archivo_completo: boolean;
  bytes_leidos: number;
  /** Solo en texto (CSV): las planillas no tienen codificación ni delimitador. */
  codificacion?: string;
  delimitador?: string;
  aviso?: string;
  /** Con soloUltimo: el período más reciente encontrado (los conteos y grupos se refieren solo a él). */
  periodo?: string;
  /** Con agrupar: una fila por grupo con sus medidas, ordenadas. */
  grupos?: Record<string, string | number | null>[];
  total_grupos?: number;
}

/** Lo mínimo de un stream de bytes que usan los lectores: así se le pueden "devolver" bytes ya leídos. */
export interface Lector {
  read(): Promise<{ value?: Uint8Array; done: boolean }>;
  cancel(): Promise<void>;
}

export type Operacion = "suma" | "promedio" | "minimo" | "maximo" | "contar";
export interface Medida {
  operacion: Operacion;
  /** Obligatoria salvo para "contar". */
  columna?: string;
}
export interface Agrupacion {
  por: string[];
  medidas: Medida[];
  /** Orden por la primera medida (por defecto, de mayor a menor) o por las columnas del grupo. */
  orden?: "mayor" | "menor" | "grupo";
}

export interface OpcionesTabla {
  filas: number;
  columnas?: string[];
  filtros?: Filtro[];
  contar: boolean;
  agrupar?: Agrupacion;
  /** Columna de período (fecha o año): solo cuenta las filas del período más reciente. */
  soloUltimo?: string;
}

interface Acumulado {
  claves: string[];
  n: number;
  suma: number[];
  cuenta: number[];
  min: (number | null)[];
  max: (number | null)[];
}

export const nombreMedida = (m: Medida) => (m.operacion === "contar" ? "cantidad_filas" : `${m.operacion}_${m.columna}`);

const MAX_CELL = 300;

/** Sigue redirecciones a mano para validar que cada salto siga en un dominio del Estado (*.gob.ar o *.gov.ar). */
export async function fetchAllowed(rawUrl: string, signal: AbortSignal, remoto: boolean): Promise<Response> {
  let current = assertAllowedHost(rawUrl);
  // Energía y Economía no aceptan conexiones desde fuera de Argentina: en la nube se lee primero la copia diaria (src/espejo.ts).
  // Va antes de intentar la descarga para no esperar a que la conexión falle.
  if (remoto && hayEspejo() && HOSTS_CON_COPIA.test(current.hostname)) {
    const copia = await leerCopia(current.toString());
    if (copia) return copia;
  }
  const cloudBlocked = (host: string, detail: string) =>
    !remoto
      ? new ApiError(`No se pudo conectar con ${host} (${detail}). Probá de nuevo en unos minutos.`)
      : new ApiError(
      `El servidor ${host} no acepta conexiones desde la nube (${detail}) y no hay copia de este archivo ` +
        "(se copian una vez por día los archivos de Energía y Minería de hasta unos 150 MB). " +
        "Se puede leer con la versión local del conector, que consulta desde una conexión en Argentina. " +
        "Los datos de catálogo, series y Georef siguen disponibles; para energía, buscar_series tiene producción y ventas de petróleo, gas y combustibles.",
    );
  for (let i = 0; i < 5; i++) {
    let res: Response;
    try {
      res = await fetch(current, { headers: { "User-Agent": USER_AGENT }, redirect: "manual", signal });
    } catch (err) {
      if (err instanceof Error && err.name !== "AbortError" && err.name !== "TimeoutError") {
        throw cloudBlocked(current.host, "falló la conexión");
      }
      throw err;
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = assertAllowedHost(new URL(res.headers.get("location")!, current).toString());
      continue;
    }
    // 521–524 son errores de Cloudflare al conectar con el servidor de origen.
    if (res.status >= 521 && res.status <= 524) throw cloudBlocked(current.host, `error ${res.status}`);
    if (!res.ok) throw new ApiError(`No se pudo descargar el archivo: HTTP ${res.status} (${current.host}).`);
    if (!res.body) throw new ApiError("El archivo vino vacío.");
    return res;
  }
  throw new ApiError("Demasiadas redirecciones al descargar el archivo.");
}

function detectEncoding(sample: Uint8Array): "utf-8" | "latin1" {
  // Recorto el final por si un carácter multibyte quedó partido entre chunks.
  const safe = sample.subarray(0, Math.max(0, sample.length - 4));
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(safe);
    return "utf-8";
  } catch {
    return "latin1";
  }
}

/** Workers no siempre trae TextDecoder para latin1: si falta, lo decodifico a mano (un byte = un carácter). */
function makeDecoder(encoding: "utf-8" | "latin1"): { decode(input?: Uint8Array, opts?: { stream?: boolean }): string } {
  try {
    return new TextDecoder(encoding);
  } catch {
    return {
      decode(input?: Uint8Array) {
        if (!input) return "";
        let s = "";
        for (let i = 0; i < input.length; i += 8192) s += String.fromCharCode(...input.subarray(i, i + 8192));
        return s;
      },
    };
  }
}

function detectDelimiter(firstLine: string): string {
  const candidates = [",", ";", "\t", "|"];
  let best = ",";
  let bestCount = -1;
  for (const c of candidates) {
    let count = 0;
    let inQuotes = false;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === c && !inQuotes) count++;
    }
    if (count > bestCount) {
      best = c;
      bestCount = count;
    }
  }
  return best;
}

export function toNumber(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  // Acepta "1234.5", "1234,5" y "1.234,5".
  const normalized = /^-?[\d.]+,\d+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Minúsculas y sin tildes: "Córdoba", "CORDOBA" y "cordoba" coinciden. */
export const fold = (s: string) => s.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");

function matches(row: Record<string, string>, filtros: Filtro[]): boolean {
  return filtros.every((f) => {
    const cell = row[f.columna];
    if (cell === undefined) return false;
    const a = fold(cell);
    const b = fold(f.valor);
    switch (f.operador) {
      case "igual":
        return a === b;
      case "distinto":
        return a !== b;
      case "contiene":
        return a.includes(b);
      case "mayor":
      case "menor": {
        const x = toNumber(cell);
        const y = toNumber(f.valor);
        if (x === null || y === null) return f.operador === "mayor" ? a > b : a < b; // fechas ISO comparan bien como texto
        return f.operador === "mayor" ? x > y : x < y;
      }
    }
  });
}

export function nuevaLectura(): LecturaCsv {
  return {
    columnas: [],
    filas: [],
    filas_leidas: 0,
    coincidencias: 0,
    archivo_completo: false,
    bytes_leidos: 0,
    codificacion: "utf-8",
    delimitador: ",",
  };
}

/**
 * Recibe registros ya separados en celdas (de un CSV o de una hoja de cálculo): el primero es el encabezado,
 * el resto se filtra y se recorta según las opciones. Compartido por CSV, ZIP y XLSX para que filtren igual.
 */
export class Tabla {
  header: string[] | null = null;
  private ultimo: string | null = null;
  private acumulados = new Map<string, Acumulado>();
  private noNumericos = 0;
  constructor(
    private readonly o: OpcionesTabla,
    private readonly out: LecturaCsv,
  ) {}

  /** Devuelve true cuando ya no hace falta leer más. */
  registro(rec: string[]): boolean {
    const filtros = this.o.filtros ?? [];
    if (!this.header) {
      const header = rec.map((h, i) => h.replace(/^\uFEFF/, "").trim() || `columna_${i + 1}`);
      this.header = header;
      this.out.columnas = header;
      if (this.o.columnas?.length) {
        const missing = this.o.columnas.filter((c) => !header.includes(c));
        if (missing.length) throw new ApiError(`Columnas inexistentes: ${missing.join(", ")}. Disponibles: ${header.join(", ")}`);
      }
      const missingF = filtros.map((f) => f.columna).filter((c) => !header.includes(c));
      if (missingF.length) throw new ApiError(`Filtro sobre columnas inexistentes: ${missingF.join(", ")}. Disponibles: ${header.join(", ")}`);
      const usadas = [
        ...(this.o.agrupar?.por ?? []),
        ...(this.o.agrupar?.medidas ?? []).map((m) => m.columna).filter((c): c is string => !!c),
        ...(this.o.soloUltimo ? [this.o.soloUltimo] : []),
      ];
      const missingA = [...new Set(usadas.filter((c) => !header.includes(c)))];
      if (missingA.length) throw new ApiError(`Columnas inexistentes para agrupar o elegir período: ${missingA.join(", ")}. Disponibles: ${header.join(", ")}`);
      return false;
    }
    if (rec.length === 1 && rec[0] === "") return false; // línea vacía
    this.out.filas_leidas++;
    const row: Record<string, string> = {};
    this.header.forEach((h, i) => (row[h] = rec[i] ?? ""));
    if (!matches(row, filtros)) return false;
    if (this.o.soloUltimo) {
      // Los archivos del portal suelen venir ordenados por fecha: al aparecer un período más nuevo se descarta lo anterior.
      const p = (row[this.o.soloUltimo] ?? "").trim();
      if (this.ultimo === null || p > this.ultimo) {
        this.ultimo = p;
        this.out.periodo = p;
        this.out.coincidencias = 0;
        this.out.filas = [];
        this.acumulados.clear();
      } else if (p < this.ultimo) return false;
    }
    this.out.coincidencias++;
    if (this.o.agrupar) {
      this.acumular(row, this.o.agrupar);
      return false;
    }
    if (this.out.filas.length < this.o.filas) {
      const cols = this.o.columnas?.length ? this.o.columnas : this.header;
      const picked: Record<string, string> = {};
      for (const c of cols) {
        const v = row[c] ?? "";
        picked[c] = v.length > MAX_CELL ? v.slice(0, MAX_CELL) + "…" : v;
      }
      this.out.filas.push(picked);
    }
    return this.out.filas.length >= this.o.filas && !this.o.contar && !this.o.soloUltimo;
  }

  private acumular(row: Record<string, string>, a: Agrupacion) {
    // Agrupa sin distinguir tildes ni mayúsculas ("Córdoba" y "CORDOBA" son el mismo grupo); muestra la primera forma vista.
    const claves = a.por.map((c) => (row[c] ?? "").trim());
    const k = claves.map(fold).join("\u0001");
    let acc = this.acumulados.get(k);
    if (!acc) {
      const n = a.medidas.length;
      acc = { claves, n: 0, suma: Array(n).fill(0), cuenta: Array(n).fill(0), min: Array(n).fill(null), max: Array(n).fill(null) };
      this.acumulados.set(k, acc);
    }
    acc.n++;
    a.medidas.forEach((m, i) => {
      if (m.operacion === "contar" || !m.columna) return;
      const v = toNumber(row[m.columna] ?? "");
      if (v === null) {
        if ((row[m.columna] ?? "").trim() !== "") this.noNumericos++;
        return;
      }
      acc.suma[i] += v;
      acc.cuenta[i]++;
      acc.min[i] = acc.min[i] === null ? v : Math.min(acc.min[i]!, v);
      acc.max[i] = acc.max[i] === null ? v : Math.max(acc.max[i]!, v);
    });
  }

  /** Cierra la lectura: arma los grupos. Llamar una vez, después del último registro. */
  finalizar() {
    const a = this.o.agrupar;
    if (!a) return;
    const redondear = (x: number) => Math.round(x * 100) / 100;
    const grupos = [...this.acumulados.values()].map((acc) => {
      const g: Record<string, string | number | null> = {};
      a.por.forEach((c, i) => (g[c] = acc.claves[i]));
      a.medidas.forEach((m, i) => {
        const nombre = nombreMedida(m);
        if (m.operacion === "contar") g[nombre] = acc.n;
        else if (m.operacion === "suma") g[nombre] = acc.cuenta[i] ? redondear(acc.suma[i]) : null;
        else if (m.operacion === "promedio") g[nombre] = acc.cuenta[i] ? redondear(acc.suma[i] / acc.cuenta[i]) : null;
        else if (m.operacion === "minimo") g[nombre] = acc.min[i];
        else g[nombre] = acc.max[i];
      });
      return g;
    });
    const primera = nombreMedida(a.medidas[0]);
    const orden = a.orden ?? "mayor";
    grupos.sort((x, y) => {
      if (orden === "grupo") return a.por.map((c) => String(x[c]).localeCompare(String(y[c]), "es", { numeric: true })).find((d) => d !== 0) ?? 0;
      const vx = (x[primera] as number | null) ?? -Infinity;
      const vy = (y[primera] as number | null) ?? -Infinity;
      return orden === "mayor" ? vy - vx : vx - vy;
    });
    this.out.total_grupos = grupos.length;
    this.out.grupos = grupos.slice(0, this.o.filas);
    if (grupos.length > this.o.filas) {
      this.out.aviso = [this.out.aviso, `Se muestran ${this.o.filas} de ${grupos.length} grupos. Subí 'filas' para ver más.`].filter(Boolean).join(" ");
    }
    if (this.noNumericos) {
      this.out.aviso = [this.out.aviso, `${this.noNumericos} celdas no numéricas se omitieron en los cálculos.`].filter(Boolean).join(" ");
    }
  }
}

/** Parser de CSV por partes: se le pasan los bytes a medida que llegan (de la red o de un ZIP). */
export class CsvParser {
  private decoder: ReturnType<typeof makeDecoder> | null = null;
  private delimiter = ",";
  private field = "";
  private record: string[] = [];
  private inQuotes = false;
  private pendingQuote = false; // vimos un " dentro de campo entrecomillado y aún no sabemos si es escape
  private firstLineBuffer = "";
  private sawHeaderLine = false;
  done = false;

  constructor(
    private readonly tabla: Tabla,
    private readonly out: LecturaCsv,
  ) {}

  private emit() {
    this.record.push(this.field);
    this.field = "";
    const rec = this.record;
    this.record = [];
    if (this.tabla.registro(rec)) this.done = true;
  }

  private consume(text: string) {
    for (let i = 0; i < text.length && !this.done; i++) {
      const ch = text[i];
      if (this.inQuotes) {
        if (this.pendingQuote) {
          this.pendingQuote = false;
          if (ch === '"') {
            this.field += '"';
            continue;
          }
          this.inQuotes = false; // cierre de comillas; procesar ch como carácter normal abajo
        } else if (ch === '"') {
          this.pendingQuote = true;
          continue;
        } else {
          this.field += ch;
          continue;
        }
      }
      if (ch === '"' && this.field === "") this.inQuotes = true;
      else if (ch === this.delimiter) {
        this.record.push(this.field);
        this.field = "";
      } else if (ch === "\n") {
        if (this.field.endsWith("\r")) this.field = this.field.slice(0, -1);
        this.emit();
      } else this.field += ch;
    }
  }

  /** Devuelve true cuando ya no hace falta leer más. */
  push(bytes: Uint8Array): boolean {
    if (this.done) return true;
    if (!this.decoder) {
      this.out.codificacion = detectEncoding(bytes);
      this.decoder = makeDecoder(this.out.codificacion as "utf-8" | "latin1");
    }
    const text = this.decoder.decode(bytes, { stream: true });
    if (!this.sawHeaderLine) {
      this.firstLineBuffer += text;
      const nl = this.firstLineBuffer.indexOf("\n");
      if (nl === -1 && this.firstLineBuffer.length < 200_000) return false;
      this.delimiter = detectDelimiter(this.firstLineBuffer.slice(0, nl === -1 ? undefined : nl));
      this.out.delimitador = this.delimiter === "\t" ? "tab" : this.delimiter;
      this.sawHeaderLine = true;
      const buffered = this.firstLineBuffer;
      this.firstLineBuffer = "";
      this.consume(buffered);
    } else {
      this.consume(text);
    }
    return this.done;
  }

  /** Fin del archivo: procesa lo que quedó pendiente. */
  end() {
    if (this.done) return;
    if (this.decoder) {
      const rest = this.decoder.decode();
      if (rest) {
        if (this.sawHeaderLine) this.consume(rest);
        else this.firstLineBuffer += rest;
      }
    }
    if (!this.sawHeaderLine && this.firstLineBuffer) {
      // Archivo de una sola línea, sin salto final.
      this.delimiter = detectDelimiter(this.firstLineBuffer);
      this.out.delimitador = this.delimiter === "\t" ? "tab" : this.delimiter;
      this.sawHeaderLine = true;
      const buffered = this.firstLineBuffer;
      this.firstLineBuffer = "";
      this.consume(buffered);
    }
    if (this.pendingQuote) this.inQuotes = false;
    if (!this.done && (this.field !== "" || this.record.length)) {
      if (this.field.endsWith("\r")) this.field = this.field.slice(0, -1);
      this.emit();
    }
  }
}

export const avisoParcial = (maxBytes: number) =>
  `Se leyeron solo los primeros ${(maxBytes / 1e6).toFixed(0)} MB del archivo; los conteos son parciales. Subí max_mb para leer más.`;

/** Lee un CSV desde un stream de bytes ya abierto. */
export async function leerCsvDesde(
  reader: Lector,
  opts: OpcionesTabla & { maxBytes: number },
  out: LecturaCsv,
): Promise<LecturaCsv> {
  const tabla = new Tabla(opts, out);
  const parser = new CsvParser(tabla, out);
  while (true) {
    const { value, done } = await reader.read();
    if (done || !value) {
      parser.end();
      out.archivo_completo = true;
      break;
    }
    out.bytes_leidos += value.length;
    if (parser.push(value)) break;
    if (out.bytes_leidos >= opts.maxBytes) {
      out.aviso = avisoParcial(opts.maxBytes);
      break;
    }
  }
  await reader.cancel().catch(() => {});
  if (!tabla.header) throw new ApiError("No se encontró encabezado en el archivo.");
  tabla.finalizar();
  return out;
}
