// 名前を合わせる画面の欄。表に出てくる名前ごとに 1 つ（docs/booking-staff.md「取り込み」）
import { matchName } from "../../domain/import.ts";
import { keyName, type NameGroup, nameKey, type Sent, type Words } from "./sheet.ts";

/** 欄 1 つ。value は、選んであるもの、none は、選ばないときの文、count は、その名前の行の数（分からなければ null） */
export type NameField = { id: string; label: string; count: number | null; value: string; none: string };

/**
 * まとまり 1 つの欄。names は、送られた行にある名前（同じ名前は、行の数だけ並ぶ）。誤りで出し直すときは null にして、送られた欄（sent）から
 * 名前を戻す（分けて送ると、手元には、表の一部の行しか無いため）。名前が同じものを、はじめから選んでおく
 */
export function nameFields(
  { id, label, choices }: NameGroup,
  sent: Sent,
  names: string[] | null,
  { one }: Words,
): NameField[] {
  const only = choices.length === 1 ? (choices[0]?.id ?? "") : "";
  const all = nameKey(id, "");
  if (!sent[id])
    return [
      {
        id: all,
        label: `表に無いので、どの${one}にも使います`,
        count: null,
        value: sent[all] ?? only,
        none: "選んでください",
      },
    ];
  const keys = Object.keys(sent).filter((key) => key.startsWith(all));
  const found = Map.groupBy(names ?? keys.map((key) => keyName(id, key)), (name) => name);
  return [...found].map(([name, same]) => {
    const key = nameKey(id, name);
    return {
      id: key,
      label: name ? `表の「${name}」` : `${label}が書いていない行`,
      count: names && same.length,
      value: sent[key] ?? (name ? matchName(name, choices) : only),
      none: `選ばない（${name ? "この名前の" : "この"}行は入りません）`,
    };
  });
}
