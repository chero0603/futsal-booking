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
 * そのうち、since（前の回に審査したコミット）の後に変わったもの。取り込んだだけの既定ブランチの変更（PR の差分に無い）は
 * 入らない。since が手元に無ければ、比べられないので全部
 */
export function sensitiveSince(sensitive, since) {
  if (!git("cat-file", "-e", `${since}^{commit}`).ok) return sensitive;
  const fixed = changedFiles(`${since}..HEAD`);
  return sensitive.filter((file) => fixed.includes(file));
}
