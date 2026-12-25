// 実際の秘密の値を使わない開発サーバー。使い方: npm run dev:isolated（止める: npm run dev:isolated -- --stop）
//
// npm run dev との違い:
// - 実際の秘密の値（~/.config/futsal-booking/dev.vars）も、直下の .dev.vars も読まない（ダミー値の env ファイルを
//   --env-file で渡す。scripts/isolated-env.mjs）
// - 別ポート（OS が選ぶ空いているポート。URL は起動時に出す）・別の保存先（.wrangler/isolated）を使うので、
//   npm run dev のデータに触れない
// - メールとスマホの通知は送らず、中身（確認コードなど）はこのターミナルに出る
// - このマシンからだけ開ける（127.0.0.1）
// LINE・Google はダミー値なので、ボタンは出るがログインはできない。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockFile } from "../kit/lock.mjs";
import { freePort, writeIsolatedEnv } from "./isolated-env.mjs";

// PORT が無ければ、OS が選ぶ空いているポート（2 つの作業ツリーで同時に動かしても取り合わない。URL は起動時に出す）
const PORT = process.env.PORT ? Number(process.env.PORT) : await freePort();
const PERSIST = ".wrangler/isolated";
const PID_FILE = join(PERSIST, "dev.pid");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };

// 1 つの作業ツリーで動くのは 1 つだけにする（2 つ目は、.wrangler/isolated の D1 を取り合う）
mkdirSync(PERSIST, { recursive: true });
const claim = lockFile(join(PERSIST, "dev.lock"));
const free = claim();
// 鍵が空いていれば、どれも動いていない。PID ファイルがあれば、落ちたもの（SIGKILL など）の残り
if (free) rmSync(PID_FILE, { force: true });

if (process.argv.includes("--stop")) {
  // 起動の途中と、終わる途中は、鍵があっても PID ファイルが無い
  const pid = existsSync(PID_FILE) ? Number(readFileSync(PID_FILE, "utf8")) : 0;
  if (!pid) {
    console.log("起動していません。");
    process.exit(0);
  }
  process.kill(pid, "SIGTERM");
  const stopped = claim(5000);
  console.log(stopped ? "止めました。" : `止まりませんでした（PID ${pid}）。`);
  process.exit(stopped ? 0 : 1);
}
if (!free) {
  console.error("dev:isolated はすでに動いています。止めるときは npm run dev:isolated -- --stop を実行してください。");
  process.exit(1);
}

writeFileSync(PID_FILE, String(process.pid));
process.on("exit", () => rmSync(PID_FILE, { force: true }));
// マイグレーション中に止められても片付けるよう、ここで受け取る
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

const envFile = writeIsolatedEnv(PERSIST, `http://localhost:${PORT}`, { keep: true });

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST], {
  env: { ...env, CI: "1" },
  stdio: "inherit",
});
if (migrate.status !== 0) {
  console.error("\nローカル D1 のマイグレーションに失敗しました。");
  process.exit(migrate.status ?? 1);
}

console.log(`\n  http://localhost:${PORT}（ダミーの設定。確認コードはこのターミナルに出ます）\n`);

const dev = spawn(
  "npx",
  [
    "wrangler",
    "dev",
    "--port",
    String(PORT),
    "--ip",
    "127.0.0.1",
    "--persist-to",
    PERSIST,
    "--env-file",
    envFile,
    "--show-interactive-dev-session=false",
  ],
  // 子プロセス（wrangler・workerd）ごと止められるよう、別のプロセスグループで起動する（e2e/harness.mjs と同じ）
  { env, stdio: ["ignore", "inherit", "inherit"], detached: true },
);
const stopDev = () => {
  if (dev.exitCode !== null) return;
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stopDev);
dev.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
