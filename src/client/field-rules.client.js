// 入力欄の整形と検査（/assets/field-rules.js）。globalThis.memberAuthFields に置き、src/client/form.client.js が使う。
// サーバーの規則（src/domain/fields.ts・src/domain/kana.ts・src/domain/email.ts）と同じ結果を返す。
// 規則を変えるときは両方を直す（test/field-rules.test.ts が同じ入力の表で確かめる）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const tooLong = (max) => `は${max}文字以内で入力してください。`;
  const FORBIDDEN = /[<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
  // ブラウザーの文字データがサーバーより古いと、新しい文字は未割り当て（\p{Cn}）に見え、文字の区切り方も変わる。
  // 画面がサーバーより厳しくならないよう、未割り当て文字は見える文字に数え、文字数（30文字以内）は数えない。
  // どちらも送信時にサーバーが決める（src/domain/fields.ts）
  const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{M}\p{Z}\u2800\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu;
  const KANA = /^[ァ-ヺ・ーヽヾ]+(?: [ァ-ヺ・ーヽヾ]+)*$/;

  function normalizePhone(value) {
    const digits = value
      .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
      .replace(/[\s\-‐－ー−()（）]/g, "");
    if (digits.startsWith("+81")) return `0${digits.slice(3)}`;
    if (digits.startsWith("81") && digits.length === 12) return `0${digits.slice(2)}`;
    return digits;
  }

  const normalizeCode = (value) => value.normalize("NFKC").replace(/\s+/g, "");
  const codeProblem = (s) => (/^\d{6}$/.test(s) ? null : "は6桁の数字で入力してください。");

  /**
   * 欄の種類（data-rule）ごとの整形と、整形した値（空を除く）を受け付けないわけ（欄の名前に続ける文。受け付けるなら null）。
   * max は、名前とカナの欄の長さの上限
   */
  const RULES = {
    username: {
      normalize: (value) => value.replace(/\p{Zs}+/gu, " ").replace(/^ | $/g, ""),
      problem: (s) =>
        FORBIDDEN.test(s)
          ? "に「<」「>」や制御文字、文字の向きを変える文字は使えません。"
          : !s.replace(INVISIBLE, "")
            ? "に見える文字を入力してください。"
            : null,
    },
    name: {
      normalize: (value) => value.normalize("NFKC").trim().replace(/\s+/g, " "),
      problem: (s, max) =>
        s.length > max ? tooLong(max) : /[\p{Cc}<>]/u.test(s) ? "に「<」「>」や制御文字は使えません。" : null,
    },
    kana: {
      normalize: (value) =>
        value
          .normalize("NFKC")
          .replace(/[ぁ-ゖゝゞ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
          .trim()
          .replace(/\s+/g, " "),
      problem: (s, max) => (!KANA.test(s) ? "はカタカナで入力してください。" : s.length > max ? tooLong(max) : null),
    },
    email: {
      normalize: (value) => value.normalize("NFKC").trim().toLowerCase(),
      problem: (s) =>
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254
          ? null
          : "は、taro@example.com のような形で入力してください。",
    },
    phone: {
      normalize: normalizePhone,
      problem: (s) => (/^0[789]0\d{8}$/.test(s) ? null : "は、070・080・090 で始まる11桁の番号を入力してください。"),
    },
    code: { normalize: normalizeCode, problem: codeProblem },
    // ストアの審査用のコードも受け付ける欄
    codeOrReview: { normalize: normalizeCode, problem: (s) => (s.length >= 16 ? null : codeProblem(s)) },
  };

  /** 欄の種類ごとの整形 */
  const normalizeField = (rule, value) => RULES[rule].normalize(value);

  globalThis.memberAuthFields = {
    normalizeField,
    /** 欄の種類ごとの誤りの文（label は欄の名前、max は欄の maxlength）。受け付けるなら null */
    fieldError(rule, label, value, max) {
      const s = normalizeField(rule, value);
      const problem = s ? RULES[rule].problem(s, max) : "を入力してください。";
      return problem && `${label}${problem}`;
    },
  };
}
