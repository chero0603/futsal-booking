// ストア用のアプリを作る前に、用意するものがそろっているかを確かめる（npm run store）。app.config.ts も同じことを確かめて止めるが、
// eas-cli は、止まった訳を出さない
import eas from "./eas.json" with { type: "json" };
import { readStore } from "./store.ts";

readStore(eas.build.production.env, import.meta.dirname);
