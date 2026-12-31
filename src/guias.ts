// Preguntas guiadas (prompts de MCP): puntos de partida que las apps muestran como atajos o comandos.
// Cada una arma un pedido completo, con las herramientas en orden y qué aclarar al responder. No todas las apps muestran
// los prompts: la guía equivalente para esas está en las instrucciones del servidor (src/server.ts).
import { completable, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { fold } from "./csv.js";
import { nombreSector, PROVINCIAS, SECTOR_IDS } from "./sectores.js";

const RUBROS = [
  "almacén", "bar o cafetería", "carnicería", "centro de estética", "consultorio odontológico", "estudio contable", "estudio jurídico", "farmacia",
  "ferretería", "gimnasio", "heladería", "hotel", "inmobiliaria", "jardín maternal", "kiosco", "lavadero de autos", "librería", "panadería",
  "peluquería", "restaurante", "rotisería", "software", "supermercado", "taller mecánico", "tienda de ropa", "verdulería", "veterinaria", "vivero",
];
const INDUSTRIAS = SECTOR_IDS.map(nombreSector);

const sugerir = (opciones: string[]) => (valor: string | undefined) => {
  const v = fold(valor ?? "");
  return opciones.filter((o) => fold(o).includes(v)).slice(0, 20);
};
const mensaje = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

const REGLAS = [
  "Usá solo datos del conector datosgobar. Si falta uno, decilo: no lo completes con estimaciones propias.",
  "Escribí en español claro, sin nombres de herramientas ni códigos internos.",
  "Decí de qué fecha es cada cifra y citá la fuente con el link que trae la respuesta.",
].join("\n");

export function registrarGuias(server: McpServer) {
  server.registerPrompt(
    "por_donde_empezar",
    {
      title: "No sé por dónde empezar",
      description: "Te hace dos o tres preguntas y te propone qué consultar en los datos públicos de Argentina, según lo que necesites resolver.",
    },
    () =>
      mensaje(
        [
          "Quiero aprovechar los datos públicos de Argentina, pero no sé por dónde empezar.",
          "",
          "Primero preguntame, todo en un solo mensaje corto:",
          "1. Qué quiero resolver: abrir o hacer crecer un negocio, conocer un lugar, buscar clientes en una industria, comparar sueldos o seguir un indicador económico.",
          "2. En qué ciudad o provincia.",
          "3. En qué rubro, si hay uno.",
          "",
          "Con mi respuesta, elegí la mejor consulta, hacela y mostrame el resultado. Al final proponé dos preguntas concretas para seguir, que se puedan contestar con estos datos.",
          "",
          REGLAS,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "evaluar_un_negocio",
    {
      title: "Evaluar un negocio en un lugar",
      description: "Competencia, empleo y salarios de un rubro en una ciudad, y qué falta averiguar antes de decidir.",
      argsSchema: z.object({
        rubro: completable(z.string().describe("Qué negocio, p. ej. panadería"), sugerir(RUBROS)),
        lugar: z.string().describe("Ciudad y provincia, p. ej. Villa María, Córdoba"),
      }),
    },
    ({ rubro, lugar }) =>
      mensaje(
        [
          `Quiero evaluar un negocio de este rubro: ${rubro}. El lugar es: ${lugar}.`,
          "",
          "Consultá perfil_lugar con ese lugar y ese rubro y respondé en este orden:",
          "1. Una lectura de dos o tres oraciones: qué muestran los datos a favor y en contra.",
          "2. Competencia: cuántos hay, cuántos habitantes por cada uno y cómo se compara con la provincia y con departamentos parecidos.",
          "3. Costo de contratar: salario mediano del rubro, en pesos de hoy, aclarando que es una estimación.",
          "4. Cómo viene el empleo en el lugar y en el sector a nivel nacional.",
          "5. Qué no dicen estos datos y qué conviene averiguar en la calle antes de decidir (alquiler, zona, competidores informales, demanda).",
          "",
          "No me digas que invierta o que no invierta: ayudame a decidir con lo que hay.",
          REGLAS,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "conocer_un_lugar",
    {
      title: "Conocer la economía de un lugar",
      description: "De qué vive una ciudad o provincia, en qué se especializa, cuánto se paga y cómo cambió el empleo.",
      argsSchema: z.object({ lugar: completable(z.string().describe("Ciudad, departamento o provincia, p. ej. Rafaela, Santa Fe"), sugerir(PROVINCIAS)) }),
    },
    ({ lugar }) =>
      mensaje(
        [
          `Quiero conocer la economía de este lugar: ${lugar}.`,
          "",
          "Consultá perfil_lugar sin rubro y contame: de qué vive, en qué se especializa frente al resto del país, cuánto empleo registrado tiene y si creció o bajó, y cuánto se paga.",
          "Si la app permite gráficos, mostrá las ramas con más empleo en barras. Cerrá con dos preguntas para profundizar.",
          "",
          REGLAS,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "comparar_lugares",
    {
      title: "Comparar lugares para un rubro",
      description: "Pone lado a lado dos o más ciudades: competencia por habitante, empleo y salarios de un mismo rubro.",
      argsSchema: z.object({
        rubro: completable(z.string().describe("Qué negocio o actividad, p. ej. veterinaria"), sugerir(RUBROS)),
        lugares: z.string().describe("Dos a cuatro ciudades separadas por punto y coma, p. ej. Tandil, Buenos Aires; Río Cuarto, Córdoba"),
      }),
    },
    ({ rubro, lugares }) =>
      mensaje(
        [
          `Compará estos lugares para el rubro ${rubro}: ${lugares}.`,
          "",
          "Consultá perfil_lugar una vez por cada lugar, con el mismo rubro. Mostrá una tabla con: habitantes, establecimientos del rubro, habitantes por establecimiento, salario mediano de la rama en pesos de hoy y variación del empleo.",
          "Después decí en qué se diferencian de verdad y en qué la diferencia es chica o el dato no alcanza. No armes un puntaje.",
          "",
          REGLAS,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "buscar_clientes",
    {
      title: "Dónde hay clientes para lo que vendo",
      description: "A partir de tu servicio y tu zona, muestra qué rubros tienen más empresas y empleo donde vivís.",
      argsSchema: z.object({
        servicio: z.string().describe("Qué vendés, p. ej. diseño de sitios web"),
        lugar: z.string().describe("Ciudad o provincia donde querés vender"),
      }),
    },
    ({ servicio, lugar }) =>
      mensaje(
        [
          `Vendo esto: ${servicio}. Quiero encontrar clientes en: ${lugar}.`,
          "",
          "1. Consultá perfil_lugar sin rubro para ver qué actividades tienen más establecimientos y empleo.",
          "2. Elegí hasta tres rubros que podrían necesitar lo que vendo y explicá por qué. Esa parte es criterio tuyo, no un dato: aclaralo.",
          "3. Consultá perfil_lugar para cada uno de esos rubros y mostrame cuántos establecimientos hay y qué tamaño promedio tienen.",
          "4. Si el lugar o el servicio tienen que ver con petróleo, minería o energía, sumá panorama_sector, que trae empresas con nombre.",
          "",
          "Los datos por ciudad no traen nombres de empresas: decilo y sugerí cómo armar la lista.",
          REGLAS,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "informe_de_industria",
    {
      title: "Informe de una industria",
      description: "Producción, empleo, empresas y tendencia de petróleo y gas, minería, energía, combustibles o telecomunicaciones.",
      argsSchema: z.object({
        industria: completable(z.string().describe(`Una de: ${INDUSTRIAS.join(", ")}`), sugerir(INDUSTRIAS)),
        provincia: completable(z.string().optional().describe("Opcional: solo una provincia"), sugerir(PROVINCIAS)),
      }),
    },
    ({ industria, provincia }) =>
      mensaje(
        [
          `Quiero un informe corto de esta industria: ${industria}${provincia ? `, en ${provincia}` : ", en todo el país"}.`,
          "",
          "Consultá panorama_sector. Empezá por el hallazgo más importante, seguí con tres o cuatro cifras con su variación y cerrá con las empresas principales, si los datos las traen.",
          "Si hay series en el tiempo y la app permite gráficos, hacé uno.",
          "",
          REGLAS,
        ].join("\n"),
      ),
  );
}
