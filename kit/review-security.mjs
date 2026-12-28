// 審査の対象の差分と、そのうちセキュリティの審査が要るファイル（kit/review-input.mjs が審査を求め、kit/review-record.mjs が
// 記録と引き継ぎを照合する）
import { git, stop } from "./command.mjs";
import { securityReviewFiles } from "./gate.ts";
import { loadConfig } from "./load-config.mjs";

/** range で変わったファイル。名前の変更は、消したファイルと足したファイルの両方として数える（ガードを移す変更を見逃さない） */
export function changedFiles(range) {
  // -z が無いと、日本語などの名前を引用符で囲んで返すので、対象のパスと合わない
  const r = git("diff", "--name-only", "-z", "--no-renames", range);
  if (!r.ok) stop(`差分を読めません（${range}）。`);
  return r.out.split("\0").filter(Boolean);
}

/** commit の、審査の対象の差分（既定ブランチと分かれたところから）を、審査の根拠と照合する形で返す。読めなければ null */
export function reviewScope(primary, commit) {
  const range = `origin/${primary}...${commit}`;
  const changes = git("diff", "--name-status", "-z", "--no-renames", range);
  const diff = git("diff", range);
  const base = git("merge-base", `origin/${primary}`, commit);
  if (!changes.ok || !diff.ok || !base.ok) return null;
  const revisions = new Map();
  const fields = changes.out.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    revisions.set(fields[i + 1], fields[i] === "D" ? base.out : commit);
  }
  return {
    files: diff.out.match(/^diff --git /gm)?.length ?? 0,
    changed: [...revisions.keys()],
    lineExists: (path, line) => {
      // 削除したファイルの根拠だけは分岐点を参照する。作業ツリーのリンク先は読まない。
      const source = git("cat-file", "blob", `${revisions.get(path)}:${path}`);
      return source.ok && Boolean(source.out.split("\n")[line - 1]?.trim());
    },
  };
}

/**
 * commit の kit.config.json の、審査の対象を決める 2 つの一覧。読めないか、一覧の形が違えば null。全体の形は確かめない（PR の版の
 * kit が必須とする項目が、既定ブランチの設定にまだ無くても、一覧を読めるように）
 */
function listsAt(commit) {
  const file = git("show", `${commit}:kit.config.json`);
  if (!file.ok) return null;
  try {
    const { securityReviewPaths, dependencyFiles } = JSON.parse(file.out);
    const isList = (list) => Array.isArray(list) && list.length > 0 && list.every((p) => typeof p === "string" && p);
    return isList(securityReviewPaths) && isList(dependencyFiles) ? { securityReviewPaths, dependencyFiles } : null;
  } catch {
    return null;
  }
}

/** 既定ブランチの commit の一覧。読めなければ、head までに PR で変えたファイルを、すべて対象にする */
function primaryLists(primary, commit, head) {
  const lists = listsAt(commit);
  if (lists) return lists;
  const all = changedFiles(`origin/${primary}...${head}`);
  return { securityReviewPaths: all, dependencyFiles: all };
}

/** 審査する PR の kit.config.json と、既定ブランチの一覧（PR が一覧からパスを消して外れないように、両方を合わせる） */
export const reviewConfigs = (primary) => [loadConfig(), primaryLists(primary, `origin/${primary}`, "HEAD")];

/** commit までに PR の全体で変えた、configs のどれかで、依存のファイル（依存の観点でも審査する） */
const dependenciesAt = (primary, commit, configs) =>
  changedFiles(`origin/${primary}...${commit}`).filter((file) => configs.some((c) => c.dependencyFiles.includes(file)));

/** 今の PR の全体で変えた依存のファイル */
export const dependencies = (primary, configs = reviewConfigs(primary)) => dependenciesAt(primary, "HEAD", configs);

