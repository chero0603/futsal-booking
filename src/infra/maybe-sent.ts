/**
 * 送信に失敗したが、届いているかもしれない（メールを渡した後に、受け付けたという返事を受け取れなかった）。投げるのは
 * src/infra/smtp.ts と mail.ts。送り直すと 2 通になりうるので、src/infra/notification-outbox.ts が、ほかの失敗と分けて扱う
 */
export class MaybeSent extends Error {}
