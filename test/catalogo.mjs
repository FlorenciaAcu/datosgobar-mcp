// Prueba de la copia del catálogo (src/catalogo.ts) sin red: un KV de mentira con cuatro datasets y un datos.gob.ar que
// responde lo que cada caso necesita. Recorre el conector completo, como lo llama el Worker.
import assert from "node:assert/strict";
import { prepararCatalogo } from "../dist/catalogo.js";
import { leerCopia, tipoMime, usarEspejo } from "../dist/espejo.js";
import { handleMcpRequest } from "../dist/handler.js";

const dataset = (name, title, notes, tema, recursos, extra = {}) => ({
  id: `uuid-${name}`, name, title, notes, tags: [], extras: [],
  organization: { name: "secretaria-de-energia", title: "Secretaría de Energía" },
  groups: [{ name: tema, display_name: tema.toUpperCase() }],
  metadata_modified: "2026-12-30T10:00:00", metadata_created: "2026-12-10T10:00:00",
  resources: recursos.map(([id, format]) => ({ id, format, name: `Archivo ${id}`, url: `https://infra.datos.gob.ar/${id}`, description: "" })),
  ...extra,
});
const PAQUETES = [
  dataset("precios-en-surtidor", "Precios en surtidor", "Precios de combustibles por estación", "energia", [["r1", "CSV"], ["r2", "XLSX"]], { dataset_accrualPeriodicity: "R/P1D" }),
  dataset("gastos-de-personal", "Gastos de personal", "Planta permanente", "economia", [["r3", "CSV"]], { organization: null }),
  dataset("exportacion-de-litio", "Exportación de litio", "Toneladas exportadas", "energia", [["r4", "PDF"]], { metadata_modified: "2026-12-31T10:00:00" }),
  dataset("produccion-de-gas", "Producción de gas", "Metros cúbicos por mes", "energia", [["r5", "CSV"]]),
];
const kv = (fecha) => {
  const claves = prepararCatalogo(PAQUETES, fecha);
  return { get: async (k) => structuredClone(claves[k] ?? null), getWithMetadata: async () => ({ value: null, metadata: null }) };
};

let pedidos = 0;
const portal = (status, cuerpo = {}) => {
  pedidos = 0;
  globalThis.fetch = async () => (pedidos++, Response.json(cuerpo, { status }));
};
async function llamar(name, args, pais) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  // En Workers, cf sobrevive a clone(); en Node hay que copiarlo a mano.
  const conPais = (q) => {
    const clonar = q.clone.bind(q);
    return Object.defineProperties(q, { cf: { value: { country: pais } }, clone: { value: () => conPais(clonar()) } });
  };
  conPais(request);
  const texto = await (await handleMcpRequest(request)).text();
  const { result } = JSON.parse(texto.startsWith("{") ? texto : texto.split("\n").find((l) => l.startsWith("data: ")).slice(6));
  const [principal, ...avisos] = result.content.map((c) => c.text);
  return { error: result.isError === true, texto: principal, datos: result.isError ? null : JSON.parse(principal), avisos: avisos.join("\n") };
}
const ids = (r) => r.datos.resultados.map((x) => x.id);

// Sin copia guardada, el error del portal llega como hasta ahora, y no se confunde con un dataset que no existe.
usarEspejo({ get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }) });
portal(502);
let r = await llamar("ver_dataset", { id: "precios-en-surtidor" }, "US");
assert.ok(r.error && /respondió 502/.test(r.texto) && !/No encontré/.test(r.texto));

