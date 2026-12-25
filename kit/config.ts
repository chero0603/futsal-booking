// kit.config.json の形。このリポジトリに固有の値（Project、コマンド、依存のファイル、セキュリティの審査が要るパス、
// 本番に出るファイル、文書、抑止の書き方、ミューテーションテスト、正しさの審査）を 1 か所に集め、kit/ のスクリプトとフックは
// ここからだけ読む。
// ほかのプロジェクトへ持ち出すときは、このファイルの値を替える（読み込みは kit/load-config.mjs）

/** kit.config.json の中身 */
export type KitConfig = {
  /** Issue を管理する GitHub の Project（owner はユーザーか organization）。GitHub の流れ（github のプリセット）を使わなければ書かない */
  project?: { owner: string; number: number };
  /**
   * 依存を入れる・検査（Stop フック）・通しの確かめ（手元で全部を流すとき）・秘密の値の検査（どれもシェルで実行する）。
   * e2e は、CI が PR ごとに流すもの（ブラウザを使うなど、検査より重い確かめ。無ければ書かない）。CI は 4 台で同時に、環境変数
   * E2E_SHARD（「1/4」の形）を変えて実行する。分けられなければ、「1/4」のときだけ全部を流す
   */
  commands: {
    install: string;
    ciInstall?: string;
    decisions?: string;
    e2e?: string;
    fast?: string;
    check: string;
    test: string;
    secrets: string;
  };
  /** 依存を決めるファイル（変えると、commands.install が入れ直す） */
  dependencyFiles: string[];
  /** 隔離環境（kit/sandbox.mjs）を CI と同じ Node の版で作るための、版を書いたファイル（Node を使わないプロジェクトでは書かない） */
  nodeVersionFile?: string;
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
   * extensions の拡張子のファイル（exclude に書いたファイルとディレクトリは除く。画面の見た目だけのファイルなど）が対象。command
   * （空白で区切ったコマンド。シェルを通さない）の後ろに、変異を当てる範囲（「ファイル:始めの行-終わりの行」）を 1 つずつ引数に付け、
   * コミットした中身の一時の複製で実行し（ファイルを書き換えてよい）、標準出力を生き残った変異（1 行に 1 つ、「ファイル:行:桁 変異」。
   * 無ければ何も出さない）として読む。失敗は 0 以外の終了コードで知らせる
   */
  mutation?: { paths: string[]; extensions: string[]; exclude?: string[]; command: string };
  /**
   * バグ修正（fix/）の PR で、足した・変えたテストが修正前のコードで落ちるかを、審査の前に確かめるときの、テストの場所
   * （kit/review-input.mjs が行う。書かなければ行わない）。paths・extensions に当たるファイルを command（空白で区切ったコマンド。
   * シェルを通さない）の後ろに付けて実行し、0 以外の終了コードを落ちたと読む。support は、テストを読み込む・支えるファイル。
   * paths と support にあるものは、実行のあいだも PR のまま残す。support だけの変更は、テストの変更と数えない
   */
  regressionTests?: { paths: string[]; extensions: string[]; support?: string[]; command: string }[];
  /**
   * 正しさの審査（/pr-merge の「2. 審査」）を行うコマンド。後ろに kit/review-input.mjs が出したパスを付けて実行する。0 で
   * 終われば標準出力が審査の結果、3 で終われば使えない（標準出力が理由）ので、CLI ごとの代わり（docs/dev-process.md の
   * 「審査の動かし方」）に戻す。書かなければ、その代わりで審査する（ほかのモデルなど、どの環境にもあるとは限らない審査を、
   * 無くても進められる形で使う）
   */
  codeReview?: string;
  /**
   * 移植先が、承認した計画で kit から外したファイルのパス（/ で終わるものはディレクトリ。.claude/hooks/ のスクリプトなら、それを
   * 呼ぶフックも外れる）。書き出し・--update で写さず、診断で必須にしない（kit/export.ts の isOmitted・withoutOmitted）。保護
   * （OMIT_GUARDS）は外せない
   */
  omit?: string[];
  /**
   * 無人実行の隔離環境（kit/sandbox.mjs。書かなければ使えない）。packages はイメージに足す OS のパッケージ（検査に要るもの）、
   * allow はコンテナから外へ通す「ホスト[:port]」（エージェントの API とログイン、パッケージの取得元。ほかは断る）。agent は中で
   * 動かすエージェントの CLI で、install はイメージに入れるシェルのコマンド（版を固定する）、env は渡す環境変数、login・status・
   * run・resume は、ログイン・ログイン済みか（0 で済み）・最初の指示を後ろに付けて動かす・続きの指示を付けて動かすコマンド
   * （シェルを通さない配列）
   */
  sandbox?: {
    packages?: string[];
    allow: string[];
    agent: {
      install: string;
      env?: Record<string, string>;
      login: string[];
      status: string[];
      run: string[];
      resume: string[];
    };
  };
};

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
export const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
export const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isRegExp = (v: unknown): v is string => {
  if (!isText(v)) return false;
  try {
    new RegExp(v);
    return true;
  } catch {
    return false;
  }
};
/** 環境変数の名前から値（文字列）への対応 */
const isEnv = (v: unknown): v is Record<string, string> =>
  isRecord(v) && Object.entries(v).every(([key, value]) => /^[A-Za-z_]\w*$/.test(key) && typeof value === "string");

