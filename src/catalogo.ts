/**
 * Copia propia del catálogo de datos.gob.ar, para que la búsqueda funcione cuando el portal no responde.
 *
 * datos.gob.ar responde según el país de quien consulta: desde Argentina, el catálogo actual; desde afuera (casi todas las
 * consultas de claude.ai y ChatGPT, que salen de servidores en otros países), el portal anterior y, desde el 29/12/2026, un
 * error 502. scripts/espejo.mjs ya recorre el catálogo completo una vez por día desde Argentina: con ese mismo recorrido
 * arma esta copia (prepararCatalogo) y la guarda en Workers KV. No hace pedidos de más al portal.
 *
 * En KV va partida en un índice chico para buscar y 64 fragmentos con el detalle de cada dataset y recurso, para no leer
 * todo el catálogo en cada consulta ni escribir una clave por dataset (el plan gratuito admite 1000 escrituras por día).
 */
import { fold } from "./csv.js";
import { leerJson } from "./espejo.js";
import { ApiError } from "./http.js";

export const CLAVE_CATALOGO = "__catalogo|indice";
export const PREFIJO_CATALOGO = "__catalogo|";
const FRAGMENTOS = 64;
/** Tiempo que el índice queda en la memoria del proceso. La copia cambia una vez por día. */
const VIDA_EN_MEMORIA_MS = 10 * 60_000;
/** A partir de esta edad, la respuesta avisa que la copia está atrasada. Es el mismo máximo que tolera la prueba diaria. */
const MAX_EDAD_MS = 3 * 24 * 3600 * 1000;

interface Grupo {
  name: string;
  display_name: string;
}

/** Un dataset en el índice, con los nombres de campo de CKAN. */
interface EnIndice {
  id: string;
  name: string;
  title: string;
  organization?: { name: string; title: string };
  groups: Grupo[];
  /** Descripción recortada, para mostrar. */
  notes: string;
  /** Formato de cada recurso. */
  formatos: string[];
  metadata_modified?: string;
  metadata_created?: string;
  /** Para buscar: título, nombre, organismo, y descripción con etiquetas. Ya normalizados, para no gastar CPU en cada consulta. */
  busca: [titulo: string, nombre: string, organismo: string, texto: string];
}

export interface Indice {
  /** Fecha y hora (ISO) del recorrido del catálogo. */
  verificado: string;
  datasets: EnIndice[];
}

export interface Fragmento {
  datasets: Record<string, any>;
  recursos: Record<string, { name?: string; format?: string; url?: string; package_id: string }>;
}

/** Fragmento donde se guarda un dataset (por nombre) o un recurso (por id). FNV-1a: el script y el Worker calculan lo mismo. */
export function claveFragmento(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return `${PREFIJO_CATALOGO}${(h >>> 0) % FRAGMENTOS}`;
}

const normalizar = (s: unknown) => fold(String(s ?? "")).replace(/[^a-z0-9]+/g, " ").trim();
/** Entre espacios, para buscar palabras enteras o su comienzo con includes. */
const paraBuscar = (s: unknown) => ` ${normalizar(s)} `;
const recortar = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

const CAMPOS_DETALLE = [
  "id", "name", "title", "license_title", "source", "accrualPeriodicity", "temporal", "issued", "metadata_modified", "metadata_created",
  "dataset_source", "dataset_accrualPeriodicity", "dataset_issued", "temporal_start", "temporal_end",
];
const EXTRAS = ["source", "accrualPeriodicity", "temporal", "issued"];
const CAMPOS_RECURSO = ["id", "name", "format", "url", "last_modified", "modified", "created", "size"];
const elegir = (o: any, campos: string[]) => Object.fromEntries(campos.filter((c) => o[c] !== undefined && o[c] !== null && o[c] !== "").map((c) => [c, o[c]]));