// Fuera de Argentina: responde la copia, con su fecha y sin consultar al portal.
usarEspejo(kv(new Date().toISOString()));
portal(502);
r = await llamar("buscar_datasets", { consulta: "precio surtidores" }, "US");
assert.deepEqual(ids(r), ["precios-en-surtidor"]);
assert.deepEqual(r.datos.resultados[0].formatos, ["CSV", "XLSX"]);
assert.match(r.avisos, new RegExp(`copia del catálogo.*${new Date().toISOString().slice(0, 10)}`));
assert.ok(!/atrasada/.test(r.avisos));
assert.deepEqual(ids(await llamar("buscar_datasets", { consulta: "gas" }, "US")), ["produccion-de-gas"], "'gas' no coincide con 'gastos'");
assert.deepEqual(ids(await llamar("buscar_datasets", { consulta: "exportaciones de litio" }, "US")), ["exportacion-de-litio"]);
assert.deepEqual(ids(await llamar("buscar_datasets", { consulta: "personal marciano" }, "US")), ["gastos-de-personal"], "si faltan palabras, sirven los que tienen alguna");
assert.deepEqual(ids(await llamar("buscar_datasets", { consulta: "zzzz" }, "US")), []);
assert.equal(ids(await llamar("buscar_datasets", { orden: "recientes" }, "US"))[0], "exportacion-de-litio");
r = await llamar("buscar_datasets", { tema: "energia", formato: "csv", limite: 1, pagina: 2 }, "US");
assert.equal(r.datos.total, 2);
assert.equal(r.datos.resultados.length, 1);
r = await llamar("listar_catalogo", { tipo: "temas" }, "US");
assert.deepEqual(r.datos, [{ nombre: "energia", titulo: "ENERGIA", datasets: 3 }, { nombre: "economia", titulo: "ECONOMIA", datasets: 1 }]);
r = await llamar("listar_catalogo", { tipo: "organismos" }, "US");
assert.equal(r.datos[0].datasets, 3);
for (const id of ["precios-en-surtidor", "uuid-precios-en-surtidor"]) {
  r = await llamar("ver_dataset", { id }, "US");
  assert.equal(r.datos.id, "precios-en-surtidor");
  assert.equal(r.datos.periodicidad, "R/P1D");
  assert.deepEqual(r.datos.recursos.map((x) => [x.id, x.formato, x.descarga]), [["r1", "CSV", "https://infra.datos.gob.ar/r1"], ["r2", "XLSX", "https://infra.datos.gob.ar/r2"]]);
}
r = await llamar("ver_dataset", { id: "no-existe" }, "US");
assert.ok(r.error && /No encontré.*buscar_datasets/.test(r.texto));
r = await llamar("leer_recurso", { recurso_id: "r4" }, "US");
assert.ok(r.error && /El recurso es PDF/.test(r.texto), "leer_recurso encuentra el recurso en la copia");
assert.equal(pedidos, 0, "fuera de Argentina no se consulta al portal");

// Desde Argentina: primero el portal; la copia solo si está caído. Un 404 es una respuesta, no una caída.
portal(200, { result: { count: 1, results: [{ name: "en-vivo", title: "En vivo" }] } });
r = await llamar("buscar_datasets", { consulta: "en vivo" }, "AR");
assert.deepEqual([ids(r), r.avisos, pedidos], [["en-vivo"], "", 1]);
portal(502);
r = await llamar("buscar_datasets", { consulta: "surtidor" }, "AR");
assert.deepEqual([ids(r), pedidos], [["precios-en-surtidor"], 1]);
assert.match(r.avisos, /copia del catálogo/);
portal(404, { error: { message: "No encontrado" } });
r = await llamar("ver_dataset", { id: "gastos-de-personal" }, "AR");
assert.ok(r.error && /No encontré/.test(r.texto));

// Content-Type de las copias: Energía manda una dirección de iana.org en lugar del tipo.
assert.equal(tipoMime("https://www.iana.org/assignments/media-types/text/csv"), "text/csv");
assert.equal(tipoMime("text/csv; charset=utf-8"), "text/csv; charset=utf-8");
assert.equal(tipoMime("https://example.com/otra"), undefined);
assert.equal(tipoMime(undefined), undefined);
usarEspejo({
  get: async () => null,
  getWithMetadata: async () => ({
    value: new Blob(["a,b"]).stream().pipeThrough(new CompressionStream("gzip")),
    metadata: { descargado: "2026-12-31", ct: "https://www.iana.org/assignments/media-types/text/csv" },
  }),
});
const copia = await leerCopia("https://datos.energia.gob.ar/x.csv");
assert.deepEqual([copia.headers.get("content-type"), await copia.text()], ["text/csv", "a,b"]);

console.log("Copia del catálogo: todas las pruebas pasaron");
