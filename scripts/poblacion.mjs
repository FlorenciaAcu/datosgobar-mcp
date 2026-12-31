// Regenera src/poblacion.ts: habitantes por departamento según las estimaciones del INDEC, 2022 a 2030.
// Se guardan en el repositorio porque son proyecciones que casi no cambian, y así perfil_lugar no depende del token del INDEC.
// Lee la tabla a través del conector publicado (que ya tiene el token): node scripts/poblacion.mjs
import { writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const TABLA = "estimaciones_poblacion_departamento_2022_2035";
const DESDE = 2022;
const HASTA = 2030;
const client = new Client({ name: "datosgobar-poblacion", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(process.env.CONECTOR_URL ?? "https://datos.florenciaux.com/mcp"), {
    requestInit: { headers: { "x-datosgobar-prueba": "1" } },
  }),
);

const porDepto = new Map();
for (let anio = DESDE; anio <= HASTA; anio++) {
  for (const sexo of ["1", "2"]) {
    const res = await client.callTool({
      name: "datos_indec",
      arguments: {
        tabla: TABLA,
        filtros: [
          { columna: "fecha", operador: "igual", valor: String(anio) },
          { columna: "sexo_cod", operador: "igual", valor: sexo },
        ],
        columnas: ["departamento_cod", "poblacion"],
        limite: 1000,
      },
    });
    if (res.isError) throw new Error(res.content[0].text);
    const { filas, total_que_cumple_los_filtros: total } = JSON.parse(res.content[0].text);
    if (filas.length !== total) throw new Error(`Faltan filas de ${anio}: ${filas.length} de ${total}`);
    for (const f of filas) {
      const c = Number(f.departamento_cod);
      if (!porDepto.has(c)) porDepto.set(c, Array(HASTA - DESDE + 1).fill(0));
      porDepto.get(c)[anio - DESDE] += Number(f.poblacion);
    }
  }
}
await client.close();
const filas = [...porDepto].sort((a, b) => a[0] - b[0]).map(([c, v]) => `  ${c}: [${v.join(", ")}],`);
writeFileSync(
  new URL("../src/poblacion.ts", import.meta.url),
  `// Generado por scripts/poblacion.mjs. No editar a mano.
// Habitantes estimados por departamento (código INDEC sin cero inicial), un valor por año desde ${DESDE}.
// Fuente: INDEC, tabla ${TABLA} del Catálogo API-INDEC (api.indec.gob.ar), licencia CC BY-SA 4.0.
export const POBLACION_DESDE = ${DESDE};
export const POBLACION: Record<number, number[]> = {
${filas.join("\n")}
};
`,
);
console.log(`${porDepto.size} departamentos, ${DESDE} a ${HASTA}`);
