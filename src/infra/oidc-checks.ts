// LINE・Google から戻ったときの確かめ（docs/security.md「観点ごとの守りとテスト」の (6)）。Better Auth は、提供元から受け取った ID トークンを
// 読むだけで、だれが・どのアプリに・いつまでの期限で出したかを見ない。始めた提供元と、戻ってきた提供元も比べない。会員の認証
// （auth.ts）だけで使う。どれも、違えば例外にせず null を返し（例外は 500 になる）、始めた画面の案内に戻す
import type { BetterAuthPlugin } from "better-auth";
import { addOAuthServerContext, createAuthMiddleware, getOAuthState } from "better-auth/api";
import { z } from "zod";
import { BASE64URL } from "../domain/hash.ts";
import { providerSchema } from "../domain/member.ts";

/** 期限（exp）で許す、時計のずれ（秒） */
const SKEW_SEC = 30;

/**
 * 提供元ごとの、ID トークンの発行者（iss）。Google は、メールアドレスも要る（自動のつなぎ込みの判定に使う。本人が認可の URL を書き換えると、
 * 返ってこない）
 */
const PROVIDER_CLAIMS = {
  line: z.object({ iss: z.literal("https://access.line.me") }),
  google: z.object({
    iss: z.enum(["https://accounts.google.com", "accounts.google.com"]),
    email: z.string().min(1),
  }),
};

/**
 * ID トークンに要る中身。宛先（aud）は、このアプリのクライアント ID だけ。clientId が無いか、複数なら、どの ID トークンも通さない。
 * だれか（sub）が無いときは、Better Auth が同じ案内に戻す
 */
const claimsOf = (providerId: string, clientId: unknown) =>
  z
    .object({
      aud: z.string().refine((aud) => aud === clientId),
      exp: z.number().refine((exp) => Date.now() / 1000 < exp + SKEW_SEC),
    })
    .and(PROVIDER_CLAIMS[providerSchema.parse(providerId)]);

const decoder = new TextDecoder("utf-8", { fatal: true });
/**
 * ID トークンの中身。無いか、読めなければ null。署名は確かめない: 提供元から TLS で直接受け取るので、省いてよい（OpenID Connect Core
 * 3.1.3.7 の 6）
 */
function payloadOf(idToken = ""): unknown {
  const [, payload = "", ...signature] = idToken.split(".");
  if (signature.length !== 1) return null;
  try {
    return JSON.parse(decoder.decode(Uint8Array.fromBase64(payload, BASE64URL)));
  } catch {
    return null;
  }
}

/** LINE・Google の画面へ送り出す API（ログイン・新規登録・本人確認と、マイページからの追加） */
const START_PATHS = new Set<string | undefined>(["/sign-in/social", "/link-social"]);
const startBody = z.object({ provider: z.string() });

export const oidcChecks = {
  id: "oidc-checks",
  hooks: {
    before: [
      {
        matcher: ({ path }) => START_PATHS.has(path),
        // 始めた提供元を、途中の情報（暗号化した Cookie）に入れる。利用者は書けない
        handler: createAuthMiddleware(async (ctx) => {
          await addOAuthServerContext({ provider: startBody.parse(ctx.body).provider });
        }),
      },
    ],
  },
  init: ({ socialProviders }) => ({
    context: {
      socialProviders: socialProviders.map((provider) => {
        const claims = claimsOf(provider.id, provider.options?.clientId);
        return {
          ...provider,
          // 始めた提供元と違えば、コードと PKCE の値を送る前に止める（RFC 9700 4.4.2.2。戻り先の URL は、提供元ごとに違う）
          validateAuthorizationCode: async (data) =>
            (await getOAuthState())?.serverContext?.["provider"] === provider.id
              ? provider.validateAuthorizationCode(data)
              : null,
          getUserInfo: async (tokens) =>
            claims.safeParse(payloadOf(tokens.idToken)).success ? provider.getUserInfo(tokens) : null,
        };
      }),
    },
  }),
} satisfies BetterAuthPlugin;
