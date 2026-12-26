// 裏のタブの扱い（Tabs の detachInactiveScreens）

/**
 * 裏のタブを、画面から外しておくか。外さなければ、display: none で隠れる。どちらでも、見ていたページ・「戻る」の履歴・打ちかけの入力を
 * 残し、裏で開き終わった画面の知らせ（web.tsx の receive）を受け取れるほうを選ぶ
 *
 * - iPhone は外す。display: none にすると、React Native が中の WebView を捨て、戻ったときに、はじめの画面から開き直してしまう
 * - Android は外さない。外すと、知らせが、開き直すまで届かない（display: none でも、WebView は残る）
 */
export const detachesHiddenTabs = (os: string) => os === "ios";
