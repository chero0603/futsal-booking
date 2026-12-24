// 台帳の表を、マウスで直接さわる（/assets/ledger-drag.js）。空きをなぞると、その長さで入れる欄を、予約か休業を動かすか、
// 右の端を引くと、その日時とコートを入れた「直す」欄を開く。ここでは何も保存しない（確かめて保存するのは、開いた画面。
// src/features/ledger/new.ts・edit.ts・closures.ts）。マウスのイベントだけを見るので、タッチでは、いつもどおり画面が動く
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
    // つなげて貸すコートの予約は、使う面のすべてにマスがある
    const parts = isFree ? [row] : rowsOf(row).filter((other) => ownCells(other, linkOf(cell)).length);
    // 1 日の休業と、表の端で切れているものは、日とコートだけを動かす
    const isAllDay = span.start === 0 && span.end === DAY;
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
      href: linkOf(cell),
      isShut: cell.matches(".shut"),
      isEdge: !isFree && !keepsTime && cell.getBoundingClientRect().right - x <= EDGE,
      parts: parts.map((part) => rowsOf(part).indexOf(part)),
      // 日ごとの、置ける所（src/domain/ledger.ts の dropsOn）
      drops: JSON.parse(scale().dataset.drops),
    };
  }
  const isUsed = (cell) => !cell.matches(".free");
  const usedCells = (row) => [...row.querySelectorAll("li[data-start]")].filter(isUsed);
  /** 行のうち、その予約か休業（href）がいまいる所 */
  const ownCells = (row, href) => usedCells(row).filter((cell) => linkOf(cell) === href);

  /** いまのマウスの位置での、置く先。表の外なら null */
  function targetOf({ x, y, from, row, span, isFree, keepsTime, isEdge, parts }) {
    const step = Number(scale().dataset.step);
    const near = (minutes) => Math.round(minutes / step) * step;
    const [at, now] = [minutesAt(row, from.x), minutesAt(row, x)];
    if (isFree) {
      const start = Math.floor(Math.min(at, now) / step) * step;
      return { rows: [row], start, end: Math.max(Math.ceil(Math.max(at, now) / step) * step, start + step) };
    }
    const own = parts.map((i) => rowsOf(row)[i]);
    if (isEdge) return { rows: own, start: span.start, end: Math.max(near(now), span.start + step) };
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
  /** いまの行のまま動かすか。つなげて貸すコートの予約は、いつもいまの行のまま */
  const isOwnRow = (row) => rowsOf(row).indexOf(row) === held.parts[0];
  /**
   * 置く先で借りるコート（休業なら、休みにする面）の ID。置けなければ undefined。開いた画面で保存できるかと、同じ決まりにする
   * （docs/booking.md「台帳」）
   */
  function courtAt({ rows: [row], start, end }) {
    const day = row.closest(".day");
    const { fixed, courts } = held.drops[day.id];
    if (fixed && day !== held.row.closest(".day")) return undefined;
    const surface = row.dataset.court;
    const step = Number(scale().dataset.step);
    /** その面に、つかんでいるもののほかの予約か休業が無いか */
    const isEmpty = (id) =>
      usedCells(rowsOf(row).find((other) => other.dataset.court === id)).every(
        (cell) => linkOf(cell) === held.href || spanOf(cell).end <= start || end <= spanOf(cell).start,
      );
    const isLent = ({ open }) =>
      [start, end].every((at) => at % step === 0) && open.some(([from, to]) => from <= start && end <= to);
    const lent = courts.filter(({ on }) => on.includes(surface));
    // 休業は 1 面ずつ。1 日の休業は、営業時間によらない
    if (held.isShut)
      return isEmpty(surface) && lent.some((court) => held.isAllDay || isLent(court)) ? surface : undefined;
    // いまの行のままなら、いまのコート（使う面が同じもの）のまま動かす
    const own = held.parts.map((i) => rowsOf(row)[i].dataset.court);
    const isOwn = ({ on }) => on.length === own.length && on.every((id) => own.includes(id));
    const choices = held.isFree || !isOwnRow(row) ? lent : lent.filter(isOwn);
    return choices.find((court) => isLent(court) && court.on.every(isEmpty))?.id;
  }
  const canPlace = (target) => isSamePlace(target) || courtAt(target) !== undefined;

  /** 置く先を、表に重ねて見せる。置けない所なら、置けないと分かる形にする */
  function show(target) {
    const isPlaceable = target !== null && canPlace(target);
    const place = target && [
      target.rows[0].closest(".day").id,
      rowsOf(target.rows[0]).indexOf(target.rows[0]),
      target.start,
    ];
    // 前と同じ所なら、作り直さない
    const shown = [place, target?.end, isPlaceable].join();
    if (shown === held.shown) return;
    held.shown = shown;
    for (const ghost of ledger.querySelectorAll(".ghost")) ghost.remove();
    ledger.classList.toggle("refused", !isPlaceable);
    if (!target) return;
    const { start, end } = visible(target);
    for (const row of target.rows) {
      const ghost = document.createElement("li");
      ghost.className = `ghost s${(start - spanOf(scale()).start) / SLOT} n${(end - start) / SLOT}`;
      ghost.ariaHidden = "true";
      const label = document.createElement("b");
      label.textContent = `${clock(target.start)}〜${clock(target.end)}${isPlaceable ? "" : " には置けません"}`;
      if (row === target.rows.at(-1)) ghost.append(label);
      row.querySelector(".line").append(ghost);
    }
  }

  /** つかんでいるあいだ、置く先を見せ続ける。画面の上下の端では、画面を送る */
  function follow() {
    if (!held) return;
    if (held.y < SCROLL_ZONE) scrollBy(0, -SCROLL_STEP);
    if (held.y > innerHeight - SCROLL_ZONE) scrollBy(0, SCROLL_STEP);
    show(targetOf(held));
    requestAnimationFrame(follow);
  }

  function begin() {
    isDragging = true;
    ledger.classList.add("dragging");
    if (!held.isFree)
      for (const cell of ledger.querySelectorAll("li[data-start]"))
        cell.classList.toggle("grabbed", isUsed(cell) && linkOf(cell) === held.href);
    follow();
  }
  /** やめる。表を元に戻す */
  function stop() {
    held = null;
    ledger.classList.remove("dragging", "refused");
    for (const ghost of ledger.querySelectorAll(".ghost")) ghost.remove();
    for (const cell of ledger.querySelectorAll(".grabbed")) cell.classList.remove("grabbed");
  }

  /** 置いた先を入れて開く画面。空きなら入れる画面、予約か休業なら直す画面 */
  function urlOf(target) {
    const { rows, start, end } = target;
    const [row] = rows;
    const day = row.closest(".day").id;
    const url = new URL(held.href);
    if (!held.isFree) url.pathname += "/edit";
    // 予約か休業を動かしたときは、別の行に移したときだけ、コートを変える
    if (held.isFree || !isOwnRow(row)) url.searchParams.set("court", courtAt(target));
    url.searchParams.set("date", day.slice(2));
    url.searchParams.set("start", start);
    url.searchParams.set("end", end);
    url.hash = day;
    return url;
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
    document.addEventListener("mousedown", (event) => {
      isDragging = false;
      const cell = event.target.closest(".ledger .line a")?.parentElement;
      // イベントは、動かせない（docs/booking.md「イベント」）
      if (!cell || cell.matches(".event") || event.button || !wide.matches) return;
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
      // 開くまでは、置いた形のまま見せる
      if (url) held = null;
      else stop();
      if (url) visit(url);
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
