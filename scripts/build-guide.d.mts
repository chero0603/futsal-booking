// scripts/build-guide.mjs の型（単体テスト test/build-guide.test.ts から読むため）
export function buildGuide(
  source: string,
  dir: string | undefined,
  preview: boolean,
  authUrl?: string,
  guideUrl?: string,
): Promise<Record<string, string>>;
