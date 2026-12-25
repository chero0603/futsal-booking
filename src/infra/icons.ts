// アイコンの画像。Cloudflare Images で 512×512 の WebP に作り直し（EXIF などのメタデータは WebP の出力で落ちる）、
// 推測できない乱数のキー（base64url の 43 文字。src/domain/hash.ts の randomToken）で R2 に置く。元の画像は置かない。
// キーは会員の ID を含まず、登録のたびに新しくする。配信の URL は /icons/<キー>.webp（src/features/icons/routes.ts）
import { z } from "zod";
import {
  ICON_FETCH_TIMEOUT_MS,
  ICON_MAX_BYTES,
  ICON_SIZE,
  type IconFailure,
  iconFileError,
  iconImagesFailure,
  iconPixelsError,
} from "../domain/icon.ts";
import { randomToken } from "../domain/hash.ts";
import { userStore } from "./db/users.ts";
import type { Logger } from "./log.ts";

const draftKey = (key: string) => `drafts/${key}.webp`;
const objectKey = (key: string) => `icons/${key}.webp`;

/**
 * 会員が使っていない画像を、すべて消す（1 日 1 回）。登録の途中でやめた人の画像と、変更や退会のときに消し損ねた画像が残るため。
 * 置いてから 2 時間までのものは、登録の途中（1 時間まで）か、これから会員に付けるところかもしれないので、残す。このバケットに置くのは、
 * アイコンの画像だけ
 */
export async function cleanupIcons(db: D1Database, bucket: R2Bucket, now: Date) {
  const used = new Set((await userStore(db).iconKeys()).map(objectKey));
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list(cursor ? { cursor } : {});
    const unused = page.objects
      .filter(({ key, uploaded }) => uploaded.getTime() < now.getTime() - 2 * 3600_000 && !used.has(key))
      .map(({ key }) => key);
    if (unused.length) await bucket.delete(unused);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** Images の誤り（ImagesError）の番号。番号の無い誤りは undefined */
const imagesErrorCode = z.object({ code: z.number() }).transform((e) => e.code);
const failureOf = (e: unknown): IconFailure => iconImagesFailure(imagesErrorCode.safeParse(e).data);

/** LINE・Google の画像。転送は追わず、10MB を超えるか 3 秒を過ぎたら打ち切る。画像が無ければ null */
async function download(url: string): Promise<Blob | null> {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS) });
  if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > ICON_MAX_BYTES) {
    await res.body?.cancel();
    return null;
  }
  // 大きさを申告しない応答も、読んだ分を数えて、上限を超えたら打ち切る
  let size = 0;
  const limited = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > ICON_MAX_BYTES) controller.error(new Error("画像が 10MB を超えました"));
      else controller.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(limited)).blob();
}

export function iconStore(bucket: R2Bucket, images: ImagesBinding, log: Logger) {
  const store = {
    /** 画像の縦横 */
    async size(file: Blob): Promise<{ width: number; height: number } | IconFailure> {
      try {
        const info = await images.info(file.stream());
        // 縦横の無い応答は SVG だけ。先に中身で断っているが、来たら画像のせいとして扱う
        return "width" in info ? { width: info.width, height: info.height } : "broken";
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") log.emit({ event: "icon.read_failed" });
        return failure;
      }
    },
    /** 中央を正方形に切り抜いて 512×512 の WebP に作り直し、置いたキーを返す。動く GIF は最初の 1 コマにする */
    async save(file: Blob, draft: boolean): Promise<{ key: string } | IconFailure> {
      let webp: ArrayBuffer;
      try {
        const result = await images
          .input(file.stream())
          .transform({ width: ICON_SIZE, height: ICON_SIZE, fit: "cover", gravity: "center" })
          .output({ format: "image/webp", anim: false });
        webp = await new Response(result.image()).arrayBuffer();
      } catch (e) {
        const failure = failureOf(e);
        if (failure === "unavailable") log.emit({ event: "icon.convert_failed" });
        return failure;
      }
      const key = randomToken();
      await bucket.put(draft ? draftKey(key) : objectKey(key), webp, { httpMetadata: { contentType: "image/webp" } });
      return { key };
    },
    /** 置いた画像を消す。消せなかったら false（だれも使っていない画像なら、cleanupIcons が後で消す） */
    async remove(key: string, draft = false): Promise<boolean> {
      try {
        await bucket.delete(draft ? draftKey(key) : objectKey(key));
        return true;
      } catch {
        log.emit({ event: "icon.delete_failed" });
        return false;
      }
    },
    /**
     * 新規登録で、LINE・Google の画像（url は src/domain/icon.ts の iconSourceUrl で確かめたもの）を、本人だけが見られる一時画像にして、
     * そのキーを返す。大きさ・形式の扱いは、自分で登録したとき（src/http/public-profile.ts）と同じ。取れない・画像でない・変換できない
     * ときと、思いがけない失敗（R2 の障害など）では null（画像なしで登録を続ける）
     */
    async preview(url: string): Promise<string | null> {
      try {
        // 誤りの文に、会員を指しうる URL が入ることがあるため、失敗したことだけを記録する
        const file = await download(url).catch(() => log.emit({ event: "icon.download_failed" }));
        if (!file || iconFileError(file.size, new Uint8Array(await file.arrayBuffer()))) return null;
        const size = await store.size(file);
        if (typeof size === "string" || iconPixelsError(size.width, size.height)) return null;
        const saved = await store.save(file, true);
        return typeof saved === "string" ? null : saved.key;
      } catch {
        log.emit({ event: "icon.preview_failed" });
        return null;
      }
    },
    draft: async (key: string) => (await bucket.get(draftKey(key)))?.body ?? null,
    publish: async (key: string) => {
      const object = await bucket.get(draftKey(key));
      if (!object) return null;
      const next = randomToken();
      await bucket.put(objectKey(next), object.body, { httpMetadata: { contentType: "image/webp" } });
      return next;
    },
    /** 置いた画像があるか（中身は読まない） */
    exists: async (key: string) => (await bucket.head(objectKey(key))) !== null,
    /** 置いた画像の中身。無ければ null */
    get: async (key: string) => (await bucket.get(objectKey(key)))?.body ?? null,
  };
  return store;
}

export type IconStore = ReturnType<typeof iconStore>;
