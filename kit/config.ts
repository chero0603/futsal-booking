// kit.config.json の形。このリポジトリに固有の値（Project、コマンド、依存のファイル、セキュリティの審査が要るパス、
// 本番に出るファイル、文書、抑止の書き方、ミューテーションテスト、審査の前の関門、正しさの審査）を 1 か所に集め、kit/ のスクリプトとフックは
// ここからだけ読む（読み込みは kit/load-config.mjs）

/** kit.config.json の中身 */
export type KitConfig = {
  /** Issue を管理する GitHub の Project（owner はユーザーか organization）。使わなければ書かない */
  project?: { owner: string; number: number };
  /**
   * 依存を入れる・検査（Stop フック）・通しの確かめ（手元で全部を流すとき）・秘密の値の検査（どれもシェルで実行する）。
   * e2e は、CI が PR ごとに流すもの（ブラウザを使うなど、検査より重い確かめ）。CI は 4 台で同時に、環境変数 E2E_SHARD（「1/4」の
   * 形）を変えて実行する
   */
  commands: {
    install: string;
    ciInstall?: string;
    decisions?: string;
    e2e: string;
    fast?: string;
    check: string;
    test: string;
    secrets: string;
  };
  /** 依存を決めるファイル（変えると、commands.install が入れ直す） */
  dependencyFiles: string[];
  /** 変えた PR でセキュリティの審査も行うパス（/ で終わるものはディレクトリ） */
  securityReviewPaths: string[];
  /**
   * 本番に出るファイル（/ で終わるものはディレクトリ）。deployed タグからここに変更があればデプロイが要る
   * （node kit/deploy-pending.mjs）。本番にデプロイしないプロジェクトでは書かない
   */
  deployPaths?: string[];
  /**
   * 業務ルールの正本、開発の進め方（GitHub の流れを使うとき）、人と Claude Code の両方が読む文書（1 ファイルの上限をかける。
   * ディレクトリも可）と、依存を変えた PR を審査するときの、このリポジトリに固有の観点（あれば）
   */
  docs: { rules: string; devProcess?: string; shared: string[]; dependencyReview?: string };
  /** 抑止の書き方の検査（kit/check-bypass.mjs）。extensions の拡張子のファイルで、pattern（正規表現）に当たる行を止める */
  bypass: { extensions: string[]; patterns: { pattern: string; why: string }[] };
  /**
   * ミューテーションテスト（kit/analyze-mutation.mjs が行う。書かなければ行わない）。paths（/ で終わるものはディレクトリ）にある
   * extensions の拡張子のファイル（exclude に書いたファイルとディレクトリは除く。画面の見た目だけのファイルなど）が対象。shared は、
   * 変えたら対象の全部を測り直すファイル（テストの流し方や、残す変異の記録など。--changed で使う）。tests は、対象のファイルごとの、
   * それを確かめるテスト（書かないファイルは、同じ名前のテスト <名前>.test.*）。command
   * （空白で区切ったコマンド。シェルを通さない）の後ろに、変異を当てる範囲（「ファイル:始めの行-終わりの行」）を 1 つずつ引数に付け、
   * コミットした中身の一時の複製で実行し（ファイルを書き換えてよい）、標準出力を生き残った変異（1 行に 1 つ、「ファイル:行:桁 変異」。
   * 無ければ何も出さない）として読む。失敗は 0 以外の終了コードで知らせる
   */
  mutation?: {
    paths: string[];
    extensions: string[];
    exclude?: string[];
    shared?: string[];
    tests?: Record<string, string[]>;
    command: string;
  };
  /**
   * バグ修正（fix/）の PR で、足した・変えたテストが修正前のコードで落ちるかを、審査の前に確かめるときの、テストの場所
   * （kit/ready.mjs が行う。書かなければ行わない）。paths・extensions に当たるファイルを command（空白で区切ったコマンド。
   * シェルを通さない）の後ろに付けて実行し、0 以外の終了コードを落ちたと読む。support は、テストを読み込む・支えるファイル。
   * paths と support にあるものは、実行のあいだも PR のまま残す。support だけの変更は、テストの変更と数えない
   */
  regressionTests?: { paths: string[]; extensions: string[]; support?: string[]; command: string }[];
  /**
   * 審査の前の関門（kit/ready.mjs）で流すもの（書かなければ、再現テストだけを確かめる）。commands は、PR の CI のうち手元で
   * 確かめられるもの（どれもシェルで実行する。同時に流すのは数本で、書いた順に始めるので、長いものを先に書く）。PR で変えた
   * ファイルが、すべて unless（glob）に当たれば、結果が変わらないので流さない（CI は全部流す）。repeat は、PR で足した・変えた
   * テストを times 回ずつ流すときの、テストの場所と、ファイルを後ろに付けて実行するコマンド（空白で区切る。シェルを通さない）。
   * timeoutMinutes は、1 つの検査にかける時間の上限（分。書かなければ 15）
   */
  ready?: {
    commands: { command: string; unless?: string[] }[];
    repeat?: { paths: string[]; extensions: string[]; command: string; times: number };
    timeoutMinutes?: number;
  };
  /**
   * 正しさの審査（/pr-merge の「2. 審査」）を行うコマンド。後ろに kit/review-input.mjs が出したパスを付けて実行する。0 で
   * 終われば標準出力が審査の結果、3 で終われば使えない（標準出力が理由）ので、CLI ごとの代わり（docs/dev-process.md の
   * 「審査の動かし方」）に戻す。書かなければ、その代わりで審査する（ほかのモデルなど、どの環境にもあるとは限らない審査を、
   * 無くても進められる形で使う）
   */
  codeReview?: string;
};

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isRegExp = (v: unknown): v is string => {
  if (!isText(v)) return false;
  try {
    new RegExp(v);
    return true;
  } catch {
    return false;
  }
};
/** file が entries（/ で終わるものはディレクトリ）のどれかに入るか */
export const inAny = (entries: string[], file: string) =>
  entries.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));

