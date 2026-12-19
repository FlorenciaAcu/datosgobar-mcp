/** Indicadores clave que el buscador de la API de Series no devuelve bien.
 *  Ejemplo: "ipc nacional nivel general" no trae la serie del IPC nacional del INDEC, sino el IPC de Mendoza y precios sueltos del GBA.
 *  Cada id se verificó contra la API el 2026-12-19 (vigente, con datos de 2026). La descripción y las fechas no se guardan acá:
 *  buscar_series las pide a la API en cada consulta. Si un id deja de existir, la API no lo devuelve y la búsqueda sigue igual.
 *  La prueba "series clave" de test/smoke.mjs controla que cada id siga respondiendo. */

type Clave = { ids: string[]; palabras: RegExp };

const CLAVES: Clave[] = [
  // IPC nacional (INDEC, base dic 2016): nivel general y núcleo.
  { ids: ["148.3_INIVELNAL_DICI_M_26"], palabras: /\b(ipc|inflacion|precios al consumidor|indice de precios)\b/ },
  { ids: ["148.3_INUCLEONAL_DICI_M_19"], palabras: /\bnucleo\b|\binflacion nucleo\b/ },
  // Actividad: EMAE base 2004, original y desestacionalizado.
  { ids: ["143.3_NO_PR_2004_A_21", "143.3_NO_PR_2004_A_31"], palabras: /\b(emae|actividad economica|estimador mensual)\b/ },
  // Tipo de cambio mayorista de referencia (Com. A 3500 del BCRA), diario.
  { ids: ["175.1_DR_REFE500_0_0_25"], palabras: /\b(tipo de cambio|dolar|a ?3500|cambio oficial|mayorista)\b/ },
  // Comercio exterior (INDEC), mensual en millones de dólares.
  { ids: ["74.3_IET_0_M_16"], palabras: /\bexportacion(es)?\b|\bcomercio exterior\b|\bbalanza comercial\b/ },
  { ids: ["74.3_IIT_0_M_25"], palabras: /\bimportacion(es)?\b|\bcomercio exterior\b|\bbalanza comercial\b/ },
  // Salarios: índice de salarios (INDEC, registrado total, privado y público) y RIPTE.
  { ids: ["149.1_TL_REGIADO_OCTU_0_16", "149.1_SOR_PRIADO_OCTU_0_25", "149.1_SOR_PUBICO_OCTU_0_14"], palabras: /\b(salario|salarios|sueldo|sueldos|indice de salarios)\b/ },
  { ids: ["158.1_REPTE_0_0_5"], palabras: /\b(ripte|salario|salarios|sueldo|sueldos|remuneracion)\b/ },
  // Hidrocarburos (Secretaría de Energía): producción total mensual.
  { ids: ["363.3_PRODUCCIONUDO__28"], palabras: /\b(petroleo|crudo)\b/ },
  { ids: ["364.3_PRODUCCIoNRAL__25"], palabras: /\bgas natural\b|\bproduccion de gas\b/ },
];

const normalizar = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ");

/** Ids clave que corresponden a la consulta, sin repetir y en el orden de la lista. Máximo 6, para no tapar la búsqueda. */
export function seriesClave(consulta: string): string[] {
  const q = normalizar(consulta);
  const ids = CLAVES.filter((c) => c.palabras.test(q)).flatMap((c) => c.ids);
  return [...new Set(ids)].slice(0, 6);
}

/** Todos los ids, para la prueba que controla que sigan vigentes. */
export const TODAS_LAS_SERIES_CLAVE = [...new Set(CLAVES.flatMap((c) => c.ids))];
