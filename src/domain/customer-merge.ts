// 2 人に分かれたお客さんを、スタッフが 1 人にまとめるときの決まり（docs/booking-staff.md「お客さんの画面」）。メモと注意のつなげ方は、会員が
// アドレスを変えて 2 行がまとまるとき（migrations/0018_customer_note.sql の customer_follow_email）と同じにする
import type { BookingStatus } from "./booking.ts";
import type { CustomerContent, CustomerNote } from "./customer.ts";

/**
 * 見比べる 2 人のうちの 1 人。userId は結んだ会員、owner はどの会員のものか（登録なしで予約した後に会員になった人も入る。会員でないか、
 * スタッフがアドレスを入れただけなら null）。emailUsed は、本人がアドレスを確かめて、ネットの予約に使ったか
 */
export type Twin = CustomerContent &
  CustomerNote & {
    id: string;
    userId: string | null;
    owner: string | null;
    emailUsed: boolean;
  };
/** 開いていた人（画面では「1 人目」）と、もう 1 人（「2 人目」） */
export type Pair = readonly [Twin, Twin];

/** 同じ人かもしれない人を、いくつまで出すか。施設の番号を入れてあるなど、同じ番号の人が多いことがある */
export const MAX_TWINS = 20;

const isSameMember = ([a, b]: Pair) => a.owner !== null && a.owner === b.owner;

/**
 * 同じ人かもしれないか。電話番号かメールアドレスが同じ 2 人だけ。同じアドレスの行は、1 つの施設に 1 つなので、アドレスが同じになるのは、
 * アドレスの無い会員の行と、本人がその会員のアドレスで、登録なしで予約した行
 */
export const isTwin = (pair: Pair) => {
  const [a, b] = pair;
  return a.id !== b.id && ((a.phone !== "" && a.phone === b.phone) || isSameMember(pair));
};

/** 会員か、会員かもしれないか。スタッフが入れただけのアドレスは、だれのものか分からない */
const mayBeMember = ({ owner, email, emailUsed }: Twin) => owner !== null || (email !== null && !emailUsed);
/**
 * 別の会員のものかもしれない 2 人か。まとめると、片方の会員の画面から予約が消えて、別の会員のものになるので、まとめられない。スタッフが
 * 入れただけのアドレスは、会員のものかを確かめずに断る（確かめると、断るかどうかで、どのアドレスの人が会員かを、施設のスタッフが探れる）
 */
export const mayBeTwoMembers = (pair: Pair) => pair.every(mayBeMember) && !isSameMember(pair);

export type MergeField = "name" | "phone" | "email" | "memberUntil" | "note";
type Side = "1" | "2";
/** both は、メモの「両方を残す」 */
export type Choice = Side | "both";
const SIDES: Side[] = ["1", "2"];

/** 会員の行。会員と結んだ行を先にする（同じ会員の行が 2 つあるとき） */
const memberOf = (pair: Pair) => pair.find(({ userId }) => userId !== null) ?? pair.find(({ owner }) => owner !== null);

/**
 * どちらを残すかを聞く欄と、選べるものと、はじめに選んでおくもの（picked）。値が違う欄だけを聞き、電話番号・アドレス・メモは、片方しか
 * 分からなければ聞かない。会員のアドレスは、本人だけが変えられるので聞かない。はじめに選ぶのは、期限の遅いほうの人のもの（会員が
 * アドレスを変えて 2 行がまとまるときと同じ）。アドレスだけは、片方だけがネットの予約に使っていれば、そちら（残さないと、本人が予約を
 * 見られなくなり、次のネットの予約で、また 2 人に分かれる）
 */
export function askedFields(pair: Pair) {
  const [a, b] = pair;
  const later: Side = (b.memberUntil ?? "") > (a.memberUntil ?? "") ? "2" : "1";
  const used: Side = b.emailUsed ? "2" : "1";
  const differs = (field: MergeField) => a[field] !== b[field];
  const isBothKnown = (field: MergeField) => Boolean(a[field]) && Boolean(b[field]) && differs(field);
  const fields: { field: MergeField; isAsked: boolean; picked: Choice; choices: Choice[] }[] = [
    { field: "name", isAsked: differs("name"), picked: later, choices: SIDES },
    { field: "phone", isAsked: isBothKnown("phone"), picked: later, choices: SIDES },
    {
      field: "email",
      isAsked: !memberOf(pair) && isBothKnown("email"),
      picked: a.emailUsed === b.emailUsed ? later : used,
      choices: SIDES,
    },
    { field: "memberUntil", isAsked: differs("memberUntil"), picked: later, choices: SIDES },
    { field: "note", isAsked: isBothKnown("note"), picked: "both", choices: ["both", ...SIDES] },
  ];
  return fields.filter(({ isAsked }) => isAsked);
}

