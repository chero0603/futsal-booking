// 場所（緯度と経度）: 文から読む、距離を測る（docs/booking.md「施設をさがす」）
export type Point = { lat: number; lng: number };

const EARTH_RADIUS = 6371;
/** 2 つの場所の、まっすぐな距離（km。100m の刻み） */
export function distance(a: Point, b: Point): number {
  const rad = (degree: number) => (degree * Math.PI) / 180;
  const half = (from: number, to: number) => Math.sin(rad(to - from) / 2) ** 2;
  const chord = half(a.lat, b.lat) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * half(a.lng, b.lng);
  return Math.round(2 * EARTH_RADIUS * Math.asin(Math.sqrt(chord)) * 10) / 10;
}

/** 距離の文。現在地は約 1km の粗さなので、1km に満たない所は、細かい数字を出さない */
export const distanceText = (km: number) =>
  km < 1 ? "約 1km 以内" : `約 ${km < 10 ? km.toFixed(1) : Math.round(km)}km`;

/**
 * 地図のサービスで写した緯度と経度を読む（「35.68124, 139.76712」「35.68124° N, 139.76712° E」など。緯度が先）。
 * 約 1m の細かさにそろえる。小数が 3 桁に満たないもの（100m より粗い）と、日本の外は null
 */
export function readPoint(text: string): Point | null {
  const numbers = [...text.normalize("NFKC").matchAll(/\d+\.\d{3,}/g)].map(([number]) =>
    Number(Number(number).toFixed(5)),
  );
  const [lat = 0, lng = 0, ...others] = numbers;
  const isInJapan = lat > 20 && lat < 46 && lng > 122 && lng < 154;
  return isInJapan && others.length === 0 ? { lat, lng } : null;
}
/** 位置の文。readPoint が読める形（終わりの 0 も書く） */
export const pointText = ({ lat, lng }: Point) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/**
 * 現在地を読む。小数第 2 位（約 1km の粗さ）に丸めたものだけを受け取り、それより細かければ null
 * （丸めるのは、ブラウザの中。src/client/location.client.js）
 */
export function readRoughPoint(text: string): Point | null {
  const found = text.match(/^(-?\d{1,2}\.\d\d), (-?\d{1,3}\.\d\d)$/);
  return found && { lat: Number(found[1]), lng: Number(found[2]) };
}

/** 地図のサービス（Google マップ）で、施設の場所を開くリンク。位置を登録していなければ、住所でさがす */
export const mapUrl = ({ point, address }: { point: Point | null; address: string }) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(point ? pointText(point) : address)}`;
