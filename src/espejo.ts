/**
 * Copias de respaldo de archivos que la versión en la nube no puede descargar.
 *
 * Los servidores de la Secretaría de Energía y de Economía (datos.energia.gob.ar, www.energia.gob.ar, www.mecon.gob.ar)
 * no aceptan conexiones desde fuera de Argentina (verificado el 19/12/2026 desde Cloudflare y desde Vercel en São Paulo).
 * scripts/espejo.mjs corre una vez por día desde una conexión en Argentina, baja esos archivos tal cual, los comprime con gzip
 * y los guarda en Workers KV (binding ESPEJO) con la URL original como clave. Acá se leen y se descomprimen al vuelo.
 *
 * La copia es el mismo archivo, byte a byte: no se edita ni se procesa. La respuesta avisa que es una copia y de qué fecha.
 */

/** Lo mínimo de KVNamespace que se usa, para no depender de los tipos de Cloudflare en la versión local. */
interface KvLectura {
  getWithMetadata<M>(key: string, opts: { type: "stream" }): Promise<{ value: ReadableStream | null; metadata: M | null }>;
  get(key: string, opts: { type: "json" }): Promise<unknown>;
}

export interface MetaEspejo {
  /** Fecha y hora (ISO) en que se descargó del servidor original. */
  descargado: string;
  /** Content-Type que respondió el servidor original. */
  ct?: string;
  /** Tamaño del archivo original, sin comprimir. */
  bytes?: number;
}

/** Hosts con copia: si la descarga directa falla desde la nube, se busca la copia. */
export const HOSTS_CON_COPIA = /(^|\.)energia\.gob\.ar$|^www\.mecon\.gob\.ar$/i;

let kv: KvLectura | undefined;

/** El Worker lo llama en cada pedido con su binding; en la versión local queda sin definir y no hay copias. */
export function usarEspejo(binding: KvLectura | undefined): void {
  kv = binding;
}

export const hayEspejo = () => kv !== undefined;

/** Clave con la fecha de la última corrida completa del script: todas las copias se compararon con el original ese día. */
export const CLAVE_ESTADO = "__ultima_corrida";

/** Devuelve la copia de una URL como Response (ya descomprimida) o null si no hay copia. Encabezados x-copia-descargada (cuándo se bajó este contenido) y x-copia-verificada (última vez que se comparó con el original). */
export async function leerCopia(url: string): Promise<Response | null> {
  const copia = await copiaComprimida(url);
  if (!copia) return null;
  const cuerpo = copia.cuerpo.pipeThrough(new DecompressionStream("gzip"));
  return new Response(cuerpo, {
    headers: {
      "content-type": copia.ct ?? "application/octet-stream",
      "x-copia-descargada": copia.descargada,
      ...(copia.verificada ? { "x-copia-verificada": copia.verificada } : {}),
    },
  });
}

/** El servidor de Energía manda el tipo como dirección ("https://www.iana.org/assignments/media-types/text/csv"), que no es un
 *  Content-Type válido. Se corrige al leer, así vale también para las copias ya guardadas. */
export function tipoMime(ct: string | undefined): string | undefined {
  const tipo = ct?.replace(/^https?:\/\/www\.iana\.org\/assignments\/media-types\//i, "").trim();
  return tipo && /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/.test(tipo) ? tipo : undefined;
}

/** La copia tal como está guardada (comprimida con gzip), para reenviarla sin gastar CPU en descomprimirla. */
export async function copiaComprimida(url: string): Promise<{ cuerpo: ReadableStream; ct?: string; descargada: string; verificada?: string } | null> {
  if (!kv) return null;
  const [{ value, metadata }, corrida] = await Promise.all([
    kv.getWithMetadata<MetaEspejo>(url, { type: "stream" }),
    kv.getWithMetadata<MetaEspejo>(CLAVE_ESTADO, { type: "stream" }),
  ]);
  await corrida.value?.cancel();
  if (!value || !metadata) return null;
  return { cuerpo: value, ct: tipoMime(metadata.ct), descargada: metadata.descargado, verificada: corrida.metadata?.descargado };
}

/** Panoramas ya calculados por scripts/panoramas.mjs (una vez por día, desde Argentina). Clave: __panorama|sector|provincia. */
export const PREFIJO_PANORAMA = "__panorama|";
/** Marca de la última corrida completa de scripts/panoramas.mjs, con la versión del conector que los calculó. */
export const CLAVE_PANORAMAS = "__panoramas";
/** Un panorama guardado se usa hasta 3 días después de calculado; después se vuelve a calcular en vivo. */
export const MAX_EDAD_PANORAMA_MS = 3 * 24 * 3600 * 1000;

/** Panorama ya calculado para la dirección pública /api/panorama, aunque sea viejo: quien lo muestra ve la fecha y el aviso.
 *  No calcula en vivo, para que esa dirección no pueda gastar el límite de CPU de Cloudflare. */
export async function panoramaPublicado(sector: string, provincia: string): Promise<{ panorama: object; calculado: string; version?: string } | null> {
  if (!kv) return null;
  const [valor, marca] = await Promise.all([
    kv.get(`${PREFIJO_PANORAMA}${sector}|${provincia}`, { type: "json" }).catch(() => null),
    kv.get(CLAVE_PANORAMAS, { type: "json" }).catch(() => null) as Promise<{ calculado?: string; version?: string } | null>,
  ]);
  if (!valor || !marca?.calculado) return null;
  return { panorama: valor as object, calculado: marca.calculado, version: marca.version };
}

/** Devuelve el panorama ya calculado, o null si no hay, si es de otra versión del conector o si tiene más de 3 días. */
export async function panoramaGuardado(sector: string, provincia: string, version: string): Promise<unknown | null> {
  if (!kv) return null;
  const [valor, marca] = await Promise.all([
    kv.get(`${PREFIJO_PANORAMA}${sector}|${provincia}`, { type: "json" }).catch(() => null),
    kv.get(CLAVE_PANORAMAS, { type: "json" }).catch(() => null) as Promise<{ calculado?: string; version?: string } | null>,
  ]);
  if (!valor || !marca?.calculado || marca.version !== version) return null;
  if (Date.now() - Date.parse(marca.calculado) > MAX_EDAD_PANORAMA_MS) return null;
  return { ...(valor as object), calculado: marca.calculado };
}

/** Un valor JSON de KV, o null si no hay copias (versión local), si la clave no existe o si KV falla. */
export async function leerJson(clave: string): Promise<unknown | null> {
  return kv ? kv.get(clave, { type: "json" }).catch(() => null) : null;
}