/** 形の確かめ。正しければ空、違えば「項目（求める形）」の一覧。type は正しいときの型の目印で、値は持たない */
type Check<T> = { (value: unknown, path: string): string[]; type?: T };
const is =
  <T>(ok: (v: unknown) => v is T, kind: string): Check<T> =>
  (v, path) =>
    ok(v) ? [] : [`${path}（${kind}）`];
const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (v, path) =>
    v === undefined ? [] : check(v, path);
const object =
  <T>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> =>
  (v, path) =>
    Object.entries<Check<unknown>>(fields).flatMap(([name, check]) =>
      check(isRecord(v) ? v[name] : undefined, path ? `${path}.${name}` : name),
    );
const list =
  <T>(check: Check<T>): Check<T[]> =>
  (v, path) =>
    Array.isArray(v) && v.length
      ? v.flatMap((entry, i) => check(entry, `${path}[${i}]`))
      : [`${path}（1 つ以上の配列）`];
/** 名前ごとの値 */
const values =
  <T>(check: Check<T>): Check<Record<string, T>> =>
  (v, path) =>
    isRecord(v)
      ? Object.entries(v).flatMap(([name, entry]) => check(entry, `${path}.${name}`))
      : [`${path}（名前ごとの値）`];

const text = is(isText, "文字列");
const number = is(isNumber, "正の整数");
const texts = is(isTexts, "文字列の配列");
/** kit.config.json の求める形 */
const shape = object<KitConfig>({
  project: optional(object({ owner: text, number })),
  commands: object<KitConfig["commands"]>({
    install: text,
    ciInstall: optional(text),
    decisions: optional(text),
    e2e: text,
    fast: optional(text),
    check: text,
    test: text,
    secrets: text,
  }),
  dependencyFiles: texts,
  securityReviewPaths: texts,
  deployPaths: optional(texts),
  docs: object<KitConfig["docs"]>({
    rules: text,
    devProcess: optional(text),
    shared: texts,
    dependencyReview: optional(text),
  }),
  bypass: object({
    extensions: texts,
    patterns: list(object({ pattern: is(isRegExp, "正規表現の文字列"), why: text })),
  }),
  mutation: optional(
    object<NonNullable<KitConfig["mutation"]>>({
      paths: texts,
      extensions: texts,
      exclude: optional(texts),
      shared: optional(texts),
      tests: optional(values(texts)),
      command: text,
    }),
  ),
  regressionTests: optional(
    list(
      object<NonNullable<KitConfig["regressionTests"]>[number]>({
        paths: texts,
        extensions: texts,
        support: optional(texts),
        command: text,
      }),
    ),
  ),
  ready: optional(
    object<NonNullable<KitConfig["ready"]>>({
      commands: list(object<{ command: string; unless?: string[] }>({ command: text, unless: optional(texts) })),
      repeat: optional(object({ paths: texts, extensions: texts, command: text, times: number })),
      timeoutMinutes: optional(is((v): v is number => typeof v === "number" && v > 0, "正の数")),
    }),
  ),
  codeReview: optional(text),
});

const isConfig = (raw: unknown): raw is KitConfig => shape(raw, "").length === 0;

/** kit.config.json を確かめる。形が正しければ config、違えば足りない・形の違う項目の名前（problems） */
export const parseKitConfig = (raw: unknown): { config: KitConfig } | { problems: string[] } =>
  isConfig(raw) ? { config: raw } : { problems: shape(raw, "") };
