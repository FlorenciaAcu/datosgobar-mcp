// De cómo nombra la gente un negocio ("panadería", "software", "gimnasio") a los códigos CLAE de 6 dígitos de los datos.
// El nomenclador usa términos formales y su texto engaña al buscar: "heladería" aparece en actividades que la excluyen.
// Por eso los rubros más consultados están escritos a mano y el resto se busca en el texto, sin las exclusiones.
import { fold } from "./csv.js";

export interface Actividad {
  clae6: string;
  clae6_desc: string;
  clae2: string;
  clae2_desc: string;
  letra: string;
  letra_desc: string;
}

/** Primero los más específicos: lo que ya coincidió no se vuelve a leer ("lavadero de autos" no suma lavanderías). */
const SINONIMOS: [RegExp, string][] = [
  [/\blava(dero|deros|do)?s? de (auto|coche|vehiculo)s?\b|\bcar wash\b/, "452101"],
  [/\bestacion(es)? de servicios?\b|\bnafteras?\b/, "473000"],
  [/\b(casa|venta|local|tienda|articulo)s? de (mascota|animale)s?\b|\bpet ?shops?\b|\bforrajerias?\b/, "477470"],
  [/\b(casa|local|tienda|venta|articulo)s? de deportes?\b|\barticulos deportivos\b|\bbicicleterias?\b/, "476310"],
  [/\bropa (de|para) (bebe|nino|nene)s?\b|\bindumentaria infantil\b/, "477130"],
  [/\b(jardin(es)? maternal(es)?|guarderias?)\b/, "851010"],
  [/\b(agencias?|empresas?) de viajes?\b|\bturismo\b/, "791100 791200"],
  [/\bcomida(s)? para llevar\b|\brotiserias?\b|\bpizzerias?\b|\bempanadas?\b|\bdelivery\b|\bviandas?\b/, "561020"],
  [/\bcomida rapida\b|\bfast ?food\b|\bhamburgueserias?\b/, "561013"],
  [/\bcaterings?\b/, "562010"],
  [/\bfiambrerias?\b/, "472112"],
  [/\bpastas frescas\b|\bfabricas? de pastas\b/, "107410"],
  [/\b(panaderias?|panificador(a|as)|panificados|confiterias?|pan artesanal)\b/, "107121 107129 472171"],
  [/\bheladerias?\b|\bhelados?\b/, "561030"],
  [/\b(farmacias?)\b/, "477310"],
  [/\bperfumerias?\b|\bcosmeticos?\b/, "477320"],
  [/\bcarnicerias?\b/, "472130"],
  [/\bpollerias?\b/, "472140"],
  [/\bpescaderias?\b/, "472150"],
  [/\bverdulerias?\b|\bfruterias?\b/, "472160"],
  [/\bkioscos?\b|\bquioscos?\b|\bmaxikioscos?\b|\bdrugstores?\b/, "471190"],
  [/\balmacen(es)?\b|\bdieteticas?\b|\bdespensas?\b/, "472120"],
  [/\bsupermercados?\b/, "471120 471130"],
  [/\bautoservicios?\b|\bminimercados?\b/, "471130"],
  [/\bvinotecas?\b|\bvinerias?\b/, "472200"],
  [/\bgastronomicos?\b|\bgastronomia\b/, "561011 561012 561013 561014 561019 561020 561030"],
  [/\brestaurantes?\b|\brestoranes?\b|\brestoran\b|\bparrillas?\b/, "561011 561012 561019"],
  [/\b(bar|bares|cafe|cafes|cafeterias?|cervecerias?|pubs?)\b/, "561014"],
  [/\bbarberias?\b|\bpeluquerias?\b/, "960201"],
  [/\b(centros? de )?estetica\b|\bspas?\b|\bmanicura\b|\bdepilacion\b|\bsalon(es)? de belleza\b/, "960202 960910"],
  [/\bgimnasios?\b|\bpilates\b|\byoga\b|\bcrossfit\b/, "931050"],
  [/\bveterinarias?\b|\bveterinarios?\b/, "750000"],
  [/\bferreterias?\b/, "475230"],
  [/\bcorralon(es)?\b|\bmateriales (de|para la) construccion\b/, "475290"],
  [/\bpinturerias?\b/, "475240"],
  [/\bpapelerias?\b|\bartes? de libreria\b|\blibrerias?\b/, "476110 476130"],
  [/\bzapaterias?\b|\bcalzados?\b|\bzapatillerias?\b|\bzapatillas?\b/, "477220 477230"],
  [/\bropa\b|\bindumentaria\b|\bboutiques?\b|\bprendas de vestir\b/, "477110 477120 477130 477140 477150 477190"],
  [/\bopticas?\b/, "477410"],
  [/\bjoyerias?\b|\brelojerias?\b/, "477420"],
  [/\bmueblerias?\b|\bmuebles\b/, "475410"],
  [/\bjugueterias?\b|\bcotillon(es)?\b/, "476400"],
  [/\bbazar(es)?\b/, "475440"],
  [/\bviveros?\b|\bflorerias?\b/, "477440"],
  [/\bcelulares\b|\btelefonia\b/, "474020"],
  [/\breparacion de (computadoras|pc|notebooks?)\b|\bservicio tecnico\b/, "951100"],
  [/\bcomputacion\b|\bcomputadoras\b|\binsumos informaticos\b/, "474010"],
  [/\belectrodomesticos\b/, "475300"],
  [/\b(consultorio )?odontolog(ia|ico|icos|o|os)\b|\bdentistas?\b/, "862200"],
  [/\bkinesiolog(ia|os?)\b|\bfisioterapia\b|\brehabilitacion\b/, "869010"],
  [/\bpsicolog(ia|os?)\b/, "869090"],
  [/\blaboratorios?( de analisis( clinicos)?)?\b/, "863110"],
  [/\bconsultorios?( medicos?)?\b|\bmedicos?\b/, "862110"],
  [/\bhotel(es|eria)?\b|\bhosterias?\b/, "551022 551023"],
  [/\bhostels?\b|\bcabanas?\b|\balojamientos?( turisticos?)?\b|\bairbnb\b/, "551022 551023 551090"],
  [/\binmobiliarias?\b/, "682091"],
  [/\bcontadora?s?\b|\bestudios? contables?\b|\bcontable\b/, "692000"],
  [/\babogad(o|a)s?\b|\bestudios? juridicos?\b/, "691001"],
  [/\bescriban(o|a|os|as|ia|ias)\b/, "691002"],
  [/^taller(es)?$|\btaller(es)? (mecanicos?|de (autos?|chapa|motos?))\b|\bmecanicos?\b|\bgomerias?\b/, "452210 452220 452300 452401 452500 452600 452700 452800 452910 452990"],
  [/\brepuestos\b|\bautopartes\b/, "453210 453220 453291 453292"],
  [/\bconcesionarias?\b|\bventa de autos\b/, "451110 451210"],
  [/\blavanderias?\b|\blaverap\b|\btintorerias?\b|\blavaderos? de ropa\b/, "960101 960102"],
  [/\belectricistas?\b|\binstalaciones electricas\b/, "432190"],
  [/\bgasistas?\b|\bplomer(o|os|ia)\b/, "432200"],
  [/\bpintor(es)?\b/, "433040"],
  [/\bempresas? constructoras?\b|\bconstructoras?\b/, "410011 410021"],
  [/\bestudios? de arquitectura\b|\barquitect(o|a|os|as|ura)\b/, "711001 711009"],
  [/\bdiseno( grafico| web| de interiores)?\b|\bdisenador(a|es)?\b/, "741000"],
  [/\bimprentas?\b|\bgraficas?\b/, "181109 181200"],
  [/\bfotograf(ia|o|a|os)\b/, "742000"],
  [/\b(agencias? de )?(publicidad|marketing)\b/, "731001 731009"],
  [/\bmudanzas?\b/, "492210"],
  [/\bfletes?\b|\bfleteros?\b/, "492280"],
  [/\bremis(es|eria|erias)?\b|\btaxis?\b/, "492120"],
  [/\bcerveza artesanal\b|\bfabricas? de cerveza\b/, "110300"],
  [/\bservicios? de limpieza\b|\bempresas? de limpieza\b/, "812010"],
  [/\bsoftware\b|\bprogramacion\b|\bdesarrollo web\b|\bsistemas\b|\binformatica\b|\bempresas? de tecnologia\b|\bit\b/, "620100 620200 620300 620900"],
  [/\bidiomas?\b|\b(instituto|academia)s? de ingles\b/, "854910"],
  [/\bapoyo escolar\b/, "855000"],
  [/\bfunerarias?\b|\bcocherias?\b/, "960300"],
];

