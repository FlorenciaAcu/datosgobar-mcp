import { Unzip, UnzipInflate, unzipSync } from "fflate";
import { ApiError, assertAllowedHost, USER_AGENT } from "./http.js";
import { HOSTS_CON_COPIA } from "./espejo.js";
import {
  avisoParcial,
  CsvParser,
  fetchAllowed,
  fold,
  leerCsvDesde,
  nuevaLectura,
  Tabla,
  type Agrupacion,
  type Filtro,
  type LecturaCsv,
  type Lector,
} from "./csv.js";

/**
 * Lee un recurso tabular del portal: CSV, ZIP con CSV adentro o XLSX.
 * El tipo se decide por los primeros bytes del archivo, no por el formato declarado en el catálogo
 * (hay recursos marcados "XLS" que en realidad son XLSX, y ZIP sin extensión).
 */
export interface OpcionesArchivo {
  url: string;
  /** Formato declarado en el catálogo, si se conoce. Solo desempata entre ZIP y XLSX. */
  formato?: string;
  /** ZIP: nombre (o parte del nombre) del archivo a leer. */
  archivo?: string;
  /** XLSX: nombre de la hoja. */
  hoja?: string;
  /** XLSX: número de fila (1 = la primera) donde están los nombres de las columnas. */
  filaEncabezado?: number;
  filas: number;
  columnas?: string[];
  filtros?: Filtro[];
  contar: boolean;
  agrupar?: Agrupacion;
  soloUltimo?: string;
  maxBytes: number;
  timeoutMs?: number;
  remoto?: boolean;
}

export type Lectura = LecturaCsv & {
  tipo: "csv" | "zip" | "xlsx";
  archivo?: string;
  archivos_en_zip?: { nombre: string; mb?: number }[];
  hoja?: string;
  hojas?: string[];
  /** Si se leyó la copia diaria (src/espejo.ts) porque el servidor original no acepta conexiones desde la nube. */
  copia?: { descargada: string; verificada?: string; aviso: string };
};

const TEXTO_TABULAR = /\.(csv|txt|tsv)$/i;
/** Un ZIP chico puede tener adentro un CSV enorme: se corta al descomprimir 10 veces max_mb. */
const FACTOR_DESCOMPRIMIDO = 10;
/** Los XLSX se cargan completos en memoria; en la nube (128 MB por Worker) se limitan aparte. */
const MAX_XLSX_REMOTO = 25e6;

const topeXlsx = (opts: OpcionesArchivo) => (opts.remoto ? Math.min(opts.maxBytes, MAX_XLSX_REMOTO) : opts.maxBytes);

