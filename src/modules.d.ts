// wrangler.jsonc の rules で *.client.js を文字列として取り込む
declare module "*.client.js" {
  const source: string;
  export default source;
}
// 同じく、*.png をそのままの中身で取り込む
declare module "*.png" {
  const image: ArrayBuffer;
  export default image;
}
