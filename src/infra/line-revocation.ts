// LINE に出した許可の取り消し（docs/data-retention.md「退会」、docs/security.md「観点ごとの守りとテスト」の (6)）。LINE の開発ガイドラインが、解除と退会の
// ときに求める。取り消しには会員のアクセストークンが要るが、保存しないので（auth.ts の withoutTokens）、解除か退会の直前に LINE の画面を
// 1 回通り、戻ってきた要求の中で、受け取り・取り消し・捨てるまでを終える。ここでは、LINE の許可のほかは何も変えない（ログインもさせない）。
// 解除と退会は、戻った画面のボタンで、いつもの確かめを通して行う。
// https://developers.line.biz/ja/docs/line-login/development-guidelines/
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  generateGenericState,
  getSessionFromCtx,
  parseGenericState,
} from "better-auth/api";
import { z } from "zod";
import type { Bindings } from "../config.ts";
import { randomToken } from "../domain/hash.ts";
import {
  linePermission,
  REVOKED_COOKIE,
  revokedMark,
  type RevokeFailure,
  revokeFrom,
} from "../domain/line-permission.ts";
import type { Emit } from "../domain/log.ts";
import { seal, unseal } from "../domain/seal.ts";
import { cookieOptions, FRESH_AGE_SEC } from "../domain/session.ts";
import { memberPerson } from "../domain/switched.ts";
import { leaveSwitched } from "./auth-common.ts";

/** LINE の画面にいる間の情報の Cookie。ログインや追加の途中のもの（oauth_state）と分けて、取り違えない */
const STATE = { cookieName: "line_revoke" };
/** LINE の画面にいられる時間。Better Auth が STATE の Cookie を残す長さと同じ */
const STATE_AGE_MS = 10 * 60_000;
/** 戻ってから、LINE の API の応答を待つ時間（3 回の合計）。LINE が応答しなくても、解除と退会に進めるようにする */
const TIMEOUT_MS = 8000;

const stateSchema = z.object({
  callbackURL: revokeFrom,
  codeVerifier: z.string(),
  serverContext: z.object({ member: z.string(), choose: z.boolean() }),
});
const channelToken = z.object({ access_token: z.string().min(1) });
const memberTokens = channelToken.extend({ id_token: z.string().min(1) });

/** LINE の API を呼ぶ関数。断られたら例外にする。転送は追わない（コード・秘密・トークンを、ほかへ送らない） */
function lineApi() {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  return async (path: string, body: URLSearchParams | string, headers: Record<string, string> = {}) => {
    const res = await fetch(`https://api.line.me${path}`, {
      method: "POST",
      body,
      headers,
      redirect: "manual",
      signal,
    });
    if (res.ok) return res;
    await res.body?.cancel();
    throw new Error("LINE の API に断られた");
  };
}

const lineOf = (ctx: GenericEndpointContext) => ctx.context.socialProviders.find(({ id }) => id === "line");
const redirectUri = (ctx: GenericEndpointContext) => `${ctx.context.baseURL}/callback/line`;

/**
 * 戻ってきたコードをトークンに替え、その LINE が会員 member の登録しているものなら、許可を取り消す。取り消したログイン方法の行の番号と、
 * 会員が登録している LINE のすべてを返す。ほかの人の LINE なら、その人の許可は外さずに null
 */
async function revoke(
  ctx: GenericEndpointContext,
  { clientId, clientSecret }: NonNullable<Bindings["secrets"]["line"]>,
  member: string,
  proof: { code: string; code_verifier: string },
): Promise<{ account: string; lines: { id: string; updatedAt: Date }[] } | null> {
  const call = lineApi();
  const channel = { client_id: clientId, client_secret: clientSecret };
  const exchange = { grant_type: "authorization_code", ...proof, redirect_uri: redirectUri(ctx), ...channel };
  const res = await call("/oauth2/v2.1/token", new URLSearchParams(exchange));
  const tokens = memberTokens.parse(await res.json());
  // ID トークンの発行者・宛先・期限は、ログインのときと同じに確かめる（oidc-checks.ts。違えば null）
  const line = lineOf(ctx);
  const info = await line?.getUserInfo({ idToken: tokens.id_token });
  if (!line || !info) throw new Error("ID トークンを確かめられない");
  const accountId = String(await line.accountSubject({ tokens: {}, profile: info.data }));
  const accounts = await ctx.context.internalAdapter.findAccounts(member);
  const lines = accounts.filter(({ providerId }) => providerId === "line");
  const own = lines.find((account) => account.accountId === accountId);
  if (!own) return null;
  // チャネルのトークンは、チャネル ID とシークレットだけで取れ、15 分で切れる（ステートレスチャネルアクセストークン）
  const issued = await call("/oauth2/v3/token", new URLSearchParams({ grant_type: "client_credentials", ...channel }));
  const { access_token } = channelToken.parse(await issued.json());
  await call("/user/v1/deauthorize", JSON.stringify({ userAccessToken: tokens.access_token }), {
    authorization: `Bearer ${access_token}`,
    "content-type": "application/json",
  });
  return { account: own.id, lines };
}

