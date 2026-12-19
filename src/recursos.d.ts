// Tipos de los archivos que wrangler incluye como módulos (ver [[rules]] en wrangler.toml).
declare module "*.svg" {
  const texto: string;
  export default texto;
}
declare module "*.png" {
  const datos: ArrayBuffer;
  export default datos;
}
declare module "*.ico" {
  const datos: ArrayBuffer;
  export default datos;
}
