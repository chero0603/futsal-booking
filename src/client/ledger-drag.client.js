// 台帳の表を、マウスで直接さわる（/assets/ledger-drag.js）。空きをなぞると、その長さで入れる欄を、予約・休業・イベントを動かすか、
// 右の端を引くと、その日時とコートを入れた「直す」欄を開く。Ctrl キー（Mac は option キー）を押しながら動かすと、同じように
// 「複製する」欄を開く（申し込みの入ったイベントなどは、複製だけができる）。ここでは何も保存しない（確かめて保存するのは、開いた
// 画面。src/features/ledger と src/features/events）。マウスのイベントだけを見るので、タッチでは、いつもどおり画面が動く
{
  /** これだけ動いたら、押したのではなく、つかんだとみなす（px） */
  const THRESHOLD = 5;
  /** 引ける右の端の幅（px。src/http/views/ledger-css.ts と同じ） */
  const EDGE = 8;
  /** 画面の上下の端に、これだけ近づいたら、画面を送る（px） */
  const SCROLL_ZONE = 40;
  const SCROLL_STEP = 8;
  /** 表の位置の class（s・n）の 1 つ分（分。src/http/views/schedule-css.ts） */
  const SLOT = 15;
  /** 1 日（分） */
  const DAY = 1440;
  /** 時間が横に並ぶ表（schedule-css.ts）のときだけ使う */
  const wide = matchMedia("(min-width:641px)");
  const ledger = document.querySelector(".ledger");
  /** つかんでいるもの。つかんでいなければ null */
  let held = null;
  let isDragging = false;

  const spanOf = ({ dataset }) => ({ start: Number(dataset.start), end: Number(dataset.end) });
  const clock = (minutes) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  const linkOf = (cell) => cell.querySelector("a").href;
  /** 行（1 面の 1 日）の並び。どの日も、面の順は同じ */
  const rowsOf = (row) => [...row.parentElement.children];
  const scale = () => ledger.querySelector(".table");

  /** 行の上の x が、0 時から何分か */
  function minutesAt(row, x) {
    const { left, width } = row.querySelector(".line").getBoundingClientRect();
    const { start, end } = spanOf(scale());
    return start + ((x - left) / width) * (end - start);
  }

  /** 押したマスを、つかむ。空きなら、なぞり始める */
  function hold(cell, { clientX: x, clientY: y }) {
    const row = cell.closest(".court");
    const table = spanOf(scale());
    const span = spanOf(cell);
    const isFree = cell.matches(".free");
    const isShut = cell.matches(".shut");
    // つなげて貸すコートの予約とイベントは、使う面のすべてにマスがある
    const parts = isFree ? [row] : rowsOf(row).filter((other) => ownCells(other, linkOf(cell)).length);
    // 1 日の休業と、表の端で切れているものは、日とコートだけを動かす
    const isAllDay = isShut && span.start === 0 && span.end === DAY;
    const keepsTime = isAllDay || span.start < table.start || span.end > table.end;
    return {
      x,
      y,
      from: { x, y },
      row,
      span,
      isFree,
      isAllDay,
      keepsTime,
      court: cell.dataset.court,
      href: linkOf(cell),
      isShut,
      isEvent: cell.matches(".event"),
      isCopyOnly: "copyOnly" in cell.dataset,
      isCopy: false,
      isEdge: !isFree && !keepsTime && cell.getBoundingClientRect().right - x <= EDGE,
      parts: parts.map((part) => rowsOf(part).indexOf(part)),
      // 日ごとの、置ける所（src/domain/ledger.ts の dropsOn）
      drops: JSON.parse(scale().dataset.drops),
    };
  }
  const isUsed = (cell) => !cell.matches(".free");
  const usedCells = (row) => [...row.querySelectorAll("li[data-start]")].filter(isUsed);
  /** 行のうち、その予約・休業・イベント（href）がいまいる所 */
  const ownCells = (row, href) => usedCells(row).filter((cell) => linkOf(cell) === href);

  /** 動かせないものか。もう動かせないイベントは、複製するときだけつかめる */
  const isFixed = () => held.isCopyOnly && !held.isCopy;

  /** いまのマウスの位置での、置く先。表の外なら null、動かせないものなら undefined */
  function targetOf({ x, y, from, row, span, isFree, isCopy, keepsTime, isEdge, parts }) {
    if (isFixed()) return undefined;
    const step = Number(scale().dataset.step);
    const near = (minutes) => Math.round(minutes / step) * step;
    const [at, now] = [minutesAt(row, from.x), minutesAt(row, x)];
    if (isFree) {
      const start = Math.floor(Math.min(at, now) / step) * step;
      return { rows: [row], start, end: Math.max(Math.ceil(Math.max(at, now) / step) * step, start + step) };
    }
    const own = parts.map((i) => rowsOf(row)[i]);
    // 複製するときは、右の端をつかんでも、長さを変えずに全体を動かす
    if (isEdge && !isCopy) return { rows: own, start: span.start, end: Math.max(near(now), span.start + step) };
    const over = document.elementFromPoint(x, y)?.closest(".ledger .court");
    if (!over) return null;
    const start = keepsTime ? span.start : near(span.start + now - at);
    const rows = parts.length > 1 ? parts.map((i) => rowsOf(over)[i]) : [over];
    return { rows, start, end: start + span.end - span.start };
  }

  /** 置く先の、表に見えている所。表の外でも、端の 1 つ分は見せる */
  function visible({ start, end }) {
    const table = spanOf(scale());
    const from = Math.min(Math.max(start, table.start), table.end - SLOT);
    return { start: from, end: Math.max(Math.min(end, table.end), from + SLOT) };
  }
  /** いまの行のまま動かすか。使う面が 2 つ以上のもの（つなげて貸すコートの予約など）は、いつもいまの行のまま */
  const isOwnRow = (row) => rowsOf(row).indexOf(row) === held.parts[0];
  /**
   * 置く先で借りるコート（休業とイベントなら、使う面）の ID。置けなければ undefined。開いた画面で保存できるかと、同じ決まりにする
   * （docs/booking-staff.md「台帳」「イベント」）
   */
  function courtAt({ rows, start, end }) {
    const [row] = rows;
    const day = row.closest(".day");
    const { fixed, courts } = held.drops[day.id];
    if (fixed && (held.isCopy || day !== held.row.closest(".day"))) return undefined;
    // イベントは、過ぎた時刻には作れない
    if (held.isEvent && Date.parse(`${day.id.slice(2)}T00:00+09:00`) + start * 60_000 < Date.now()) return undefined;
    const surfaces = rows.map(({ dataset }) => dataset.court);
    const step = Number(scale().dataset.step);
    /** その面が空いているか。つかんでいるものがいまいる所も、複製でなければ、空く */
    const isEmpty = (id) =>
      usedCells(rowsOf(row).find((other) => other.dataset.court === id)).every(
        (cell) =>
          (!held.isCopy && linkOf(cell) === held.href) || spanOf(cell).end <= start || end <= spanOf(cell).start,
      );
    // 1 日の休業は、営業時間によらない
    const isLent = ({ open }) =>
      held.isAllDay ||
      ([start, end].every((at) => at % step === 0) && open.some(([from, to]) => from <= start && end <= to));
    const lent = courts.filter(isLent);
    // 休業を入れる欄では、隠した面を選べない
    if (held.isShut && held.isCopy && !courts.some(({ id }) => id === surfaces[0])) return undefined;
    // 休業とイベントは、どの面も、その面を使うどれかのコートを借りられればよい
    if (held.isShut || held.isEvent)
      return surfaces.every((id) => isEmpty(id) && lent.some(({ on }) => on.includes(id))) ? surfaces[0] : undefined;
    // いまの行のままなら、いまのコートのまま動かす
    const isOwn = ({ id }) => id === held.court;
    const choices = lent.filter(held.isFree || !isOwnRow(row) ? ({ on }) => on.includes(surfaces[0]) : isOwn);
    return choices.find(({ on }) => on.every(isEmpty))?.id;
  }
  const canPlace = (target) => (!held.isCopy && isSamePlace(target)) || courtAt(target) !== undefined;

  /** 置く先を消す */
  function clear() {
    ledger.classList.remove("dragging", "copying", "refused");
    for (const ghost of ledger.querySelectorAll(".ghost")) ghost.remove();
  }

  /** 置く先を、表に重ねて見せる。置けない所と、複製するときは、そうだと分かる形にする */
  function show(target) {
    const isPlaceable = Boolean(target) && canPlace(target);
    const place = target && [
      target.rows[0].closest(".day").id,
      rowsOf(target.rows[0]).indexOf(target.rows[0]),
      target.start,
    ];
    // 前と同じなら、作り直さない
    const shown = [place, target?.end, isPlaceable, held.isCopy].join();
    if (shown === held.shown) return;
    held.shown = shown;
    clear();
    if (target === undefined) return;
    ledger.classList.add("dragging");
    ledger.classList.toggle("copying", held.isCopy);
    ledger.classList.toggle("refused", !isPlaceable);
    if (!target) return;
    const { start, end } = visible(target);
    for (const row of target.rows) {
      const ghost = document.createElement("li");
      ghost.className = `ghost s${start / SLOT} n${(end - start) / SLOT}`;
      ghost.ariaHidden = "true";
      const label = document.createElement("b");
      const what = isPlaceable ? (held.isCopy ? " に複製" : "") : " には置けません";
      label.textContent = `${clock(target.start)}〜${clock(target.end)}${what}`;
      if (row === target.rows.at(-1)) ghost.append(label);
      row.querySelector(".line").append(ghost);
    }
  }

  /** つかんでいるあいだ、置く先を見せ続ける。画面の上下の端では、画面を送る */
  function follow() {
    if (!held) return;
    if (!isFixed() && held.y < SCROLL_ZONE) scrollBy(0, -SCROLL_STEP);
    if (!isFixed() && held.y > innerHeight - SCROLL_ZONE) scrollBy(0, SCROLL_STEP);
    show(targetOf(held));
    requestAnimationFrame(follow);
  }

  function begin() {
    isDragging = true;
    if (!held.isFree)
      for (const cell of ledger.querySelectorAll("li[data-start]"))
        cell.classList.toggle("grabbed", isUsed(cell) && linkOf(cell) === held.href);
    follow();
  }
  /** やめる。表を元に戻す */
  function stop() {
    held = null;
    clear();
    for (const cell of ledger.querySelectorAll(".grabbed")) cell.classList.remove("grabbed");
  }

  /** 置いた先を入れて開く画面。空きなら入れる画面、ほかは、直すか複製する画面 */
  function urlOf(target) {
    const { rows, start, end } = target;
    const [row] = rows;
    const day = row.closest(".day").id;
    const url = new URL(held.href);
    if (!held.isFree) url.pathname += held.isCopy ? "/copy" : "/edit";
    // いまの行のまま動かすなら、コートは変えない。複製するときは、開くまでにもとが移っても変わらないように、いまのコートを渡す
    const court = held.isFree || !isOwnRow(row) ? courtAt(target) : held.isCopy && held.court;
    if (court) url.searchParams.set("court", court);
    url.searchParams.set("date", day.slice(2));
    url.searchParams.set("start", start);
    url.searchParams.set("end", end);
    url.hash = day;
    return url;
  }
  /**
   * url で開く欄が、もう開いていて、日時とコートも同じか。開き直すと、入れた内容が消える。複製する欄は、もとの ID（from）で見分ける。
   * url にコートが無ければ、いまのコートのまま動かしている
   */
  function isOpened({ pathname, searchParams }) {
    const form = document.querySelector("form[data-draft]");
    if (!form) return false;
    const { action, elements } = form;
    const isSame = pathname === new URL(action).pathname || pathname.endsWith(`/${elements.from?.value}/copy`);
    const place = { court: held.court, ...Object.fromEntries(searchParams) };
    return isSame && ["date", "start", "end", "court"].every((id) => elements[id].value === place[id]);
  }
  /** 開く。いまの画面と同じ URL（# の後ろだけが違うときも）だと、ブラウザは読み直さず、置いた形のまま残るので、読み直す */
  function visit(url) {
    if (url.href.split("#")[0] === location.href.split("#")[0]) location.reload();
    else location.assign(url);
  }
  /** いまと同じ所に置いたか */
  const isSamePlace = ({ rows, start, end }) =>
    rows.every((row) =>
      ownCells(row, held.href).some((cell) => cell.dataset.start === String(start) && cell.dataset.end === String(end)),
    );

  if (ledger) {
    ledger.classList.add("can-drag");
    // 複製するかは、いま押しているキーで決まる。マウスを止めたまま、押しても離してもよい（ほかのリスナーより先に見る）
    for (const type of ["mousemove", "mouseup", "keydown", "keyup"])
      document.addEventListener(type, ({ ctrlKey, altKey }) => {
        if (held) held.isCopy = !held.isFree && (ctrlKey || altKey);
      });
    document.addEventListener("mousedown", (event) => {
      isDragging = false;
      const cell = event.target.closest(".ledger .line a")?.parentElement;
      if (!cell || event.button || !wide.matches) return;
      // リンクをつかむブラウザの動きと、文字の選択を止める
      event.preventDefault();
      held = hold(cell, event);
    });
    document.addEventListener("mousemove", ({ clientX: x, clientY: y, buttons }) => {
      if (!held) return;
      // 画面の外で離したか、つかんだ行が無くなった（schedule.client.js が、別の週の表に直した）
      if (!buttons || !held.row.isConnected) return stop();
      Object.assign(held, { x, y });
      if (!isDragging && Math.hypot(x - held.from.x, y - held.from.y) >= THRESHOLD) begin();
    });
    document.addEventListener("mouseup", () => {
      const target = isDragging && held && targetOf(held);
      const url = target && canPlace(target) && !isSamePlace(target) ? urlOf(target) : null;
      if (url && !isOpened(url)) {
        // 開くまでは、置いた形のまま見せる
        held = null;
        visit(url);
      } else stop();
      // この後すぐに来る click（リンクを開く）だけを止める
      setTimeout(() => {
        isDragging = false;
      });
    });
    document.addEventListener("click", (event) => isDragging && event.preventDefault(), true);
    document.addEventListener("keydown", ({ key }) => key === "Escape" && held && stop());
    // 戻るボタンで、置いた形のままの表に戻らないように
    addEventListener("pagehide", stop);
  }
}
