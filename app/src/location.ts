// 現在地を、スマホの「おおよその位置情報」の許可だけで調べる（Android だけ。iPhone は、画面のブラウザが調べる）
import { MAX_AGE_MS, takePlace } from "./place.ts";

/** iPhone のアプリには入れていない（package.json の autolinking）ので、使うときに読む */
const load = () => import("expo-location/next");

export const findPlace = () =>
  takePlace({
    allow: async () => {
      const { Location, RequestPermissionsAccuracyOption } = await load();
      // 許可してあれば、何も聞かずに granted になる
      return (await Location.requestForegroundPermissions({ accuracy: RequestPermissionsAccuracyOption.REDUCED }))
        .granted;
    },
    find: async () => {
      const { Location } = await load();
      // どちらも秒。timeout までに新しい位置が取れなければ、最後に分かった位置が、いつのものでも返る
      const found = await Location.getPosition({ maxCachedAge: MAX_AGE_MS / 1000, timeout: 8 });
      return found && { ...found.coordinates, at: found.timestamp };
    },
  });
