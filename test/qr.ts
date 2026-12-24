// QR の絵を読み戻す、小さな読み取り器（test/checkin-qr.test.ts と e2e/28-checkin.mjs）。紙に印刷した QR をスマホが読むのと同じ順に、
// 白黒のマスから、マスクを外し、並びを戻し、誤り訂正の符号が合うことを確かめて、文字を取り出す。汚れた QR は直さない。
// 読めるのは、誤り訂正が M の、57 マス（版 10）までの QR（JIS X 0510 / ISO/IEC 18004）
import assert from "node:assert/strict";

/** 誤り訂正 M のときの、版（1〜10）ごとの、1 組の訂正の符号の数と、組ごとのデータの数 */
const BLOCKS: [number, number[]][] = [
  [10, [16]],
  [16, [28]],
  [26, [44]],
  [18, [32, 32]],
  [24, [43, 43]],
  [16, [27, 27, 27, 27]],
  [18, [31, 31, 31, 31]],
  [22, [38, 38, 39, 39]],
  [22, [36, 36, 36, 37, 37]],
  [26, [43, 43, 43, 43, 44]],
];
/** 版ごとの、位置合わせの模様の中心 */
const CENTERS = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
/** 形式の情報（15 ビット）に掛けてある模様 */
const FORMAT_MASK = 0b101010000010010;
/** データに掛けてあるマスクの式（番号の順。y が行、x が列） */
const MASKS: ((y: number, x: number) => number)[] = [
  (y, x) => (y + x) % 2,
  (y) => y % 2,
  (_, x) => x % 3,
  (y, x) => (y + x) % 3,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2,
  (y, x) => ((y * x) % 2) + ((y * x) % 3),
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2,
  (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2,
];
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
const toNumber = (bits: boolean[]) => bits.reduce((n, bit) => n * 2 + Number(bit), 0);

/** GF(256) の、2 倍（α を掛ける） */
const double = (n: number) => (n < 128 ? n * 2 : (n * 2) ^ 0b100011101);
/** データと訂正の符号の並びが、誤りなく合っているか（α の 0〜count-1 乗を入れると、どれも 0 になる） */
function isIntact(bytes: number[], count: number) {
  return range(0, count).every((power) => {
    let sum = 0;
    for (const byte of bytes) {
      for (let i = 0; i < power; i += 1) sum = double(sum);
      sum ^= byte;
    }
    return sum === 0;
  });
}

/** データを置かないマス（目印・位置合わせ・目盛り・形式と版の情報）か */
function isReserved(size: number, version: number, y: number, x: number) {
  if ((y < 9 && (x < 9 || x >= size - 8)) || (y >= size - 8 && x < 9) || y === 6 || x === 6) return true;
  if (version >= 7 && ((y < 6 && x >= size - 11) || (x < 6 && y >= size - 11))) return true;
  const centers = CENTERS[version - 1] ?? [];
  const near = (at: number) => centers.find((center) => Math.abs(center - at) <= 2);
  const [cy, cx] = [near(y), near(x)];
  const last = centers.at(-1);
  // 3 つの目印と重なる所には、位置合わせを置かない
  return cy !== undefined && cx !== undefined && !(cy === 6 && (cx === 6 || cx === last)) && !(cx === 6 && cy === last);
}

/** 右下から、2 列ずつ、上と下へ交互に進む順に、データのマスを読む */
function readBits(rows: boolean[][], version: number, mask: (y: number, x: number) => number) {
  const size = rows.length;
  const bits: boolean[] = [];
  const rights = range(0, size).filter((x) => (x > 6 ? x % 2 === 0 : x % 2 === 1));
  for (const [i, right] of rights.reverse().entries())
    for (const step of range(0, size)) {
      const y = i % 2 ? step : size - 1 - step;
      for (const x of [right, right - 1])
        if (!isReserved(size, version, y, x)) bits.push(rows[y]?.[x] !== (mask(y, x) === 0));
    }
  return bits;
}

/** 白黒のマス（true が黒）の QR を読む。まわりの余白と、誤り訂正の強さも返す */
export function readQr(picture: boolean[][]) {
  const margin = picture.findIndex((row) => row.includes(true));
  const rows = picture.slice(margin, -margin).map((row) => row.slice(margin, -margin));
  const size = rows.length;
  const count = (cells: boolean[][]) => cells.flat().filter(Boolean).length;
  assert.equal(count(rows), count(picture), "余白に、黒いマスがある");
  assert.ok(rows.every((row) => row.length === size) && picture.length === size + margin * 2, "正方形でない");
  const version = (size - 17) / 4;
  const [codes, sizes] = BLOCKS[version - 1] ?? assert.fail(`${size} マスの QR は読めない`);
  const at = (y: number, x: number) => rows[y]?.[x] ?? assert.fail("QR の外");

  // 形式の情報は、左上の目印のまわりと、右上・左下の目印のそばに、同じものが 2 つある
  const around = [...range(0, 6), 7, 8].map((x) => at(8, x)).concat([7, 5, 4, 3, 2, 1, 0].map((y) => at(y, 8)));
  const apart = range(0, 7)
    .map((i) => at(size - 1 - i, 8))
    .concat(range(size - 8, size).map((x) => at(8, x)));
  assert.deepEqual(around, apart, "形式の情報が食い違う");
  const format = toNumber(around) ^ FORMAT_MASK;
  const level = ["M", "L", "H", "Q"][format >> 13] ?? "";
  assert.equal(level, "M", "誤り訂正の強さ");
  const mask = MASKS[(format >> 10) % 8] ?? assert.fail("マスクが無い");

  const bits = readBits(rows, version, mask);
  const bytes = range(0, Math.floor(bits.length / 8)).map((i) => toNumber(bits.slice(i * 8, i * 8 + 8)));
  // データは、組ごとに 1 つずつ順に並べてある。長さの違う組では、長いほうの最後の 1 つだけが余る。訂正の符号は、その後に続く
  const order = range(0, Math.max(...sizes)).flatMap((i) =>
    sizes.flatMap((length, block) => (i < length ? [block] : [])),
  );
  const blocks = sizes.map((_, block) => [
    ...bytes.filter((_byte, i) => order[i] === block),
    ...bytes.slice(order.length).filter((_byte, i) => i % sizes.length === block),
  ]);
  assert.ok(
    blocks.every((block) => isIntact(block, codes)),
    "誤り訂正の符号が合わない",
  );

  const data = blocks.flatMap((block, i) => block.slice(0, sizes[i]));
  const text = data.map((byte) => byte.toString(2).padStart(8, "0")).join("");
  assert.equal(text.slice(0, 4), "0100", "バイトの並びでない");
  const head = version < 10 ? 12 : 20;
  const length = Number.parseInt(text.slice(4, head), 2);
  const read = range(0, length).map((i) => Number.parseInt(text.slice(head + i * 8, head + i * 8 + 8), 2));
  return { text: new TextDecoder().decode(new Uint8Array(read)), margin, level, version };
}

/** 画面の SVG（<svg viewBox="0 0 n n"> の中の、1 マスずつの正方形の <path>）を、白黒のマスに戻す */
export function cellsOf(size: number, path: string) {
  const picture = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const cell of path.split(/(?<=z)/)) {
    const [, x, y] = /^M(\d+) (\d+)h1v1h-1z$/.exec(cell) ?? assert.fail(`読めない形: ${cell}`);
    const row = picture[Number(y)] ?? assert.fail("絵の外");
    row[Number(x)] = true;
  }
  return picture;
}