/** JSON の文字列を読む（無いか、読めなければ undefined） */
export const parseJson = (json: string | null): unknown => {
  if (json === null) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

/** file が entries（/ で終わるものはディレクトリ）のどれかに入るか */
export const inAny = (entries: string[], file: string) =>
  entries.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));

/**
 * omit で外せない保護（/ で終わるものはディレクトリ）。Git のフック（コミット前の検査と、main への直接 push の拒否）、直接のマージ・
 * 秘密の値のファイル・確かめの迂回を止めるフックとそれが読むもの、Codex への配線、kit の道具。外すと止める層が気づかれずに消える
 */
const OMIT_GUARDS = [
  ".githooks/",
  "kit/",
  ".codex/hooks.json",
  ".claude/hooks/agent-io.mjs",
  ".claude/hooks/agent-policy.mjs",
  ".claude/hooks/merge-gate.mjs",
  ".claude/hooks/private-files.mjs",
  ".claude/hooks/shell-commands.mjs",
];

/** a と b のどちらかが、もう一方を含むか（/ で終わるものはディレクトリ） */
const overlaps = (a: string, b: string) =>
  a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));

/** omit（kit.config.json の。形が違えば空として扱う）のうち、保護（OMIT_GUARDS）を外すもの */
export const guardsIn = (omit: unknown): string[] =>
  Array.isArray(omit)
    ? omit.filter((entry): entry is string => isText(entry) && OMIT_GUARDS.some((guard) => overlaps(entry, guard)))
    : [];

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

const text = is(isText, "文字列");
const texts = is(isTexts, "文字列の配列");
/** kit.config.json の求める形 */
const shape = object<KitConfig>({
  project: optional(object({ owner: text, number: is(isNumber, "正の整数") })),
  commands: object<KitConfig["commands"]>({
    install: text,
    ciInstall: optional(text),
    decisions: optional(text),
    e2e: optional(text),
    fast: optional(text),
    check: text,
    test: text,
    secrets: text,
  }),
  dependencyFiles: texts,
  nodeVersionFile: optional(text),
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
  codeReview: optional(text),
  omit: optional(is((v): v is string[] => Array.isArray(v) && v.every(isText), "文字列の配列")),
  sandbox: optional(
    object<NonNullable<KitConfig["sandbox"]>>({
      packages: optional(texts),
      allow: texts,
      agent: object<NonNullable<KitConfig["sandbox"]>["agent"]>({
        install: text,
        env: optional(is(isEnv, "環境変数の名前から文字列への対応")),
        login: texts,
        status: texts,
        run: texts,
        resume: texts,
      }),
    }),
  ),
});

const problemsIn = (raw: unknown): string[] => [
  ...shape(raw, ""),
  ...guardsIn(isRecord(raw) ? raw["omit"] : undefined).map(
    (entry) => `omit の ${entry}（外せない保護を外します。Git のフックは .githooks/ に 1 つにまとめます）`,
  ),
];
const isConfig = (raw: unknown): raw is KitConfig => problemsIn(raw).length === 0;

/** kit.config.json を確かめる。形が正しければ config、違えば足りない・形の違う項目の名前（problems） */
export const parseKitConfig = (raw: unknown): { config: KitConfig } | { problems: string[] } =>
  isConfig(raw) ? { config: raw } : { problems: problemsIn(raw) };
