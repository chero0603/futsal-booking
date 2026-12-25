// アプリの外からの URL（futsalbooking://…）では、画面を選ばせない。リンクから直接開くことは、まだ無い
export const redirectSystemPath = ({ initial }: { initial: boolean }) => (initial ? "/" : null);