/** Convierte los datasets que devuelve package_search en las claves y valores que se guardan en KV. */
export function prepararCatalogo(paquetes: any[], verificado: string): Record<string, Indice | Fragmento> {
  const indice: Indice = { verificado, datasets: [] };
  const out: Record<string, Indice | Fragmento> = { [CLAVE_CATALOGO]: indice };
  for (let i = 0; i < FRAGMENTOS; i++) out[`${PREFIJO_CATALOGO}${i}`] = { datasets: {}, recursos: {} };
  for (const p of [...paquetes].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const organization = p.organization ? { name: p.organization.name, title: p.organization.title } : undefined;
    const groups = (p.groups ?? []).map((g: any) => ({ name: g.name, display_name: g.display_name ?? g.title }));
    const recursos: any[] = p.resources ?? [];
    indice.datasets.push({
      id: p.id,
      name: p.name,
      title: p.title,
      organization,
      groups,
      notes: recortar(p.notes, 260),
      formatos: recursos.map((r) => (r.format || "").toUpperCase()),
      metadata_modified: p.metadata_modified,
      metadata_created: p.metadata_created,
      busca: [
        paraBuscar(p.title),
        paraBuscar(p.name),
        paraBuscar(p.organization?.title),
        paraBuscar(`${recortar(p.notes, 600)} ${(p.tags ?? []).map((t: any) => t.display_name ?? t.name).join(" ")}`),
      ],
    });
    (out[claveFragmento(p.name)] as Fragmento).datasets[p.name] = {
      ...elegir(p, CAMPOS_DETALLE),
      notes: recortar(p.notes, 1600),
      organization,
      groups,
      extras: (p.extras ?? []).filter((e: any) => EXTRAS.includes(e.key)).map((e: any) => ({ key: e.key, value: e.value })),
      resources: recursos.map((r) => ({ ...elegir(r, CAMPOS_RECURSO), description: recortar(r.description, 320) })),
    };
    for (const r of recursos) {
      (out[claveFragmento(r.id)] as Fragmento).recursos[r.id] = { name: r.name, format: r.format, url: r.url, package_id: p.name };
    }
  }
  return out;
}

// ---------- Búsqueda en la copia ----------

const VACIAS = new Set("a al ante con cual cuales de del desde donde e el en entre es la las lo los mas o para por que se segun sin sobre su sus un una y".split(" "));

/** Raíz de una palabra para que coincidan singular y plural: "precios" y "precio", "exportaciones" y "exportación". */
function raiz(palabra: string): string {
  if (palabra.length > 5 && /[^aeiou]es$/.test(palabra)) return palabra.slice(0, -2);
  return palabra.length > 3 && palabra.endsWith("s") ? palabra.slice(0, -1) : palabra;
}

/** Las raíces cortas ("gas") exigen la palabra entera, para no coincidir con "gasto"; las largas, solo el comienzo. */
const variantes = (r: string) => (r.length >= 5 ? [` ${r}`] : [` ${r} `, ` ${r}s `, ` ${r}es `]);
/** Cuánto vale encontrar una palabra en cada campo de `busca`. */
const PESO_CAMPO = [5, 2, 1, 1.5];

export interface Busqueda {
  consulta: string;
  tema?: string;
  organismo?: string;
  formato?: string;
  orden?: "relevancia" | "recientes" | "creados";
  desde?: number;
  cantidad: number;
}

/** Busca por texto en el índice y responde con la forma de package_search. No replica el orden del portal, lo aproxima. */
export function buscarEnIndice(datasets: EnIndice[], b: Busqueda): { count: number; results: any[] } {
  const palabras = normalizar(b.consulta).split(" ").filter(Boolean);
  const utiles = palabras.filter((p) => !VACIAS.has(p));
  const raices = [...new Set((utiles.length ? utiles : palabras).map(raiz))];
  // Hasta dos palabras, tienen que estar todas; con más, puede faltar una de cada tres.
  let minimo = raices.length <= 2 ? raices.length : raices.length - Math.floor(raices.length / 3);
  const frase = ` ${palabras.join(" ")} `;
  const formato = b.formato?.toUpperCase();

  const buscadas = raices.map(variantes);
  // Peso de cada palabra según dónde aparece en cada dataset.
  const pesos = datasets.map((d) =>
    buscadas.map((v) => d.busca.reduce((suma, campo, i) => suma + (v.some((x) => campo.includes(x)) ? PESO_CAMPO[i] : 0), 0)),
  );
  // Las palabras raras en el catálogo ("litio") pesan más que las comunes ("datos").
  const rareza = raices.map((_, i) => Math.log(1 + datasets.length / (1 + pesos.filter((w) => w[i] > 0).length)));
  const encontradas = pesos.map((w) => w.filter((x) => x > 0).length);
  // Si ningún dataset tiene las palabras pedidas, sirven los que tienen alguna.
  if (raices.length && !encontradas.some((n) => n >= minimo)) minimo = 1;

  const hallados: { d: EnIndice; puntos: number }[] = [];
  datasets.forEach((d, k) => {
    if (b.tema && !d.groups.some((g) => g.name === b.tema)) return;
    if (b.organismo && d.organization?.name !== b.organismo) return;
    if (formato && !d.formatos.includes(formato)) return;
    if (encontradas[k] < minimo) return;
    let puntos = pesos[k].reduce((s, w, i) => s + w * rareza[i], 0);
    const [titulo] = d.busca;
    if (palabras.length && titulo.includes(frase)) puntos *= titulo === frase ? 4 : 1.5;
    hallados.push({ d, puntos });
  });
  const reciente = (x: EnIndice, y: EnIndice, campo: "metadata_modified" | "metadata_created") => (y[campo] ?? "").localeCompare(x[campo] ?? "");
  hallados.sort((x, y) =>
    b.orden === "creados"
      ? reciente(x.d, y.d, "metadata_created")
      : (b.orden === "recientes" ? 0 : y.puntos - x.puntos) || reciente(x.d, y.d, "metadata_modified"),
  );
  const desde = b.desde ?? 0;
  return {
    count: hallados.length,
    results: hallados.slice(desde, desde + b.cantidad).map(({ d: { busca: _busca, formatos, ...d } }) => ({ ...d, resources: formatos.map((format) => ({ format })) })),
  };
}