/** Rubros que la gente nombra de una forma y se registran de varias: qué más mirar para no subestimar la competencia. */
const CERCANAS: Record<string, string> = {
  "561014": "561011 561012 561013 561019", // cafeterías y bares
  "561030": "561014 561019",
  "931050": "931010 931020 931090 854950", // gimnasios
  "750000": "477470", // veterinarias
  "960201": "960202 960910",
  "960202": "960201",
  "107129": "472172 472190", // panaderías
  "620100": "631110 631120 631190 631200",
  "741000": "731009 711009",
  "477310": "477320",
};
export function cercanasA(actividades: Actividad[], nomenclador: Actividad[]): Actividad[] {
  const propias = new Set(actividades.map((a) => a.clae6));
  const codigos = new Set(actividades.flatMap((a) => CERCANAS[a.clae6]?.split(" ") ?? []).filter((c) => !propias.has(c)));
  return nomenclador.filter((a) => codigos.has(a.clae6));
}

/** Sectores completos: si el pedido es solo esto, se toman todas las actividades de la letra. */
const LETRAS: [RegExp, string][] = [
  [/^(agro|agricultura|ganaderia|campo|sector agropecuario|agropecuario)$/, "A"],
  [/^(mineria|minas|petroleo|petroleo y gas)$/, "B"],
  [/^(industria|industrias|industria manufacturera|fabricas|manufactura)$/, "C"],
  [/^(construccion|obras)$/, "F"],
  [/^(comercio|comercios)$/, "G"],
  [/^(transporte|logistica|transporte y logistica)$/, "H"],
  [/^(hoteleria y gastronomia|hoteles y restaurantes)$/, "I"],
  [/^(educacion|ensenanza)$/, "P"],
  [/^(salud)$/, "Q"],
];

