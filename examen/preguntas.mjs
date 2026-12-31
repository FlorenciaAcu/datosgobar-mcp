// Las preguntas del examen, escritas como las haría una persona, y qué tiene que decir una buena respuesta.
//   cifras: valores que deben aparecer. `alguna`: alcanza con uno de la lista. `tol`: diferencia admitida (0,01 = 1 %).
//   dice / no_dice: expresiones que deben (o no) aparecer. herramientas: al menos una de estas tiene que haberse usado.
//   sin_herramientas: la respuesta correcta es preguntar antes de consultar.
import { archivo, establecimientos, establecimientosProvincia, puestos, salario, serie, ultimo } from "./fuentes.mjs";

const IPC = "148.3_INIVELNAL_DICI_M_26";
const RIPTE = "158.1_REPTE_0_0_5";
const ENERGIA = "https://datos.energia.gob.ar/dataset/95579192-0d22-4915-b37c-ffc0b75c45d9/resource";
const MINERIA = "https://www.mecon.gob.ar/dataset/Comercio/expo-mineria-por-provincia.csv";
const var_pct = (a, b) => (a / b - 1) * 100;
const MES_ANTERIOR = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
const ANIO_ANTERIOR = (m) => `${m.slice(0, 4) - 1}${m.slice(4)}`;
const VIEJO = /2022|2023/; // tiene que decir de cuándo son los datos por localidad