export async function leerArchivo(opts: OpcionesArchivo): Promise<Lectura> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 90_000);
  try {
    const res = await fetchAllowed(opts.url, controller.signal, opts.remoto ?? false);
    const descargada = res.headers.get("x-copia-descargada");
    const verificada = res.headers.get("x-copia-verificada") ?? undefined;
    const conCopia = (l: Lectura): Lectura =>
      descargada
        ? {
            ...l,
            copia: {
              descargada,
              verificada,
              aviso:
                "El servidor original no acepta conexiones desde fuera de Argentina: esta es una copia exacta del archivo, bajada desde Argentina. " +
                "'descargada' es cuándo se bajó este contenido; 'verificada', la última vez que se comparó con el original y seguía igual. " +
                "Citar el link original (descarga) y aclarar que se leyó una copia de esa fecha.",
            },
          }
        : l;
    const ctype = res.headers.get("content-type") ?? "";
    if (/html/i.test(ctype)) throw new ApiError("La URL devolvió una página HTML, no un archivo de datos. Revisá el recurso en el portal.");
    const lector = await conPrimerosBytes(res.body!.getReader());
    const firma = lector.primeros;

    if (firma[0] === 0xd0 && firma[1] === 0xcf && firma[2] === 0x11 && firma[3] === 0xe0) {
      await lector.cancel();
      throw new ApiError(
        "El archivo es una planilla de Excel antigua (.xls). Por ahora se leen CSV, XLSX y ZIP con CSV adentro: buscá el mismo recurso en otro formato.",
      );
    }
    if (firma[0] === 0x25 && firma[1] === 0x50 && firma[2] === 0x44 && firma[3] === 0x46) {
      await lector.cancel();
      throw new ApiError("El archivo es un PDF. Por ahora se leen CSV, XLSX y ZIP con CSV adentro.");
    }

    const esZip = firma[0] === 0x50 && firma[1] === 0x4b && (firma[2] === 0x03 || firma[2] === 0x05);
    if (!esZip) {
      const out = nuevaLectura();
      await leerCsvDesde(lector, opts, out);
      return conCopia({ tipo: "csv", ...out });
    }

    const pareceXlsx =
      /^XLSX?$/i.test(opts.formato ?? "") || /\.xlsx?(?:[?#]|$)/i.test(opts.url) || /spreadsheetml/i.test(ctype);
    if (pareceXlsx) {
      const buf = await leerTodo(lector, topeXlsx(opts), "XLSX");
      return conCopia(leerXlsx(buf, opts));
    }
    return conCopia(await leerZip(lector, opts));
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new ApiError("La descarga tardó demasiado. Probá con menos max_mb o en otro momento.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Lee los primeros bytes para reconocer el tipo de archivo y los devuelve al flujo para que nadie los pierda. */
async function conPrimerosBytes(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Lector & { primeros: Uint8Array }> {
  const partes: Uint8Array[] = [];
  let largo = 0;
  let fin = false;
  while (largo < 4) {
    const { value, done } = await reader.read();
    if (done) {
      fin = true;
      break;
    }
    partes.push(value);
    largo += value.length;
  }
  if (largo === 0) throw new ApiError("El archivo vino vacío.");
  const primeros = partes.length === 1 ? partes[0] : concatenar(partes, largo);
  let entregado = false;
  return {
    primeros,
    async read() {
      if (!entregado) {
        entregado = true;
        return { value: primeros, done: false };
      }
      if (fin) return { value: undefined, done: true };
      return reader.read();
    },
    cancel: () => reader.cancel().catch(() => {}),
  };
}

function concatenar(partes: Uint8Array[], largo: number): Uint8Array {
  const out = new Uint8Array(largo);
  let pos = 0;
  for (const p of partes) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/** Baja el archivo completo (los XLSX no se pueden leer por partes), sin pasar del tope. */
async function leerTodo(lector: Lector, maxBytes: number, tipo: string): Promise<Uint8Array> {
  const partes: Uint8Array[] = [];
  let largo = 0;
  while (true) {
    const { value, done } = await lector.read();
    if (done) break;
    partes.push(value!);
    largo += value!.length;
    if (largo > maxBytes) {
      await lector.cancel();
      throw new ApiError(
        `El ${tipo} pesa más de ${(maxBytes / 1e6).toFixed(0)} MB y este formato se lee completo. Buscá el mismo recurso en CSV o, si el límite lo permite, subí max_mb.`,
      );
    }
  }
  return concatenar(partes, largo);
}

// ---------- ZIP ----------

const coincideNombre = (nombre: string, pedido: string) => {
  const n = fold(nombre);
  const p = fold(pedido);
  return n === p || n.endsWith("/" + p) || n.includes(p);
};

/** Recorre el ZIP a medida que se descarga y lee en streaming el primer CSV (o el que se pida con `archivo`). */
async function leerZip(lector: Lector, opts: OpcionesArchivo): Promise<Lectura> {
  const out = nuevaLectura();
  const tabla = new Tabla(opts, out);
  const parser = new CsvParser(tabla, out);
  const vistos: string[] = [];
  let elegido: string | null = null;
  let entradaCompleta = false;
  let descomprimidos = 0;
  const maxDescomprimidos = opts.maxBytes * FACTOR_DESCOMPRIMIDO;
  let esXlsx = false;
  let error: unknown = null;
  // Hasta elegir un CSV se guarda lo descargado, por si el ZIP resulta ser un XLSX sin extensión.
  const guardados: Uint8Array[] = [];
  let guardar = true;

  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (f) => {
    if (!f.name.endsWith("/")) vistos.push(f.name);
    if (f.name === "[Content_Types].xml" || f.name.startsWith("xl/")) esXlsx = true;
    if (elegido || esXlsx || !TEXTO_TABULAR.test(f.name) || f.name.startsWith("__MACOSX/")) return;
    if (opts.archivo && !coincideNombre(f.name, opts.archivo)) return;
    elegido = f.name;
    guardar = false;
    guardados.length = 0;
    f.ondata = (err, data, final) => {
      if (err) {
        error = err;
        return;
      }
      if (parser.done || entradaCompleta || out.aviso) return;
      try {
        descomprimidos += data.length;
        if (descomprimidos > maxDescomprimidos) {
          out.aviso = `Se leyeron solo los primeros ${(maxDescomprimidos / 1e6).toFixed(0)} MB descomprimidos de ${f.name}; los conteos son parciales. Subí max_mb para leer más.`;
          return;
        }
        parser.push(data);
        if (final) {
          parser.end();
          entradaCompleta = true;
        }
      } catch (e) {
        error = e;
      }
    };
    f.start();
  };

  let zipCompleto = false;
  while (true) {
    const { value, done } = await lector.read();
    if (done) {
      uz.push(new Uint8Array(0), true);
      zipCompleto = true;
      break;
    }
    out.bytes_leidos += value!.length;
    if (guardar) guardados.push(value!);
    uz.push(value!);
    if (error) break;
    if (esXlsx && !elegido) break;
    if (parser.done || entradaCompleta || out.aviso) break;
    if (out.bytes_leidos >= opts.maxBytes) {
      out.aviso = avisoParcial(opts.maxBytes);
      break;
    }
  }

  if (esXlsx && !elegido) {
    // Era un XLSX: se termina de bajar y se lee como planilla.
    const tope = topeXlsx(opts);
    const resto = await leerTodo(lector, Math.max(0, tope - out.bytes_leidos), "XLSX").catch((e) => {
      throw e instanceof ApiError ? new ApiError(e.message.replace(/pesa más de \d+ MB/, `pesa más de ${(tope / 1e6).toFixed(0)} MB`)) : e;
    });
    guardados.push(resto);
    return leerXlsx(concatenar(guardados, guardados.reduce((n, p) => n + p.length, 0)), opts);
  }
  await lector.cancel();
  if (error) throw error instanceof ApiError ? error : new ApiError(`No se pudo descomprimir el ZIP: ${(error as Error).message ?? error}`);

  const listado = await listarZip(opts.url, opts.remoto ?? false).catch(() => null);
  const archivos = listado ?? vistos.map((nombre) => ({ nombre }));
  if (!elegido) {
    const nombres = archivos.map((a) => a.nombre).join(", ") || "(ninguno)";
    if (opts.archivo) throw new ApiError(`No hay un archivo que coincida con "${opts.archivo}" en el ZIP. Archivos: ${nombres}`);
    throw new ApiError(
      zipCompleto || listado
        ? `El ZIP no tiene archivos CSV para leer. Contiene: ${nombres}`
        : `No apareció ningún CSV en los primeros ${(opts.maxBytes / 1e6).toFixed(0)} MB del ZIP. Archivos vistos: ${nombres}. Subí max_mb o indicá el archivo.`,
    );
  }
  if (!tabla.header) throw new ApiError(`No se encontró encabezado en ${elegido}.`);
  tabla.finalizar();
  out.archivo_completo = entradaCompleta;
  return {
    tipo: "zip",
    archivo: elegido,
    ...(archivos.length > 1 ? { archivos_en_zip: archivos } : {}),
    ...out,
  };
}

/**
 * Lista el contenido de un ZIP leyendo solo su índice, al final del archivo (pedido con Range).
 * Sirve para mostrar todos los archivos aunque se haya leído solo el primero. Si el servidor no acepta Range, devuelve null.
 */
async function listarZip(rawUrl: string, remoto: boolean): Promise<{ nombre: string; mb?: number }[] | null> {
  // Desde la nube esos servidores no responden (se leyó la copia): no hay índice que pedir.
  if (remoto && HOSTS_CON_COPIA.test(new URL(rawUrl).hostname)) return null;
  const signal = AbortSignal.timeout(15_000);
  let current = assertAllowedHost(rawUrl);
  let res: Response | null = null;
  for (let i = 0; i < 5; i++) {
    res = await fetch(current, { headers: { "User-Agent": USER_AGENT, Range: "bytes=-131072" }, redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = assertAllowedHost(new URL(res.headers.get("location")!, current).toString());
      res = null;
      continue;
    }
    break;
  }
  if (!res || res.status !== 206) {
    await res?.body?.cancel().catch(() => {});
    return null;
  }
  const cola = new Uint8Array(await res.arrayBuffer());
  const total = Number((res.headers.get("content-range") ?? "").split("/")[1]);
  if (!Number.isFinite(total)) return null;
  const dv = new DataView(cola.buffer, cola.byteOffset, cola.byteLength);
  // Fin del directorio central: firma 0x06054b50, buscada desde el final.
  let eocd = -1;
  for (let i = cola.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entradas = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  const inicioCola = total - cola.length;
  let p = cdOffset - inicioCola;
  if (p < 0 || cdOffset === 0xffffffff) return null; // índice fuera de lo descargado o ZIP64
  const dec = new TextDecoder();
  const lista: { nombre: string; mb?: number }[] = [];
  for (let n = 0; n < entradas && p + 46 <= cola.length; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const tam = dv.getUint32(p + 24, true);
    const largoNombre = dv.getUint16(p + 28, true);
    const extra = dv.getUint16(p + 30, true);
    const comentario = dv.getUint16(p + 32, true);
    const nombre = dec.decode(cola.subarray(p + 46, p + 46 + largoNombre));
    if (!nombre.endsWith("/") && !nombre.startsWith("__MACOSX/")) {
      lista.push({ nombre, ...(tam !== 0xffffffff ? { mb: Math.round((tam / 1e6) * 10) / 10 } : {}) });
    }
    p += 46 + largoNombre + extra + comentario;
  }
  return lista;
}

// ---------- XLSX ----------

const NS = "(?:[\\w.-]+:)?"; // algunos XLSX escriben las etiquetas con prefijo (x:row, x:c)
const reEtiqueta = (tag: string) => new RegExp(`<${NS}${tag}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}${tag}>)`, "g");
const RE_T = reEtiqueta("t");
const RE_SI = reEtiqueta("si");
const RE_RPH = new RegExp(`<${NS}rPh\\b[\\s\\S]*?</${NS}rPh>`, "g");
const RE_ROW = reEtiqueta("row");
const RE_C = new RegExp(`<${NS}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${NS}c>)`, "g");
const RE_V = new RegExp(`<${NS}v\\b[^>]*>([\\s\\S]*?)</${NS}v>`);
const RE_IS = new RegExp(`<${NS}is\\b[^>]*>([\\s\\S]*?)</${NS}is>`);
const RE_IS_SIMPLE = /^<is><t(?:\s[^>]*)?>([^<]*)<\/t><\/is>$/; // texto en la celda sin formato: el caso habitual

function xmlTexto(s: string): string {
  if (!s.includes("&")) return s; // lo habitual: sin entidades, no hace falta recorrer el texto
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, nombre) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(parseInt(dec, 10));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[(nombre as string).toLowerCase()]!;
  });
}

function atributos(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const valor = xmlTexto(m[2] ?? m[3] ?? "");
    out[m[1]] = valor;
    out[m[1].replace(/^[\w.-]+:/, "")] ??= valor; // también sin prefijo
  }
  return out;
}

// En filas y celdas solo importan r (posición) y t (tipo). Se leen directo, sin armar todos los atributos:
// es lo que más se repite (una vez por celda) y en la nube el tiempo de procesamiento por consulta es limitado.
const RE_ATR_R = /(?:^|\s)(?:[\w.-]+:)?r\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const RE_ATR_T = /(?:^|\s)(?:[\w.-]+:)?t\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const atributoDe = (tag: string, re: RegExp): string | undefined => {
  const m = re.exec(tag);
  return m ? xmlTexto(m[1] ?? m[2] ?? "") : undefined;
};

/** Concatena los <t> de un texto con formato, sin la guía fonética (<rPh>). */
const RE_T_SIMPLE = /^<t(?:\s[^>]*)?>([^<]*)<\/t>$/; // el caso habitual: un solo <t> sin formato
const textoDe = (xml: string) => {
  const simple = RE_T_SIMPLE.exec(xml);
  if (simple) return xmlTexto(simple[1]);
  let texto = "";
  for (const m of (xml.includes("rPh") ? xml.replace(RE_RPH, "") : xml).matchAll(RE_T)) texto += xmlTexto(m[1] ?? "");
  return texto;
};

function columnaIndice(ref: string): number {
  let n = 0;
  for (const ch of ref.toUpperCase()) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** Excel guarda 0.1 como 0.10000000000000001: se redondea a 15 cifras, como lo muestra Excel. */
const numeroLimpio = (v: string) => (/^-?\d+\.\d{13,}$|e-?\d+$/i.test(v) && Number.isFinite(Number(v)) ? String(Number(Number(v).toPrecision(15))) : v);

const rutaEnZip = (target: string) => (target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target.replace(/^\.\//, "")}`);

function leerXlsx(buf: Uint8Array, opts: OpcionesArchivo): Lectura {
  const out = nuevaLectura();
  out.bytes_leidos = buf.length;
  delete out.codificacion;
  delete out.delimitador;
  const dec = new TextDecoder();
  let partes: Record<string, Uint8Array>;
  try {
    partes = unzipSync(buf, { filter: (f) => f.name === "xl/workbook.xml" || f.name === "xl/_rels/workbook.xml.rels" });
  } catch (e) {
    throw new ApiError(`No se pudo abrir el XLSX: ${(e as Error).message}`);
  }
  if (!partes["xl/workbook.xml"]) throw new ApiError("El archivo es un ZIP pero no una planilla XLSX (no tiene xl/workbook.xml).");
  const workbook = dec.decode(partes["xl/workbook.xml"]);
  const rels = partes["xl/_rels/workbook.xml.rels"] ? dec.decode(partes["xl/_rels/workbook.xml.rels"]) : "";
  const relaciones = [...rels.matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g)].map((m) => atributos(m[0]));
  const destino = (id: string) => relaciones.find((r) => r.Id === id)?.Target;

  const hojas = [...workbook.matchAll(new RegExp(`<${NS}sheet\\b[^>]*>`, "g"))]
    .map((m) => atributos(m[0]))
    .map((a) => ({ nombre: a.name, ruta: destino(a["r:id"] ?? a.id ?? "") }))
    .filter((h): h is { nombre: string; ruta: string } => !!h.nombre && !!h.ruta);
  if (!hojas.length) throw new ApiError("No encontré hojas en el XLSX.");
  const hoja = opts.hoja ? hojas.find((h) => fold(h.nombre) === fold(opts.hoja!)) ?? hojas.find((h) => fold(h.nombre).includes(fold(opts.hoja!))) : hojas[0];
  if (!hoja) throw new ApiError(`No hay una hoja "${opts.hoja}". Hojas: ${hojas.map((h) => h.nombre).join(", ")}`);
  const rutaHoja = rutaEnZip(hoja.ruta);

  const rutaTextos = rutaEnZip(relaciones.find((r) => /sharedStrings$/.test(r.Type ?? ""))?.Target ?? "sharedStrings.xml");
  const textos: string[] = [];
  const sst = unzipSync(buf, { filter: (f) => f.name === rutaTextos })[rutaTextos];
  if (sst) for (const m of dec.decode(sst).matchAll(RE_SI)) textos.push(textoDe(m[1] ?? ""));

  const tabla = new Tabla(opts, out);
  let fila = 0;
  let listo = false;
  let encontrada = false;
  let error: unknown = null;
  let resto = "";
  const decHoja = new TextDecoder();

  const procesar = (xml: string, final: boolean): string => {
    RE_ROW.lastIndex = 0;
    let ultimo = 0;
    let m: RegExpExecArray | null;
    while (!listo && (m = RE_ROW.exec(xml))) {
      ultimo = RE_ROW.lastIndex;
      const rFila = atributoDe(m[0].slice(0, m[0].indexOf(">") + 1), RE_ATR_R);
      fila = rFila ? Number(rFila) : fila + 1;
      const celdas: string[] = [];
      let i = 0;
      for (const c of (m[1] ?? "").matchAll(RE_C)) {
        const attrs = c[1] ?? "";
        const r = atributoDe(attrs, RE_ATR_R);
        const t = atributoDe(attrs, RE_ATR_T);
        const col = r ? columnaIndice(r) : i;
        i = col + 1;
        const cuerpo = c[2] ?? "";
        let v: string;
        if (t === "inlineStr") {
          const simple = RE_IS_SIMPLE.exec(cuerpo);
          v = simple ? xmlTexto(simple[1]) : textoDe(RE_IS.exec(cuerpo)?.[1] ?? "");
        }
        else {
          const crudo = xmlTexto(RE_V.exec(cuerpo)?.[1] ?? "");
          if (t === "s") v = textos[Number(crudo)] ?? "";
          else if (t === "str" || t === "e" || t === "b") v = crudo;
          else v = numeroLimpio(crudo);
        }
        celdas[col] = v;
      }
      for (let k = 0; k < celdas.length; k++) celdas[k] ??= "";
      const vacia = celdas.every((c) => c.trim() === "");
      if (!tabla.header) {
        if (opts.filaEncabezado ? fila < opts.filaEncabezado : vacia) continue;
      } else if (vacia) continue;
      if (tabla.registro(celdas)) listo = true;
    }
    return final ? "" : xml.slice(ultimo);
  };

  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (f) => {
    if (f.name !== rutaHoja) return;
    encontrada = true;
    f.ondata = (err, data, final) => {
      if (err) {
        error = err;
        return;
      }
      if (listo) return;
      try {
        resto = procesar(resto + decHoja.decode(data, { stream: !final }), final);
        if (final && !listo) out.archivo_completo = true;
      } catch (e) {
        error = e;
        listo = true;
      }
    };
    f.start();
  };
  const PASO = 512 * 1024;
  for (let p = 0; p < buf.length && !listo; p += PASO) uz.push(buf.subarray(p, p + PASO), p + PASO >= buf.length);
  if (error) throw error instanceof ApiError ? error : new ApiError(`No se pudo leer la hoja: ${(error as Error).message ?? error}`);
  if (!encontrada) throw new ApiError(`No encontré la hoja "${hoja.nombre}" dentro del XLSX.`);
  if (!tabla.header) throw new ApiError(`La hoja "${hoja.nombre}" está vacía.`);
  tabla.finalizar();
  return {
    tipo: "xlsx",
    hoja: hoja.nombre,
    ...(hojas.length > 1 ? { hojas: hojas.map((h) => h.nombre) } : {}),
    ...out,
  };
}