/** commit までに PR の全体（既定ブランチと分かれたところから）で変えた、configs のどれかで、セキュリティの審査の対象のファイル */
const sensitiveAt = (primary, commit, configs) =>
  securityReviewFiles(
    changedFiles(`origin/${primary}...${commit}`),
    configs.flatMap((c) => [...c.securityReviewPaths, ...c.dependencyFiles]),
  );

/** 今の PR の全体で変えた、セキュリティの審査の対象のファイル */
export const sensitiveFiles = (primary, configs = reviewConfigs(primary)) => sensitiveAt(primary, "HEAD", configs);

/**
 * since（前に審査したコミット）の後に、手で変えたところ。since に今の既定ブランチ（HEAD に入っているところまで）を git が自動で取り込んだ
 * 結果と、HEAD との違いで決める（取り込んだだけの既定ブランチの変更は、PR と同じファイルでも入らない。#212）。
 * diff は差分、files は変わったファイル（自動で取り込めずに、手で決めたファイル conflicts も入る）。どちらも無ければ、手では
 * 何も変えていない。比べられなければ（since が手元に無いなど）null
 */
export function handEdits(primary, since) {
  const base = git("merge-base", `origin/${primary}`, "HEAD");
  // 競合があれば終了コード 1 で、競合の印の入った結果を返す（印から手の直しまでが差分に出る）。取り込めないときは何も返さない
  const merged = git("merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", since, base.out);
  const [tree = "", ...conflicts] = merged.out.split("\0").filter(Boolean);
  if (!base.ok || (merged.status !== 0 && merged.status !== 1) || !/^[0-9a-f]{40,}$/.test(tree)) return null;
  const diff = git("diff", tree, "HEAD");
  const names = git("diff", "--name-only", "-z", "--no-renames", tree, "HEAD");
  if (!diff.ok || !names.ok) return null;
  const files = [...new Set([...names.out.split("\0").filter(Boolean), ...conflicts])];
  return { diff: diff.out, files, conflicts };
}

/**
 * since（合格した回のコミット）を審査したときの一覧。since と、その分岐点のものを合わせる（分岐点の後に既定ブランチが足したパスは、
 * 取り込むまで審査を始めないので、審査したときの対象と同じ。kit/review-input.mjs）。分岐点が分からなければ null
 */
function configsAt(primary, since) {
  const base = git("merge-base", `origin/${primary}`, since);
  if (!base.ok) return null;
  // PR の側は、読めなくても「すべて」とみなさない（前から審査していたことになり、引き継げない合格を引き継いでしまう）
  return [listsAt(since), primaryLists(primary, base.out, since)].filter((lists) => lists !== null);
}

/**
 * 今の PR の依存のファイルのうち、since（合格した回のコミット）ではそうでなかったもの（既定ブランチが一覧に足したか、PR が後から
 * 変えた）。その回は、依存の観点で見ていない。比べられなければ全部
 */
export function dependenciesSince(primary, since) {
  const configs = configsAt(primary, since);
  const before = configs ? dependenciesAt(primary, since, configs) : [];
  return dependencies(primary).filter((file) => !before.includes(file));
}

/**
 * sensitive（sensitiveFiles）のうち、since（合格した回のコミット）の後に手で変えたものと、since では対象でなかったもの（手を加えて
 * いなくても、既定ブランチでの移動に git が付いていったときと、既定ブランチが対象の一覧にパスを足したときに、対象に入る。#227）と、
 * 新しく依存のファイルになったもの（前から対象でも、依存の観点では見ていない。#245）。比べられなければ全部
 */
export function sensitiveSince(primary, sensitive, since) {
  const edits = handEdits(primary, since);
  const configs = configsAt(primary, since);
  if (!edits || !configs) return sensitive;
  const before = sensitiveAt(primary, since, configs);
  const added = dependenciesSince(primary, since);
  return sensitive.filter((file) => edits.files.includes(file) || !before.includes(file) || added.includes(file));
}