const VACIAS = new Set(
  "a al con de del el en la las lo los o para por un una unas uno unos y e mi abrir poner montar negocio negocios local locales tienda tiendas empresa empresas emprendimiento emprendimientos rubro sector casa servicio servicios venta ventas".split(" "),
);

/** La descripción sin lo que excluye: "(No incluye heladerías 561030)", "excepto los de peluquería". */
const sinExclusiones = (d: string) =>
  fold(d)
    .replace(/\(?no incluye[^)]*\)?/g, " ")
    .replace(/,? excepto[^(,]*/g, " ");

/** Raíz simple para que "imprentas" encuentre "imprenta" y "textiles", "textil". */
const raiz = (p: string) => (p.length > 4 ? p.replace(/(es|s)$/, "") : p);

export interface RubroInterpretado {
  actividades: Actividad[];
  /** Cómo se llegó a esos códigos, para que quien pregunta pueda corregirlo. */
  criterio: "códigos indicados" | "rubro conocido" | "sector completo" | "búsqueda en el nomenclador";
  /** El rubro quedó demasiado amplio: hay que elegir entre estas opciones. */
  opciones?: Actividad[];
}

/** Más actividades que estas dejan de ser un rubro: conviene elegir. */
const MAX_ACTIVIDADES = 12;

export function interpretarRubro(rubro: string | undefined, codigos: string[] | undefined, nomenclador: Actividad[]): RubroInterpretado {
  const porCodigo = new Map(nomenclador.map((a) => [a.clae6, a]));
  const deCodigos = (cs: string[]) => [...new Set(cs)].map((c) => porCodigo.get(c.trim().replace(/^0+/, ""))).filter((a): a is Actividad => !!a);
  if (codigos?.length) return { actividades: deCodigos(codigos), criterio: "códigos indicados" };

  let texto = fold(rubro ?? "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (/^\d{5,6}$/.test(texto)) return { actividades: deCodigos([texto]), criterio: "códigos indicados" };
  const letra = LETRAS.find(([re]) => re.test(texto))?.[1];
  if (letra) return { actividades: nomenclador.filter((a) => a.letra === letra), criterio: "sector completo" };

  const hallados: string[] = [];
  for (const [re, cs] of SINONIMOS) {
    if (!re.test(texto)) continue;
    hallados.push(...cs.split(" "));
    texto = texto.replace(new RegExp(re, "g"), " ");
  }
  if (hallados.length) return { actividades: deCodigos(hallados), criterio: "rubro conocido" };

  const palabras = texto.split(" ").filter((p) => p && !VACIAS.has(p)).map(raiz);
  if (!palabras.length) return { actividades: [], criterio: "búsqueda en el nomenclador" };
  const buscar = (ps: string[]) => {
    const res = ps.map((p) => new RegExp(`\\b${p}`));
    return nomenclador.filter((a) => {
      const d = sinExclusiones(a.clae6_desc);
      return res.every((re) => re.test(d));
    });
  };
  // Si la palabra no está, su principio: "aserradero" encuentra "aserrado".
  let coinciden = buscar(palabras);
  if (!coinciden.length && palabras.some((p) => p.length > 7)) coinciden = buscar(palabras.map((p) => p.slice(0, 7)));
  if (coinciden.length > MAX_ACTIVIDADES) return { actividades: [], opciones: coinciden, criterio: "búsqueda en el nomenclador" };
  return { actividades: coinciden, criterio: "búsqueda en el nomenclador" };
}
