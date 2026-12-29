// 現在地を、スマホの「おおよその位置情報」の許可だけで調べる（Android だけ。iPhone は、画面のブラウザが調べる）
import { takePlace } from "./place.ts";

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
      // 1 分前までに調べた位置があれば、それを使う。8 秒で新しい位置が取れなければ、最後に分かった位置が、いつのものでも返る
      const found = await Location.getPosition({ maxCachedAge: 60, timeout: 8 });
      return found && { ...found.coordinates, at: found.timestamp };
    },
  });
