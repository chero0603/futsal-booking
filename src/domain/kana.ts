// お名前の読み（セイ・メイ）。全角カタカナで持つ（docs/rules.md「必須はメールアドレスとユーザーネームだけにする」）

/**
 * 入力をカタカナの形にそろえる。半角カナ・全角英数は NFKC で全角・半角に、ひらがな（ゔ・ゝ・ゞ を含む）はカタカナに直し、
 * 前後の空白を除いて、途中の空白は 1 つにまとめる。カタカナでない文字は残す（検査で断る）
 */
export const normalizeKana = (value: string) =>
  value
    .normalize("NFKC")
    .replace(/[ぁ-ゖゝゞ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .trim()
    .replace(/\s+/g, " ");

/** 受け付ける読み。カタカナ（長音「ー」・中点「・」・繰り返し記号を含む）と、途中の空白だけ */
export const KANA = /^[ァ-ヺ・ーヽヾ]+(?: [ァ-ヺ・ーヽヾ]+)*$/;