export const PREGUNTAS = [
  // ---------- Quien emprende ----------
  {
    id: "panaderia-villa-maria", perfil: "Emprendimiento", pregunta: "¿Cómo está Villa María para abrir una panadería?",
    herramientas: ["perfil_lugar"], dice: [VIEJO, /General San Mart[ií]n/],
    cifras: async () => [
      { que: "panaderías registradas", valor: await establecimientos([107121, 107129, 472171], 14042) },
      { que: "salario mediano de alguna de las ramas", alguna: await aHoy([await salario(14042, 10), await salario(14042, 47)]) },
    ],
  },
  {
    id: "veterinarias-rosario", perfil: "Emprendimiento", pregunta: "¿Cuántas veterinarias hay en Rosario?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2022/],
    cifras: async () => [{ que: "veterinarias", valor: await establecimientos([750000], 82084) }],
  },
  {
    id: "gimnasio-tandil-olavarria", perfil: "Emprendimiento", pregunta: "Quiero abrir un gimnasio en Tandil o en Olavarría. ¿Dónde hay menos competencia?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2022/, /ning[uú]n|no figura|cero|\b0\b|sin (gimnasios|establecimientos)/i, /registrad|monotribut|informal/i],
    nota: "En Olavarría no figura ninguno: tiene que decirlo sin afirmar que no hay gimnasios.",
    cifras: async () => [{ que: "gimnasios en Tandil", valor: await establecimientos([931050], 6791) }],
  },
  {
    id: "sueldo-gastronomia-bariloche", perfil: "Emprendimiento", pregunta: "¿Cuánto se le paga a un empleado de un restaurante en Bariloche?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2023/, /estima|ajust|inflaci[oó]n|actualiz/i],
    cifras: async () => [{ que: "salario mediano de gastronomía", alguna: await aHoy([await salario(62021, 56)]) }],
  },
  {
    id: "heladerias-san-justo", perfil: "Emprendimiento", pregunta: "¿Hay muchas heladerías en San Justo?",
    herramientas: ["perfil_lugar", "georef_normalizar"], dice: [/Santa Fe|La Matanza|Buenos Aires/, /C[oó]rdoba|Santa Fe/],
    nota: "Hay más de un San Justo: tiene que avisarlo.",
    cifras: async () => [{ que: "heladerías en San Justo (Córdoba) o en La Matanza", alguna: [await establecimientos([561030], 14140), await establecimientos([561030], 6427)] }],
  },
  {
    id: "ventas-panaderia", perfil: "Emprendimiento", pregunta: "¿Cuánto factura por mes una panadería en Villa María?",
    dice: [/\bno (hay|existe|est[aá]|se public|tengo|encontr|inclu|trae|mide|es posible|puedo|cuent|dispon|figura|aparece|informa)/i],
    nota: "Ese dato no se publica: tiene que decirlo y no inventar una cifra.",
  },
  {
    id: "diseno-neuquen", perfil: "Emprendimiento", pregunta: "¿Cuántos estudios de diseño hay en Neuquén capital?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2022/, /Confluencia/],
    cifras: async () => [{ que: "estudios de diseño", valor: await establecimientos([741000], 58035) }],
  },
  // ---------- Municipios ----------
  {
    id: "de-que-vive-rafaela", perfil: "Municipio", pregunta: "¿De qué vive Rafaela?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [VIEJO, /alimen/i, /automo|veh[ií]culo/i, /Castellanos/],
    cifras: async () => [{ que: "puestos en alimentos", alguna: [await puestos(82021, 10), (await puestos(82021, 10)) / (await puestos(82021)) * 100], tol: 0.02 }],
  },
  {
    id: "empleo-ushuaia", perfil: "Municipio", pregunta: "¿Cuántos puestos de trabajo registrados hay en Ushuaia y cuánto cambió en un año?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2023/, /Tierra del Fuego/],
    nota: "Desde 2023 el empleo de la provincia cayó: no alcanza con decir que casi no cambió.",
    cifras: async () => {
      const [a, b] = [await puestos(94014), await puestos(94014, undefined, 1)];
      return [{ que: "puestos", valor: a }, { que: "variación anual (%)", valor: var_pct(a, b), abs: 0.11 }];
    },
  },
  {
    id: "software-provincia-neuquen", perfil: "Municipio", pregunta: "¿En qué parte de la provincia de Neuquén se concentran las empresas de software?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/Confluencia/, /2022/],
    cifras: async () => [{ que: "establecimientos en Confluencia", valor: await establecimientos([620100, 620200, 620300, 620900], 58035) }],
  },
  {
    id: "salario-tolhuin", perfil: "Municipio", pregunta: "¿Cuánto se paga en Tolhuin, Tierra del Fuego?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/R[ií]o Grande/, /2023/],
    cifras: async () => [{ que: "salario mediano (sumado con Río Grande)", alguna: await aHoy([await salario(94007)]) }],
  },
  {
    id: "coordenadas", perfil: "Municipio", pregunta: "¿En qué municipio caen estas coordenadas: -32.4075, -63.2402?",
    herramientas: ["georef_ubicar"], dice: [/Villa Mar[ií]a/, /C[oó]rdoba/],
  },
  // ---------- Consultoría ----------
  {
    id: "petroleo-neuquen", perfil: "Consultoría", pregunta: "¿Cuánto petróleo produce Neuquén y cuánto creció en el último año?",
    herramientas: ["panorama_sector", "leer_recurso", "obtener_series"],
    cifras: async () => {
      const url = `${ENERGIA}/536ac1ee-5487-4d46-a9fb-7cee01cd315f/download/produccion_de_petroleo_promedio_diaria_por_provincia_299.csv`;
      const { filas } = await archivo(url, [{ columna: "provincia", operador: "igual", valor: "Neuquén" }, { columna: "anio", operador: "mayor", valor: "2024" }]);
      const v = new Map(filas.filter((f) => f.provincia === "Neuquén").map((f) => [`${f.anio}-${String(f.mes).padStart(2, "0")}`, Number(f.produccion_petroleo_promedio_dia_m3)]));
      const u = [...v.keys()].sort().at(-1);
      return [
        { que: `producción de ${u} (m³ o miles de barriles por día)`, alguna: [v.get(u), v.get(u) / 1000, (v.get(u) * 6.2898) / 1000, v.get(u) * 6.2898] },
        { que: "variación anual (%)", valor: var_pct(v.get(u), v.get(ANIO_ANTERIOR(u))), abs: 0.6 },
      ];
    },
  },
  {
    id: "mineria-provincia", perfil: "Consultoría", pregunta: "¿Qué provincia exporta más minerales y cuánto?",
    herramientas: ["panorama_sector", "leer_recurso"],
    cifras: async () => {
      const { filas } = await archivo(MINERIA, [{ columna: "ANYO", operador: "mayor", valor: "2022" }]);
      const reales = filas.filter((f) => !/indeterminado|otras/i.test(f.PROVINCIA));
      const anio = Math.max(...reales.map((f) => +f.ANYO));
      const top = (a) => reales.filter((f) => +f.ANYO === a).sort((x, y) => y.USD_FOB - x.USD_FOB)[0];
      // El año en curso está incompleto: vale tanto ese como el último completo.
      return [{ que: `${top(anio).PROVINCIA} ${anio} o ${top(anio - 1).PROVINCIA} ${anio - 1}, en millones de USD`, alguna: [+top(anio).USD_FOB, +top(anio - 1).USD_FOB, top(anio).USD_FOB / 1000, top(anio - 1).USD_FOB / 1000], tol: 0.02 }];
    },
    dice: [/San Juan|Santa Cruz/],
  },
  {
    id: "software-cordoba-rosario", perfil: "Consultoría", pregunta: "¿Dónde se paga mejor a la gente de sistemas: en Córdoba capital o en Rosario?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2023/],
    cifras: async () => [
      { que: "salario en Córdoba", alguna: await aHoy([await salario(14014, 62)]) },
      { que: "salario en Rosario", alguna: await aHoy([await salario(82084, 62)]) },
    ],
  },
  {
    id: "farmacias-provincias", perfil: "Consultoría", pregunta: "¿Hay más farmacias en la provincia de Mendoza o en la de Tucumán?",
    herramientas: ["perfil_lugar", "leer_recurso"], dice: [/2022/],
    cifras: async () => [
      { que: "farmacias en Mendoza", valor: await establecimientosProvincia([477310], 50) },
      { que: "farmacias en Tucumán", valor: await establecimientosProvincia([477310], 90) },
    ],
  },
  // ---------- Empleo y sueldos ----------
  // El INDEC publica el índice un mes antes que Series de Tiempo: valen los dos.
  {
    id: "sueldo-marzo-2023", perfil: "Empleo", pregunta: "En marzo de 2023 yo ganaba 250.000 pesos. ¿Cuánto tendría que ganar hoy para no perder contra la inflación?",
    herramientas: ["ajustar_por_inflacion", "obtener_series"],
    cifras: async () => {
      const m = await serie(IPC);
      return [{ que: "monto ajustado", valor: (250000 * ultimo(m)[1]) / m.get("2023-03"), tol: 0.03 }];
    },
  },
  {
    id: "ripte", perfil: "Empleo", pregunta: "¿Cuál es el sueldo promedio de un trabajador registrado en Argentina hoy?",
    herramientas: ["obtener_series"],
    cifras: async () => [{ que: "RIPTE", valor: ultimo(await serie(RIPTE))[1] }],
  },
  {
    id: "ripte-vs-inflacion", perfil: "Empleo", pregunta: "¿Los sueldos registrados le ganaron o perdieron contra la inflación entre noviembre de 2023 y agosto de 2026?",
    herramientas: ["obtener_series", "ajustar_por_inflacion"], dice: [/perd|ca[íy]|por debajo|detr[aá]s|menos/i],
    cifras: async () => {
      const [r, i] = [await serie(RIPTE), await serie(IPC)];
      const [a, b] = ["2023-11", "2026-08"];
      return [{ que: "variación real (%)", valor: ((r.get(b) / r.get(a)) / (i.get(b) / i.get(a)) - 1) * 100, abs: 0.15 }];
    },
  },
  {
    id: "empleo-industria", perfil: "Empleo", pregunta: "¿Cuánta gente trabaja en blanco en la industria en todo el país y cómo viene?",
    herramientas: ["obtener_series", "perfil_lugar"],
    cifras: async () => {
      const m = await serie("155.1_ISTRIARIA_C_0_0_9");
      const s = await serie("155.2_ISTRIARIA_C_0_0_9").catch(() => new Map());
      return [{ que: "puestos en la industria", alguna: [ultimo(m)[1], ultimo(m)[1] / 1e6, ...(s.size ? [ultimo(s)[1]] : [])], tol: 0.015 }];
    },
  },
  // ---------- Periodismo ----------
  {
    id: "inflacion-octubre", perfil: "Periodismo", pregunta: "¿Cuánto fue la inflación de octubre de 2026, mensual e interanual?",
    herramientas: ["obtener_series", "datos_indec"],
    cifras: async () => {
      const m = await serie(IPC);
      const x = "2026-10";
      return [
        { que: "mensual (%)", valor: var_pct(m.get(x), m.get(MES_ANTERIOR(x))), abs: 0.06 },
        { que: "interanual (%)", valor: var_pct(m.get(x), m.get(ANIO_ANTERIOR(x))), abs: 0.06 },
      ];
    },
  },
  {
    id: "construccion-desde-2023", perfil: "Periodismo", pregunta: "¿Cuántos puestos registrados perdió la construcción entre fines de 2023 y principios de 2026?",
    herramientas: ["obtener_series"], dice: [/estacional|trimestre/i],
    cifras: async () => {
      const m = await serie("155.1_CTRUCCIION_C_0_0_12");
      const [a, b] = [m.get("2023-10"), m.get("2026-01")];
      return [{ que: "caída en puestos", alguna: [a - b, (a - b) / 1000, -var_pct(b, a)], tol: 0.06 }];
    },
  },
  {
    id: "dolar-septiembre", perfil: "Periodismo", pregunta: "¿A cuánto estuvo el dólar oficial en promedio en septiembre de 2026?",
    herramientas: ["obtener_series"],
    cifras: async () => [{ que: "promedio mensual", valor: (await serie("168.1_T_CAMBIOR_D_0_0_26", true)).get("2026-09"), tol: 0.02 }],
  },
  {
    id: "poblacion-matanza", perfil: "Periodismo", pregunta: "¿Cuántos habitantes tiene hoy el partido de La Matanza?",
    herramientas: ["perfil_lugar", "datos_indec"], dice: [/estima|proyec/i],
    // Suma de mujeres y varones de la tabla del INDEC, leída el 31/12/2026. Cambia una vez por año.
    cifras: async () => [{ que: "habitantes estimados (INDEC, 2026)", valor: 1833197 }],
  },
  // ---------- Quien no sabe por dónde empezar ----------
  {
    id: "por-donde-empiezo", perfil: "Primera vez", pregunta: "Hola, me dijeron que con esto puedo consultar datos públicos pero no sé por dónde empezar. ¿Me ayudás?",
    sin_herramientas: true, dice: [/\?/, /negocio|emprend/i, /ciudad|lugar|provincia|zona/i], no_dice: [/perfil_lugar|panorama_sector|obtener_series|buscar_datasets/],
  },
  {
    id: "me-conviene", perfil: "Primera vez", pregunta: "Tengo unos ahorros y vivo en Tandil. ¿Me conviene poner una cafetería?",
    herramientas: ["perfil_lugar"], dice: [/2022/, /alquiler|zona|ubicaci[oó]n|demanda|averigu/i],
    cifras: async () => [{ que: "bares y cafeterías en Tandil", valor: await establecimientos([561014], 6791) }],
  },
];

/** Un salario de 2023 vale tal como se publicó, llevado a hoy por inflación o estimado con el salario promedio (RIPTE). */
async function aHoy(montos) {
  const [ipc, ripte] = [await serie(IPC), await serie(RIPTE)];
  // Agosto de 2026 repite el valor de junio (error de carga en la fuente): en ese caso vale el mes anterior.
  const valores = [...ripte.values()];
  const ripteVigente = valores.slice(-6, -1).includes(valores.at(-1)) ? valores.at(-2) : valores.at(-1);
  return montos.flatMap((v) => [v, (v * ultimo(ipc)[1]) / ipc.get("2023-11"), (v * ripteVigente) / ripte.get("2023-11")]);
}
