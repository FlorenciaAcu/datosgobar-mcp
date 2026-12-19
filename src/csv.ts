import { ApiError, assertAllowedHost, USER_AGENT } from "./http.js";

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
  codificacion: string;
  delimitador: string;
  aviso?: string;
}

const MAX_CELL = 300;

/** Sigue redirecciones a mano para validar que cada salto siga en *.gob.ar. */
async function fetchAllowed(rawUrl: string, signal: AbortSignal, remoto: boolean): Promise<Response> {
  let current = assertAllowedHost(rawUrl);
  // Algunos servidores del Estado (verificado: Energía y Economía) rechazan conexiones desde la nube.
  const cloudBlocked = (host: string, detail: string) =>
    !remoto
      ? new ApiError(`No se pudo conectar con ${host} (${detail}). Probá de nuevo en unos minutos.`)
      : new ApiError(
      `El servidor ${host} no acepta conexiones desde la nube (${detail}). ` +
        "Este archivo solo se puede leer con la versión local del conector, que consulta desde una conexión en Argentina. " +
        "Los datos de catálogo, series y Georef siguen disponibles.",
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

function toNumber(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  // Acepta "1234.5", "1234,5" y "1.234,5".
  const normalized = /^-?[\d.]+,\d+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Minúsculas y sin tildes: "Córdoba", "CORDOBA" y "cordoba" coinciden. */
const fold = (s: string) => s.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");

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

/**
 * Lee un CSV remoto en streaming, sin bajarlo completo: corta al juntar las filas pedidas
 * (salvo que se pida contar) o al llegar al tope de bytes.
 */
export async function leerCsv(opts: {
  url: string;
  filas: number;
  columnas?: string[];
  filtros?: Filtro[];
  contar: boolean;
  maxBytes: number;
  timeoutMs?: number;
  remoto?: boolean;
}): Promise<LecturaCsv> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 90_000);
  const filtros = opts.filtros ?? [];
  const out: LecturaCsv = {
    columnas: [],
    filas: [],
    filas_leidas: 0,
    coincidencias: 0,
    archivo_completo: false,
    bytes_leidos: 0,
    codificacion: "utf-8",
    delimitador: ",",
  };

  try {
    const res = await fetchAllowed(opts.url, controller.signal, opts.remoto ?? false);
    const ctype = res.headers.get("content-type") ?? "";
    if (/html/i.test(ctype)) throw new ApiError("La URL devolvió una página HTML, no un CSV. Revisá el recurso en el portal.");
    const reader = res.body!.getReader();

    let decoder: ReturnType<typeof makeDecoder> | null = null;
    let header: string[] | null = null;
    let delimiter = ",";
    let field = "";
    let record: string[] = [];
    let inQuotes = false;
    let pendingQuote = false; // vimos un " dentro de campo entrecomillado y aún no sabemos si es escape
    let done = false;
    let firstLineBuffer = "";

    const emit = (): boolean => {
      record.push(field);
      field = "";
      const rec = record;
      record = [];
      if (!header) {
        header = rec.map((h, i) => h.replace(/^\uFEFF/, "").trim() || `columna_${i + 1}`);
        out.columnas = header;
        if (opts.columnas?.length) {
          const missing = opts.columnas.filter((c) => !header!.includes(c));
          if (missing.length) throw new ApiError(`Columnas inexistentes: ${missing.join(", ")}. Disponibles: ${header.join(", ")}`);
        }
        const missingF = filtros.map((f) => f.columna).filter((c) => !header!.includes(c));
        if (missingF.length) throw new ApiError(`Filtro sobre columnas inexistentes: ${missingF.join(", ")}. Disponibles: ${header.join(", ")}`);
        return false;
      }
      if (rec.length === 1 && rec[0] === "") return false; // línea vacía
      out.filas_leidas++;
      const row: Record<string, string> = {};
      header.forEach((h, i) => (row[h] = rec[i] ?? ""));
      if (!matches(row, filtros)) return false;
      out.coincidencias++;
      if (out.filas.length < opts.filas) {
        const cols = opts.columnas?.length ? opts.columnas : header;
        const picked: Record<string, string> = {};
        for (const c of cols) {
          const v = row[c] ?? "";
          picked[c] = v.length > MAX_CELL ? v.slice(0, MAX_CELL) + "…" : v;
        }
        out.filas.push(picked);
      }
      return out.filas.length >= opts.filas && !opts.contar;
    };

    const consume = (text: string) => {
      for (let i = 0; i < text.length && !done; i++) {
        const ch = text[i];
        if (inQuotes) {
          if (pendingQuote) {
            pendingQuote = false;
            if (ch === '"') {
              field += '"';
              continue;
            }
            inQuotes = false; // cierre de comillas; procesar ch como carácter normal abajo
          } else if (ch === '"') {
            pendingQuote = true;
            continue;
          } else {
            field += ch;
            continue;
          }
        }
        if (ch === '"' && field === "") inQuotes = true;
        else if (ch === delimiter) {
          record.push(field);
          field = "";
        } else if (ch === "\n") {
          if (field.endsWith("\r")) field = field.slice(0, -1);
          if (emit()) done = true;
        } else field += ch;
      }
    };

    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) {
        if (decoder) {
          const rest = decoder.decode();
          if (rest) consume(rest);
        }
        if (pendingQuote) inQuotes = false;
        if (!done && (field !== "" || record.length)) {
          if (field.endsWith("\r")) field = field.slice(0, -1);
          emit();
        }
        out.archivo_completo = true;
        break;
      }
      out.bytes_leidos += value.length;
      if (!decoder) {
        out.codificacion = detectEncoding(value);
        decoder = makeDecoder(out.codificacion as "utf-8" | "latin1");
      }
      const text = decoder.decode(value, { stream: true });
      if (!header) {
        firstLineBuffer += text;
        const nl = firstLineBuffer.indexOf("\n");
        if (nl === -1 && firstLineBuffer.length < 200_000) continue;
        delimiter = detectDelimiter(firstLineBuffer.slice(0, nl === -1 ? undefined : nl));
        out.delimitador = delimiter === "\t" ? "tab" : delimiter;
        consume(firstLineBuffer);
        firstLineBuffer = "";
      } else {
        consume(text);
      }
      if (out.bytes_leidos >= opts.maxBytes && !done) {
        out.aviso = `Se leyeron solo los primeros ${(opts.maxBytes / 1e6).toFixed(0)} MB del archivo; los conteos son parciales. Subí max_mb para leer más.`;
        break;
      }
    }
    await reader.cancel().catch(() => {});
    if (!header) throw new ApiError("No se encontró encabezado en el archivo.");
    return out;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new ApiError("La descarga tardó demasiado. Probá con menos max_mb o en otro momento.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