/**
 * LINE の画面から戻ったところ。取り消しのために始めたもの（STATE の Cookie と state が合う）なら、始めた画面に戻す。ほか（ログイン・追加・
 * 期限切れ）なら何もせず、Better Auth のいつもの処理に任せる。続けて送っても、コードは 1 回しか使えず、LINE が断る
 */
async function comeBack(
  ctx: GenericEndpointContext,
  { config, secrets }: Pick<Bindings, "config" | "secrets">,
  emit: Emit,
) {
  const query = z.object({ state: z.string(), code: z.string().optional().catch(undefined) }).safeParse(ctx.query);
  if (!query.success) return;
  const { code, state } = query.data;
  // LINE の画面で同意して戻ると（コードが付く）、許可がまた付く。取り消し終えなければ、前に取り消した印を消す
  const forget = () => {
    if (code) ctx.setCookie(REVOKED_COOKIE, "", cookieOptions(config, 0));
  };
  const parsed = stateSchema.safeParse(await parseGenericState(ctx, state, STATE).catch(() => null));
  if (!parsed.success) return forget();
  const { callbackURL, codeVerifier, serverContext } = parsed.data;
  const { member, choose } = serverContext;
  /** わけを付けて戻す。違う LINE でやり直すとき（isChoosing）は、その途中でやめても、次も LINE を選び直せるように引き継ぐ */
  const backWith = (line: RevokeFailure, isChoosing = choose) =>
    ctx.redirect(`${callbackURL}?line=${line}${isChoosing ? "&choose=1" : ""}`);
  // LINE の画面にいる間に、同じブラウザで会員が替わっていたら、何も送らずに、いまの会員の画面を見せ直す。ログアウトしていれば、わけを出す
  // 相手がいないので、画面を開くだけ
  const current = (await getSessionFromCtx(ctx))?.user.id;
  if (current !== member) {
    forget();
    if (current) await leaveSwitched(ctx, { config, secrets }, memberPerson(current), callbackURL);
    throw ctx.redirect(callbackURL);
  }
  if (!code) throw backWith("cancelled");
  let done: Awaited<ReturnType<typeof revoke>>;
  try {
    if (!secrets.line) throw new Error("LINE の設定が無い");
    done = await revoke(ctx, secrets.line, member, { code, code_verifier: codeVerifier });
  } catch {
    emit({ event: "line.revoke_failed" });
    forget();
    throw backWith("failed");
  }
  if (!done) throw backWith("other", true);
  const before = await unseal(secrets.authSecret, REVOKED_COOKIE, ctx.getCookie(REVOKED_COOKIE) ?? "");
  const mark = revokedMark(before ?? "", done.account, new Date());
  const sealed = await seal(secrets.authSecret, REVOKED_COOKIE, mark);
  ctx.setCookie(REVOKED_COOKIE, sealed, cookieOptions(config, FRESH_AGE_SEC));
  if (linePermission(done.lines, mark, true) !== "revoked") throw backWith("more", true);
  throw ctx.redirect(callbackURL);
}

export const lineRevocation = (bindings: Pick<Bindings, "config" | "secrets">, emit: Emit) =>
  ({
    id: "line-revocation",
    endpoints: {
      /**
       * ログイン中の会員を、LINE の画面へ送る URL。戻り先の URL は、ログインと同じ（LINE に登録するものを増やさない）。choose なら、LINE の
       * 自動ログインを止めて、使う LINE を選び直せるようにする
       */
      startLineRevocation: createAuthEndpoint(
        "/line-revocation/start",
        { method: "POST", body: z.object({ from: revokeFrom, choose: z.boolean() }), metadata: { SERVER_ONLY: true } },
        async (ctx) => {
          const current = await getSessionFromCtx(ctx);
          const line = lineOf(ctx);
          if (!current || !line) throw new APIError("BAD_REQUEST");
          const { state, codeVerifier } = await generateGenericState(
            ctx,
            {
              callbackURL: ctx.body.from,
              codeVerifier: randomToken(),
              expiresAt: Date.now() + STATE_AGE_MS,
              serverContext: { member: current.user.id, choose: ctx.body.choose },
            },
            STATE,
          );
          const url = await line.createAuthorizationURL({
            state,
            codeVerifier,
            redirectURI: redirectUri(ctx),
            additionalParams: ctx.body.choose ? { disable_auto_login: "true" } : undefined,
          });
          return ctx.json({ url: url.toString() });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: ({ path, params }) => path === "/callback/:id" && params?.["id"] === "line",
          handler: createAuthMiddleware((ctx) => comeBack(ctx, bindings, emit)),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