// ---------- Lectura desde el conector ----------

export interface CopiaCatalogo {
  verificado: string;
  /** Texto para el asistente: la respuesta sale de una copia y de qué fecha es. */
  aviso: string;
  buscar(b: Busqueda): { count: number; results: any[] };
  /** Temas u organismos con su cantidad de datasets, como group_list y organization_list. */
  listar(tipo: "temas" | "organismos"): { name: string; display_name: string; package_count: number }[];
  /** Detalle de un dataset por nombre o id, como package_show. */
  dataset(id: string): Promise<any>;
  /** Un recurso por id, como resource_show. */
  recurso(id: string): Promise<Fragmento["recursos"][string]>;
}

let enMemoria: { vence: number; copia: CopiaCatalogo } | undefined;

/** La copia del catálogo, o null si no hay (versión local, o si todavía no se guardó ninguna). */
export async function copiaCatalogo(): Promise<CopiaCatalogo | null> {
  if (enMemoria && enMemoria.vence > Date.now()) return enMemoria.copia;
  const indice = (await leerJson(CLAVE_CATALOGO)) as Indice | null;
  if (!indice?.datasets?.length) return null;
  const copia = armarCopia(indice);
  enMemoria = { vence: Date.now() + VIDA_EN_MEMORIA_MS, copia };
  return copia;
}

function armarCopia(indice: Indice): CopiaCatalogo {
  const { verificado } = indice;
  const atrasada = !(Date.now() - Date.parse(verificado) <= MAX_EDAD_MS);
  const fragmento = async (id: string) => {
    const f = (await leerJson(claveFragmento(id))) as Fragmento | null;
    if (!f) throw new ApiError("No se pudo leer la copia del catálogo. Probá de nuevo en un momento.");
    return f;
  };
  const noEsta = (que: string) => new ApiError(`Error 404: ${que} no está en la copia del catálogo del ${verificado.slice(0, 10)}.`);
  return {
    verificado,
    aviso:
      `Aviso: datos.gob.ar no responde bien a las consultas que llegan desde fuera de Argentina o está caído, así que esta respuesta sale de la copia del catálogo que guarda el conector, del ${verificado.slice(0, 10)}. ` +
      (atrasada ? "La copia está atrasada: puede faltar lo publicado después; decilo al responder. " : "") +
      "Los links a fichas de datos.gob.ar pueden no abrir desde fuera de Argentina.",
    buscar: (b) => buscarEnIndice(indice.datasets, b),
    listar(tipo) {
      const cuenta = new Map<string, { name: string; display_name: string; package_count: number }>();
      for (const d of indice.datasets) {
        const de = tipo === "temas" ? d.groups : d.organization ? [{ name: d.organization.name, display_name: d.organization.title }] : [];
        for (const g of de) {
          const x = cuenta.get(g.name) ?? { ...g, package_count: 0 };
          x.package_count++;
          cuenta.set(g.name, x);
        }
      }
      return [...cuenta.values()];
    },
    async dataset(id) {
      const nombre = indice.datasets.find((d) => d.name === id || d.id === id)?.name;
      const p = nombre && (await fragmento(nombre)).datasets[nombre];
      if (!p) throw noEsta(`el dataset '${id}'`);
      return p;
    },
    async recurso(id) {
      const { recursos } = await fragmento(id);
      if (!Object.hasOwn(recursos, id)) throw noEsta(`el recurso '${id}'`);
      return recursos[id];
    },
  };
}
