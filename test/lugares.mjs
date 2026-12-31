// Prueba de perfil_lugar y de las preguntas guiadas, contra las APIs reales. Las cifras esperadas de 2022 y 2023 se calcularon
// aparte, desde los archivos crudos. Con una URL como argumento prueba esa versión: node test/lugares.mjs https://…/mcp
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = process.argv[2];
const client = new Client({ name: "prueba-lugares", version: "1.0.0" });
await client.connect(
  url
    ? new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { "x-datosgobar-prueba": "1" } } })
    : new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) }),
);
let fallas = 0;
const check = (ok, que) => {
  if (!ok) fallas++;
  console.log(`${ok ? "OK  " : "FAIL"} ${que}`);
};
const perfil = async (args) => {
  const r = await client.callTool({ name: "perfil_lugar", arguments: args }, { timeout: 120_000 });
  if (r.isError) return { error: r.content[0].text };
  return { ...JSON.parse(r.content[0].text), largo: r.content[0].text.length };
};

const vm = await perfil({ lugar: "Villa María", rubro: "panadería" });
if (vm.error || vm.no_disponibles) console.log(vm.error ?? vm.no_disponibles);
check(vm.lugar?.codigo_departamento_indec === 14042 && /Alberti/.test(vm.lugar.otras_coincidencias?.join()), "Villa María: toma la de Córdoba y avisa que hay otra en Buenos Aires");
check(/General San Martín/.test(vm.lugar?.alcance ?? ""), "Villa María: aclara que los datos son del departamento");
if (vm.competencia?.anio === 2022) check(vm.competencia.establecimientos === 38 && vm.competencia.empleo_registrado === 118, "panaderías: 38 establecimientos y 118 empleos en 2022");
if (vm.empleo?.periodo === "2023-11") {
  const rama = vm.empleo.ramas_del_rubro.find((r) => r.clae2 === "10");
  check(rama?.puestos === 3350 && rama.variacion_anual_pct === 3.2, "empleo: 3.350 puestos en alimentos, +3,2 % en un año");
  check(vm.salarios?.ramas_del_rubro.find((r) => r.clae2 === "10")?.mediana_bruta === 616962, "salarios: mediana de $616.962 en alimentos");
}
check(!vm.no_disponibles && vm.tendencia_nacional && vm.tendencia_de_la_provincia, "perfil completo: ningún bloque faltó");
check(vm.largo < 9000, `la respuesta es corta (${vm.largo} caracteres)`);
check(!JSON.stringify(vm).includes("-99"), "no muestra datos reservados como número");

const casos = [
  [{ lugar: "ciudad de Mendoza" }, 50007], [{ lugar: "Bariloche" }, 62021], [{ lugar: "Mar del Plata" }, 6357], [{ lugar: "San Martín" }, 6371],
  [{ lugar: "Palermo" }, 2098], [{ lugar: "Neuquén", nivel: "departamento" }, 58035], [{ lugar: "Villa María, Buenos Aires" }, 6021],
];
for (const [args, codigo] of casos) check((await perfil(args)).lugar?.codigo_departamento_indec === codigo, `ubica ${args.lugar} (${codigo})`);

const caba = await perfil({ lugar: "Ciudad de Buenos Aires", rubro: "veterinaria" });
check(caba.lugar?.nivel === "provincia" && caba.competencia?.establecimientos > 0 && caba.salarios?.ramas_del_rubro?.[0]?.mediana_bruta > 0, "CABA: suma las comunas y trae los salarios de la ciudad");
const tolhuin = await perfil({ lugar: "Tolhuin", rubro: "panadería" });
check(/Río Grande/.test(tolhuin.lugar?.alcance_empleo_y_salarios ?? "") && tolhuin.empleo?.puestos_privados_registrados > 1000, "Tolhuin: usa el empleo sumado con Río Grande y lo aclara");
const provincia = await perfil({ lugar: "Neuquén", rubro: "software" });
check(provincia.competencia?.departamentos_con_mas?.[0]?.departamento === "Confluencia" && /no se puede calcular/.test(provincia.salarios?.aviso ?? ""), "provincia: ordena departamentos y explica por qué no hay un salario único");
check(/No encontré/.test((await perfil({ lugar: "Xyzzy" })).error ?? ""), "lugar inexistente: lo dice");
check(/codigos_clae/.test((await perfil({ lugar: "Tandil", rubro: "qwertyuiop" })).rubro?.aviso ?? ""), "rubro desconocido: responde del lugar y dice cómo seguir");

const { prompts } = await client.listPrompts();
check(prompts.length === 6 && prompts.every((p) => p.title && p.description), "preguntas guiadas: seis, con título y descripción");
const guia = await client.getPrompt({ name: "evaluar_un_negocio", arguments: { rubro: "panadería", lugar: "Villa María, Córdoba" } });
check(/panadería/.test(guia.messages[0].content.text) && /perfil_lugar/.test(guia.messages[0].content.text), "evaluar_un_negocio: arma el pedido con el rubro y el lugar");
const sugerencias = await client.complete({ ref: { type: "ref/prompt", name: "evaluar_un_negocio" }, argument: { name: "rubro", value: "vet" } });
check(sugerencias.completion.values.includes("veterinaria"), "evaluar_un_negocio: sugiere rubros al escribir");
const { tools } = await client.listTools();
const nombres = new Set(tools.map((t) => t.name));
for (const p of prompts) {
  const args = Object.fromEntries((p.arguments ?? []).map((a) => [a.name, "Minería"]));
  const t = (await client.getPrompt({ name: p.name, arguments: args })).messages[0].content.text;
  check((t.match(/\b[a-z]+_[a-z]+\b/g) ?? []).every((n) => nombres.has(n)), `${p.name}: solo nombra herramientas que existen`);
}
await client.close();
console.log(fallas ? `\n${fallas} comprobación(es) fallaron` : "\nTodo bien");
process.exit(fallas ? 1 : 0);