/** 2 つの文を、残る人のものを先にしてつなげる。同じ文なら 1 つだけ */
const joined = (kept: string, gone: string, between: string) =>
  [...new Set([kept, gone])].filter(Boolean).join(between);

/** 片方にだけあるアドレスの行。どちらにも無ければ、開いていた人の行（両方にあれば、残すほうを聞く） */
const addressed = ([a, b]: Pair) => (b.email === null ? a : b);

/**
 * 残る人（kept）・消える人（gone）と、残る人の、まとめた後の中身。sent は、欄ごとに選んだもの。聞いた欄が選ばれていなければ null。残すのは、
 * 会員の行か、残すアドレスの行（どちらにも無ければ、開いていた人の行）。残る人のアドレスを変えないので、その人の予約の共有とお知らせは
 * 続く。会員の行にアドレスが無くて、消える行が、その会員のアドレスを持つときだけ、引き継ぐ
 */
export function mergedBy(pair: Pair, sent: Record<string, string | undefined>) {
  const [a, b] = pair;
  const asked = askedFields(pair);
  if (!asked.every(({ field, choices }) => choices.some((choice) => choice === sent[field]))) return null;
  /** 選んだ人。聞いていない欄と、「両方を残す」なら undefined */
  const chosen = (field: MergeField) => {
    const pick = asked.some((one) => one.field === field) ? sent[field] : undefined;
    return pick === "1" ? a : pick === "2" ? b : undefined;
  };
  const kept = memberOf(pair) ?? chosen("email") ?? addressed(pair);
  const gone = kept === a ? b : a;
  const after: CustomerContent & CustomerNote = {
    name: (chosen("name") ?? kept).name,
    phone: (chosen("phone") ?? kept).phone || gone.phone,
    email: kept.email ?? (isSameMember(pair) ? gone.email : null),
    memberUntil: (chosen("memberUntil") ?? kept).memberUntil,
    note: chosen("note")?.note ?? joined(kept.note, gone.note, "\n"),
    caution: joined(kept.caution, gone.caution, "、"),
  };
  return { kept, gone, after };
}

/** まとめる前に伝える、起きること。2 人とも会員でなくアドレスがあるときは、残すほうを選ぶ欄で伝える */
export function mergeEffects(pair: Pair) {
  const [a, b] = pair;
  const moves = "2 人の予約・イベントの申し込み・キャンセル待ちが、1 人に集まります。予約の料金は、変わりません。";
  const member = memberOf(pair);
  if (!member) {
    const [email, second] = [a.email, b.email].filter((one) => one !== null);
    if (email === undefined || second !== undefined) return [moves];
    return [moves, `メールアドレス（${email}）の人は、2 人分の予約を見て、取り消せるようになります。`];
  }
  const [mine, other, gone] = member === a ? ["1 人目", "2 人目", b] : ["2 人目", "1 人目", a];
  return [
    moves,
    `${mine}は、ネットで会員登録をしている人です。${other}の予約と申し込みも、この会員の画面に出て、本人が見たり、取り消したりできるようになります。`,
    ...(gone.email === null || isSameMember(pair)
      ? []
      : [
          `${other}のメールアドレス（${gone.email}）は残りません。そのアドレスの人は、予約を見られなくなり、共有したリンクも使えなくなります。`,
        ]),
  ];
}

/** 2 人のどちらかの、コートの予約か、イベントの申し込み（entry。コートの予約なら null） */
export type Use = {
  customerId: string;
  status: BookingStatus;
  startAt: Date;
  entry: { id: string; eventId: string; event: string; endAt: Date } | null;
};

/**
 * 2 人とも申し込んでいるイベントと、1 人目と 2 人目の申し込みの ID。1 人が同じイベントに 2 度申し込んだことになるので、まとめられない。
 * 終わったイベントも、来なかった申し込みも入れる（isMissed は、それがあるか）
 */
export function sharedEvents([a, b]: Pair, uses: Use[]) {
  const entered = (customerId: string) =>
    uses.flatMap(({ entry, ...use }) =>
      entry && use.customerId === customerId && use.status !== "canceled" ? [{ ...use, ...entry }] : [],
    );
  const others = entered(b.id);
  return entered(a.id).flatMap(({ id, eventId, event, startAt, endAt, status }) =>
    others
      .filter((other) => other.eventId === eventId)
      .map((other) => ({
        eventId,
        event,
        startAt,
        endAt,
        entries: [id, other.id],
        isMissed: status === "noShow" || other.status === "noShow",
      })),
  );
}
