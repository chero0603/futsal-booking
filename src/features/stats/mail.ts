// 週のまとめのメールを、受け取るかを選ぶ画面（docs/booking-staff.md「数字」）。代表者と管理者が、開いている施設の、自分の分だけを選ぶ。
// メールの案内（src/domain/mail.ts の weeklyMail）が、この画面までの順を書いているので、文を変えるときは、合わせて直す
import { Hono } from "hono";
import { z } from "zod";
import { fullDate } from "../../domain/schedule.ts";
import { nextWeekly } from "../../domain/stats.ts";
import type { AppEnv } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { managed } from "../../http/settings.ts";
import { tenantFrame } from "../../http/staff.ts";
import { mailBody } from "./mail-views.ts";

export const statsMail = new Hono<AppEnv>();

/** 施設の画面からのパス */
export const MAIL_PATH = "/stats/mail";
const PATH = `/staff/t/:id${MAIL_PATH}`;

statsMail.get(
  PATH,
  managed(
    async (c, o) => {
      const own = await c.var.store.weeklyMails.find(o.tenant.id, o.userId);
      if (!own) return c.notFound();
      const { email, doneOn } = own;
      // 知らせは、URL でなく、いまの状態から決める。後で読み込み直しても、食い違わないように
      const saved = doneOn ? "受け取るようにしました。" : "受け取りをやめました。もう届きません。";
      const body = mailBody({
        facility: o.tenant.name,
        email,
        next: doneOn && fullDate(nextWeekly(doneOn, new Date())),
        notice: c.req.query("done") === "saved" ? saved : null,
        action: c.req.path,
        member: o.userId,
        back: `/staff/t/${o.tenant.id}/stats`,
      });
      return render(c, "週のまとめのメール", body, { frame: tenantFrame(c, o) });
    },
    { next: MAIL_PATH },
  ),
);

/** 受け取る（1）か、やめる（0）。反対にするのでなく、どちらにするかを送るので、2 回押しても同じ */
const receiveForm = z.object({ receive: z.enum(["1", "0"]) });
statsMail.post(
  PATH,
  managed(
    async (c, o) => {
      const sent = receiveForm.safeParse(await sentValues(c));
      // 画面のボタンからは送られない値
      if (!sent.success) return c.redirect(c.req.path);
      const { weeklyMails } = c.var.store;
      if (sent.data.receive === "1") await weeklyMails.start(o.tenant.id, o.userId, new Date());
      else await weeklyMails.stop(o.tenant.id, o.userId);
      return c.redirect(`${c.req.path}?done=saved`);
    },
    { own: true, next: MAIL_PATH },
  ),
);
