// 同時に動くとぶつかる処理の鍵。SQLite の排他を使うので、持ち主が落ちても OS が外す（残った鍵の片付けが要らない）
import { DatabaseSync } from "node:sqlite";

/** 開いた鍵。参照が無くなると、動いているあいだに片付けられて外れるので、ここで持ち続ける */
const opened = [];

/**
 * file の鍵を取る関数を返す。ほかのプロセスが持っていれば wait ミリ秒まで待ち、取れれば true、取れなければ false。取った鍵は、
 * プロセスが終わるまで持つ
 */
export function lockFile(file) {
  const db = new DatabaseSync(file);
  opened.push(db);
  return (wait = 0) => {
    db.exec(`PRAGMA busy_timeout = ${wait}`);
    try {
      // 何も書かないので、ジャーナルのファイルは作らない
      db.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
      return true;
    } catch (e) {
      if (e.errcode === 5) return false; // SQLITE_BUSY（ほかのプロセスが持っている）
      throw e;
    }
  };
}
