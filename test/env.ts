// 環境変数と、動いている node のパス。process は Workers の型で any になっているので、使う形を確かめて受け取る
import { z } from "zod";

export const { env, execPath } = z
  .object({
    env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null),
    execPath: z.string(),
  })
  .parse(globalThis.process);
