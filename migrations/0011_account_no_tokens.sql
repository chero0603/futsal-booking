-- LINE・Google のトークンと期限は残さない（src/infra/auth.ts の withoutTokens）。前に保存したものを消す。列は、Better Auth が表の形を確かめるので
-- 残す
update "account" set "accessToken" = null, "refreshToken" = null, "idToken" = null, "accessTokenExpiresAt" = null, "refreshTokenExpiresAt" = null;
