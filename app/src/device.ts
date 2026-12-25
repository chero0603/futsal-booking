// 画面から頼まれて使う、スマホの機能
import { createEventInCalendarAsync } from "expo-calendar/legacy";
import { Alert, Share } from "react-native";
import type { CalendarEvent } from "./bridge.ts";

export const share = (text: string) => Share.share({ message: text });

/** 内容の入った、予定を足す画面を開く。入れるのは、本人がその画面で押したとき（カレンダーを読み書きする許可は求めない） */
export const addToCalendar = ({ title, place, note, startAt, endAt }: CalendarEvent) =>
  createEventInCalendarAsync(
    { title, location: place, notes: note, startDate: startAt, endDate: endAt, timeZone: "Asia/Tokyo" },
    // Android で、前に開いて閉じなかった画面（ほかの予約の内容のまま）が、もう一度出ないようにする
    { startNewActivityTask: false },
  ).catch(() =>
    // カレンダーのアプリが無いか、iOS 16（この画面を開くにも、許可が要る）
    Alert.alert(
      "カレンダーを開けませんでした",
      "このスマホのカレンダーは使えません。「Google カレンダー」を選んでください。",
    ),
  );
