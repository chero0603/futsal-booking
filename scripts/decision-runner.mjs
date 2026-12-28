import { globSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { collect, evaluate } from "../test/decision.ts";

/** 判定のファイルごとの、それを確かめるテスト。同じ名前でないものは、kit.config.json の mutation.tests に書く */
export const suites = {
  ...Object.fromEntries(
    globSync(["src/domain/**/*.ts", "src/usecases/**/*.ts"]).map((file) => [
      file.split(sep).join("/"),
      [`test/${basename(file, ".ts")}.test.ts`],
    ]),
  ),
  ...JSON.parse(readFileSync(new URL("../kit.config.json", import.meta.url), "utf8")).mutation.tests,
};

class DecisionRunner {
  static inject = [];
  #iteration = 0;

  capabilities() {
    return { reloadEnvironment: true };
  }

  /**
   * 変異 id を有効にして、対象とテストを読み直し、from 番目から to 番目の前までのテストを順に流す。最初に落ちたものの番号と理由を返し、
   * 残りは流さない（すべて通れば undefined）。テストは、流さないものも含めて全部を読む（読み込みの失敗を見落とさないため）。
   * isInit は、対象の初期化が例外を投げて、テストを 1 つも流せなかったか
   */
  async #firstFailure(file, id, from = 0, to = Infinity) {
    // 変異を有効にしてから対象とテストを再評価する。対象は判定だけを持つモジュールに限る。
    const target = pathToFileURL(file).href;
    const query = "?run=" + ++this.#iteration;
    globalThis.__stryker__ = { activeMutant: id };
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        // 間接的に判定を読むモジュールも毎回読み直し、依存先のキャッシュに古い変異を残さない。
        return result.url === target || result.url.startsWith(new URL("../src/", import.meta.url).href)
          ? { ...result, url: result.url + query }
          : result;
      },
    });
    const timezone = process.env.TZ;
    try {
      const cases = [];
      for (const suite of suites[file])
        for (const item of await collect(() => import(`../${suite}${query}`))) cases.push({ suite, item });
      for (const [index, { suite, item }] of cases.entries()) {
        if (index < from || index >= to) continue;
        const failure = await evaluate([item]);
        if (failure) return { index, failure: `${suite}: ${failure}`, isInit: false };
      }
      return undefined;
    } catch (error) {
      // 初期化時に対象の式自体が例外を投げる場合も、同じ変異による再現を要求する。テストの読み込みの失敗は、検出と数えない。
      if (error instanceof Error && error.stack?.includes(target + query))
        return { index: from, failure: `初期化: ${error.message}`, isInit: true };
      throw error;
    } finally {
      hooks.deregister();
      if (timezone === undefined) delete process.env.TZ;
      else process.env.TZ = timezone;
    }
  }

  async dryRun() {
    const tests = [];
    for (const file of Object.keys(suites)) {
      const start = performance.now();
      const found = await this.#firstFailure(file, undefined);
      if (found) throw new Error(found.failure);
      tests.push({ id: file, name: file, status: 0, timeSpentMs: performance.now() - start });
    }
    return { status: "complete", tests };
  }

  async mutantRun({ activeMutant }) {
    const file = relative(process.cwd(), activeMutant.fileName).split(sep).join("/");
    const unstable = [];
    try {
      for (let from = 0; ; from = unstable.at(-1).index + 1) {
        const found = await this.#firstFailure(file, activeMutant.id, from);
        if (!found) break;
        // 乱数を扱うテストでは、同じ変異でも落ちないことがある。落ちたテストだけを、読み直してもう一度流し、同じ理由で落ちたもの
        // だけを採用する。落ちなければ、次のテストから続ける。
        const again = await this.#firstFailure(file, activeMutant.id, found.index, found.index + 1);
        if (again?.failure === found.failure)
          return { status: "killed", killedBy: [file], failureMessage: found.failure, nrOfTests: 1 };
        unstable.push(found);
        // 初期化が 2 回続けて違う理由で落ちれば、テストを 1 つも流せない。続けると、毎回違う文の例外で終わらなくなる（#245）
        if (found.isInit && again?.isInit) break;
      }
      return unstable.length
        ? { status: "error", errorMessage: `再現しない失敗: ${unstable.map((f) => f.failure).join(", ")}` }
        : { status: "survived", nrOfTests: 1 };
    } catch (error) {
      return { status: "error", errorMessage: String(error) };
    }
  }
}

export const strykerPlugins = [{ kind: "TestRunner", name: "kit-node", injectableClass: DecisionRunner }];
