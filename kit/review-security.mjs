// 審査の対象の差分と、そのうちセキュリティの審査が要るファイル（kit/review-input.mjs が審査を求め、kit/review-record.mjs が
// 記録と引き継ぎを照合する）
import { git, stop } from "./command.mjs";
import { parseKitConfig } from "./config.ts";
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

/** 審査する PR の kit.config.json と、既定ブランチのもの（PR が一覧からパスを消して外れないように、両方を合わせる） */
export function reviewConfigs(primary) {
  const main = git("show", `origin/${primary}:kit.config.json`);
  if (!main.ok) return [loadConfig()];
  try {
    const parsed = parseKitConfig(JSON.parse(main.out));
    return "config" in parsed ? [loadConfig(), parsed.config] : [loadConfig()];
  } catch {
    return [loadConfig()];
  }
}

/** PR の全体（既定ブランチと分かれたところから）で変えた、セキュリティの審査の対象のファイル */
export const sensitiveFiles = (primary, configs = reviewConfigs(primary)) =>
  securityReviewFiles(
    changedFiles(`origin/${primary}...HEAD`),
    configs.flatMap((c) => [...c.securityReviewPaths, ...c.dependencyFiles]),
  );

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

/** sensitive（sensitiveFiles）のうち、since（合格した回のコミット）の後に手で変えたもの。比べられなければ全部 */
export function sensitiveSince(primary, sensitive, since) {
  const edits = handEdits(primary, since);
  return edits ? sensitive.filter((file) => edits.files.includes(file)) : sensitive;
}
