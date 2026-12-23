// 受付の QR の絵。サーバーで作り、画面の HTML に SVG で入れる（CSP のため、画像のファイルも style 属性も使わない）
import { encode } from "uqr";

/** まわりの余白（マス）。読み取りに要る、規格の幅 */
const BORDER = 4;

/** text を表す QR。size は 1 辺のマスの数（余白も入れる）、path は、黒いマスの正方形をつないだもの（<path> の d） */
export function qrOf(text: string) {
  const { size, data } = encode(text, { ecc: "M", border: BORDER });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return { size, path };
}
