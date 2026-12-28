// 使う人が替わったので、いまの人の画面を見せ直すときに、わけを 1 回だけ出すための印（src/http/opened-by.ts の reopen）。画面の処理のほかに、
// Better Auth の処理（パスキーの登録と、LINE の画面から戻ったところ。src/infra/auth-common.ts の leaveSwitched）でも置くので、形をここで決める
/** 印を置く Cookie の名前 */
export const SWITCHED = "switched";
/** 印のもとにする、使っている人。種類を前に付けて、利用者が書ける値から、ほかの人の印を作れないようにする */
export const memberPerson = (id: string) => `member:${id}`;
/** スタッフかサービス管理者 */
export const insiderPerson = (id: string) => `insider:${id}`;
/** Cookie の中身。mark は、使っている人の印（signOf）、pathname は、見せ直す画面のパス */
export const switchedValue = (mark: string, pathname: string) => `${mark} ${pathname}`;
