/** answer を、ms だけ待つ。来なければ、例外にする */
export async function within<T>(ms: number, answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${ms} ミリ秒待っても、返事が来ない`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
