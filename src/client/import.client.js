// 表を取り込む画面の動き（/assets/import.js。先に読み込む /assets/import-rules.js を使う）。
// - CSV のファイルを読んで、貼り付けの欄に入れる
// - 表を 500 行ずつ、裏では決まった行数ずつ送り、返った画面を 1 つに並べて出す（data-part を並べ、data-sum を足す）。途中で止まったら、続きから送る
// - コートなどの名前を合わせる画面だけは、表の最後の行までを先に送り、出てくる名前を集める（data-names）
// 画面の中身は、どれもサーバーが作る（src/features/import/views.ts）。表は、この画面の中にだけ持つ。スクリプトが動かなければ、同じ画面を
// フォームで送り合う
{
  const { decode, records } = globalThis.importRules;
  const main = document.querySelector("main");
  /** 1 回に取り込む行。裏で 1 回に送る行は、表の種類で違うので、画面から読む（data-max。src/domain/import.ts の MAX_PARTS） */
  const RUN = 500;
  /** 列を合わせるために送る、見出しの後の行 */
  const SAMPLES = 5;
  /** 返事を、これより長くは待たない */
  const PATIENCE = 30_000;
  const MAX_BYTES = 5_000_000;

  const find = (selector, on = main) => on.querySelector(selector);
  const findAll = (selector, on = main) => [...on.querySelectorAll(selector)];
  const isFilled = (row) => /[^\s,"]/.test(row);

  /**
   * 開いた画面と、そこまでに送ったもの。「戻る」で出し直せるように、欄に入れたものごと持つ。
   * - table: 貼り付けた表の行（rows）と列の数（width）・合わせた列（columns）・取り込んだ回の番号（runs）
   * - at: この画面で扱っている 500 行が、表の何行目からか（見出しを除いて 0 から）
   * - known: それより前の行のうち、後の行と比べるもの（取り込む前から登録されていた人など。取り込んだものは、サーバーが見分ける）
   * - work: ここから送っているか、途中で止まったもの（bodies）と、返った画面（pages）、次の画面に渡すもの（next）
   */
  const screens = [{ table: null, at: 0, known: [] }];
  let step = 0;
  let isBusy = false;

  // ---------- 送るもの ----------

  /** 次に確かめる 500 行。表の at 行目から先の、はじめに中身のある行から（無ければ、at 行目から） */
  function startAt(table, at, known) {
    const blanks = table.rows.slice(Number(table.columns.get("skip")) + at).findIndex(isFilled);
    return { table, at: at + Math.max(blanks, 0), known };
  }

  /**
   * 表の at 行目からの count 行を、size 行ずつに分けたもの。空の行だけの分は除く。はじめの 1 つは、空でも残す（サーバーが、貼り付け直す
   * 画面を返す）
   */
  function partsFrom({ table: { rows, width, columns }, at }, count, size) {
    const skip = Number(columns.get("skip"));
    const lines = rows.slice(skip + at, skip + at + count);
    const starts = Array.from({ length: Math.ceil(lines.length / size) || 1 }, (_, i) => i * size);
    const isSent = (from) => from === 0 || lines.slice(from, from + size).some(isFilled);
    return starts.filter(isSent).map((from) => {
      const body = new URLSearchParams(columns);
      body.set("text", [...rows.slice(0, skip), ...lines.slice(from, from + size)].join(""));
      body.set("first", skip + at + from + 1);
      // 分けた行だけでは、どこで行と列を分けるかが、分からないことがある
      body.set("width", width);
      return body;
    });
  }

  /** 確かめる画面の form を、分（data-part）ごとに分けたもの。分の外の欄は、どれにも入れる */
  const partsIn = (form) =>
    findAll("[data-part]", form).map((part) => {
      const isSent = (el) =>
        el.matches("[name]:enabled:is([type=hidden], [type=text], :checked, select, textarea)") &&
        (part.contains(el) || !el.closest("[data-part]"));
      return new URLSearchParams([...form.elements].filter(isSent).map(({ name, value }) => [name, value]));
    });

  /** 貼り付けた表の行（終わりの空の行は除く）と列の数。大きすぎて、ブラウザが読み切れなければ（records の例外）null */
  function readTable(text) {
    try {
      const { rows, width } = records(text);
      return { rows: rows.slice(0, rows.findLastIndex(isFilled) + 1), width };
    } catch {
      return null;
    }
  }

  /** 押したボタン（action）で、送るものと、次の画面に渡すもの。貼り付けた表が大きすぎれば、送らずに知らせて null */
  function workOf(form, action) {
    const { table, at, known } = screens[step];
    const size = Number(form.dataset.max);
    if (action === "columns") {
      const read = readTable(form.elements.text.value);
      find("[data-large]", form).hidden = read !== null;
      if (!read) return null;
      const { rows, width } = read;
      const top = rows.findIndex(isFilled) + 1;
      const text = [...rows.slice(0, top), ...rows.slice(top).filter(isFilled).slice(0, SAMPLES)].join("");
      const next = { table: { rows, width, runs: new Set() }, at: 0, known: [] };
      return { bodies: [new URLSearchParams({ text, width })], next };
    }
    if (action === "next") {
      const more = findAll("[data-known]", form).map(({ value }) => value);
      const columns = new URLSearchParams(table.columns);
      for (const { name, value } of findAll("[data-keep]", form)) columns.set(name, value);
      const next = startAt({ ...table, columns }, at + RUN, [...known, ...more].filter(Boolean));
      return { bodies: partsFrom(next, RUN, size), next };
    }
    if (find("[data-part]", form)) return { bodies: partsIn(form), next: { table, at, known } };
    const next = startAt({ ...table, columns: new URLSearchParams(new FormData(form)) }, 0, []);
    return { bodies: partsFrom(next, action === "names" ? Infinity : RUN, size), next };
  }

  // ---------- 出す ----------

  /** 表の残りの行。まだ列を合わせていなければ 0 */
  function restOf({ table, at }) {
    return table?.columns ? table.rows.length - Number(table.columns.get("skip")) - at - RUN : 0;
  }

  /**
   * 取り込んでいる途中（bodies のうち、pages まで返ったところ）で断られたときの、まだ入っていない行。入れた分は、直しが要るまま残った行だけ。
   * 結果の画面から送り直したときは、どの分も前に入れてあるので、まだ送り直していない分も、いまの画面に残っている行だけ
   */
  function waitingOf({ rows, columns }, at, { bodies, pages }) {
    // はじめの分が入っていなければ、後の分も、確かめただけ（send）
    const entered = pages.filter(isDone);
    const isAgain = isDone(main);
    const shown = isAgain ? [...entered, ...findAll("[data-part]").slice(entered.length)] : entered;
    const lines = shown.flatMap((on) => findAll("fieldset[id^=row-]", on)).map(({ id }) => Number(id.slice(4)));
    const from = isAgain
      ? Number(columns.get("skip")) + at + RUN
      : Number.parseInt(bodies[entered.length].get("rows").slice(1)) - 1;
    return [...lines.map((n) => rows[n - 1]), ...rows.slice(from)];
  }

  /**
   * 断られたときに、貼り付けの欄に戻す表。見出しと、まだ取り込んでいない行（1 回も取り込んでいなければ、表の全体）。行の番号が変わるので、
   * 次は新しい表として送る（前の回の番号を付けると、同じ番号の、もう入った行と取り違えられて、入らない）
   */
  function leftOf({ table, at }, work) {
    const { rows, columns, runs } = table;
    if (!runs.size) return rows.join("");
    const skip = Number(columns.get("skip"));
    return [...rows.slice(0, skip), ...(work.isRun ? waitingOf(table, at, work) : rows.slice(skip + at))].join("");
  }

  /** スクリプトが動くときだけのものを出す */
  function ready() {
    for (const el of findAll("[data-file], [data-back], [data-kept]")) el.hidden = false;
    const [rest, next] = [find("[data-rest]"), find("[data-next]")];
    const count = restOf(screens[step]);
    if (!rest || count <= 0) return;
    find("b", rest).textContent = count;
    rest.hidden = false;
    if (next) next.hidden = false;
  }

  /** いまの画面を nodes に替える */
  function swap(nodes) {
    screens[step].nodes = [...main.childNodes];
    main.replaceChildren(...nodes);
    const at = find("[data-error-summary]") ?? find("h1");
    at.tabIndex = -1;
    at.focus();
    scrollTo(0, 0);
  }

  /** 返った画面にある、表の名前の欄（data-name）を、はじめの画面のまとまりに集める。同じ名前は 1 つにして、行の数を足す */
  function gatherNames(page, others) {
    for (const group of findAll("[data-names]", page)) {
      const fields = new Map(findAll("[data-name]", group).map((el) => [el.dataset.name, el]));
      for (const el of others.flatMap((on) => findAll(`[data-names=${group.dataset.names}] [data-name]`, on))) {
        const same = fields.get(el.dataset.name);
        if (same) same.dataset.rows = Number(same.dataset.rows) + Number(el.dataset.rows);
        else fields.set(el.dataset.name, el);
      }
      group.replaceChildren(...fields.values());
      for (const el of fields.values()) {
        const hint = find(".hint", el);
        if (hint) hint.textContent = `${el.dataset.rows} 行`;
      }
    }
    const many = find("[data-many]", page);
    if (many) many.hidden = findAll("[data-name]", page).length <= Number(many.dataset.many);
  }

  /** 開いて見る一覧（data-people）を、同じ種類どうしで 1 つにまとめ、数を出し直す */
  function gatherLists(page) {
    for (const list of findAll("[data-people]", page)) {
      const first = find(`[data-people="${list.dataset.people}"]`, page);
      if (first !== list) {
        find("ul", first).append(...findAll("li", list));
        list.remove();
      }
      find("summary b", first).textContent = findAll("li", first).length;
    }
  }

  /** 返った画面の、分ごとの一覧・数・誤りを、はじめの画面に集める */
  function gather([page, ...others]) {
    const parts = (on) => findAll("[data-part]", on);
    parts(page)[0]?.after(...others.flatMap(parts));
    for (const sum of findAll("[data-sum]", page))
      for (const other of others)
        sum.textContent = Number(sum.textContent) + Number(find(`[data-sum=${sum.dataset.sum}]`, other).textContent);
    for (const el of findAll("[data-when]", page))
      el.hidden = find(`[data-sum=${el.dataset.when}]`, page).textContent === "0";
    gatherLists(page);
    gatherNames(page, others);
    // どの分にも出る誤りは、1 回だけ出す
    const [summary, ...rest] = [page, ...others].flatMap((on) => findAll("[data-error-summary]", on));
    for (const link of rest.flatMap((list) => findAll("a", list)))
      if (!find(`[href="${link.hash}"]`, summary)) find("ul", summary).append(link.closest("li"));
    if (summary) find("dl", page)?.after(summary);
    return page;
  }

  /** 返った画面を出す。見出しが変われば、次の画面に進んだことにする。work は、その画面が返るまでに送ったもの */
  function show(pages, next, work) {
    const page = gather(pages);
    // 貼り付けの欄に戻るときは、入れてあったものを残す（送ったのは、表の一部だけなので）
    const [pasted, sent] = [find("#text"), find("#text", page)];
    if (sent) sent.value = pasted?.value ?? leftOf(next, work);
    // 欄に残すのは、貼り付けたままの行なので、確認の画面で直したところは、戻って送り直してもらう。コートを戻す前に「次へ」を押しても残す
    const fixed = find("[data-fixed]", page);
    if (fixed) fixed.hidden = !work.hasFixes && !find("[data-fixed]:not([hidden])");
    const isNext = find("h1", page).textContent !== find("h1").textContent;
    swap(find("main", page).childNodes);
    if (isNext) {
      step += 1;
      history.pushState({ step }, "");
    }
    screens[step] = next;
    ready();
  }

  addEventListener("popstate", ({ state }) => {
    if (!state || state.step === step) return;
    // 送っている間は、動かさない
    if (isBusy) return history.go(step - state.step);
    const to = screens[state.step];
    if (!to?.nodes) return;
    swap(to.nodes);
    step = state.step;
  });

  // ---------- 送る ----------

  /**
   * 途中で止まったことを知らせる。why は、わけ（data-why）、text は、サーバーが断ったわけの文。直した内容が送られないまま進まないよう、欄は
   * 「続ける」まで使えなくしておく
   */
  function stop({ why, text: refusal }, { pages, isRun }) {
    const box = find("[data-stop]");
    if (refusal) find("[data-why=refused]", box).textContent = refusal;
    for (const text of findAll("[data-why]", box)) text.hidden = text.dataset.why !== why;
    if (isRun) void showEntered(pages);
    box.hidden = false;
    box.scrollIntoView({ block: "center" });
  }

  /** ここまでに入った数を出す。返事が届かずに入ったものもあるので、回の画面に聞く。聞けなければ、返事（pages）で分かった数を出す */
  async function showEntered(pages) {
    const entered = find("[data-entered]");
    const [count, least] = [find("b", entered), find("[data-least]", entered)];
    const counts = pages.map((page) => Number(find("[data-sum=added]", page)?.textContent ?? 0));
    // 結果の画面から送り直しているときは、もう入っている数を下回らない
    const already = Number(find("[data-sum=added]")?.textContent ?? 0);
    count.textContent = Math.max(
      already,
      counts.reduce((sum, n) => sum + n, 0),
    );
    least.hidden = false;
    entered.hidden = false;
    const run = await ask(find("a", entered).href).then(parse, () => null);
    const exact = run && find("[data-count]", run)?.dataset.count;
    if (!exact) return;
    count.textContent = exact;
    least.hidden = true;
  }

  /** 送る（body が無ければ、開く） */
  const ask = (url, body) => fetch(url, { method: body ? "POST" : "GET", body, signal: AbortSignal.timeout(PATIENCE) });
  const parse = async (response) => new DOMParser().parseFromString(await response.text(), "text/html");
  /** 取り込んだ後の画面か */
  const isDone = (page) => Boolean(find("[data-sum=added]", page));

  /**
   * 1 つ送って、返った画面を受け取る。進めなければ、そのわけ（why）。貼り付けか、列を合わせるか、表に無いことをまとめて決める画面が返れば
   * （この分を断られたか、選んだものに誤りがあるか、これから決める）、後の分は送らずに、その画面だけを出す（isOnly）。first は、はじめの分の
   * 画面。取り込むのを断られていれば、後の分も入れずに、確かめるだけにする。入っていれば、この分が断られたところで止まる（まとめて決めた料金の
   * 種類が、途中で隠されたとき）
   */
  async function send(body, [first]) {
    if (first && !isDone(first) && body.get("do") === "run") body.set("do", "check");
    const response = await ask(location.pathname, body);
    if (response.status >= 500) return { why: "offline" };
    const page = await parse(response);
    if (find("[data-again]", page) || new URL(response.url).pathname === "/staff/login") return { why: "stale" };
    const isOnly = !find("[data-part], [data-names]", page);
    if (first && !isOnly && isDone(first) && !isDone(page))
      return { why: "refused", text: find("[data-error-summary] li:not(:has(a))", page).textContent };
    if (find("[data-import]", page)) return { page, isOnly };
    // 使えなくなったか、その回をほかの画面で取り消した
    return { moved: response.url };
  }

  /** 残りを順に送り、終わったら出す */
  async function go() {
    const { work } = screens[step];
    const { bodies, pages, next } = work;
    const [status, box] = [find("[data-progress]"), find("[data-stop]")];
    isBusy = true;
    box.hidden = true;
    for (const form of findAll("form")) form.inert = true;
    let last = {};
    while (!last.why && !last.moved && !last.isOnly && pages.length < bodies.length) {
      status.textContent = `${Math.round((pages.length / bodies.length) * 100)}% まで終わりました。この画面を開いたまま、お待ちください。`;
      status.hidden = false;
      const body = bodies[pages.length];
      // 表の前の方の行と、同じ人や、重なる時間を、見つけられるように
      body.set("seen", [...next.known, ...pages.map((page) => find("[data-seen]", page)?.value)].join("\n"));
      last = await send(body, pages).catch(() => ({ why: "offline" }));
      if (last.page) pages.push(last.page);
    }
    isBusy = false;
    status.hidden = true;
    if (last.why) return stop(last, work);
    for (const form of findAll("form")) form.inert = false;
    screens[step].work = null;
    if (!last.moved) return show(last.isOnly ? [last.page] : pages, next, work);
    screens[step].table = null;
    location.assign(last.moved);
  }

  /**
   * 直しが要る行の CSV を保存する。フォームで送ると、本人の確認が切れていたときに画面が替わり、表が消える。行（left）は、500 行分だと、送れる
   * 大きさを超えることがあるので、サーバーからは見出しだけを受け取り、手元で足す
   */
  async function save(form) {
    const body = new URLSearchParams(new FormData(form));
    const rows = body.getAll("left").map((row) => `${row}\r\n`);
    body.delete("left");
    body.set("do", "left");
    const file = await ask(location.pathname, body)
      .then((response) => response.blob())
      .catch(() => null);
    const isFile = file?.type.startsWith("text/csv") ?? false;
    find("[data-unsaved]", form).hidden = isFile;
    if (!isFile) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([file, ...rows], { type: file.type }));
    link.download = "naosu.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), PATIENCE);
  }

  /** 欄に、はじめから入っていた値 */
  const originalOf = (el) =>
    el.matches("select")
      ? ([...el.options].find((one) => one.defaultSelected) ?? el.options[0]).value
      : el.defaultValue;

  /** 欄を直したのに「続きを確かめる」が押されたら、1 回目は、まだ入っていないことを知らせて止める */
  function isUnsent(form) {
    const notice = find("[data-unsent]", form);
    const isEdited = [...form.elements].some(
      (el) => el.matches("[type=text], textarea, select") && el.value !== originalOf(el),
    );
    if (!isEdited || !notice.hidden) return false;
    notice.hidden = false;
    return true;
  }

  document.addEventListener("submit", (event) => {
    const { target: form, submitter } = event;
    if (form.id === "left") {
      event.preventDefault();
      void save(form);
    }
    if (!form.matches("[data-import]")) return;
    const action = submitter.value;
    // このスクリプトが動く前に、フォームで送られていれば（表を持っていない）、そのままフォームで送り合う
    if (action !== "columns" && !screens[step].table) return;
    event.preventDefault();
    if (isBusy || (action === "next" && isUnsent(form))) return;
    const work = workOf(form, action);
    if (!work) return;
    const { bodies, next } = work;
    const { runs } = next.table;
    if (action === "run") runs.add(form.elements.run.value);
    for (const body of bodies) {
      body.set("do", action === "next" ? "check" : action);
      body.set("earlier", [...runs].join());
    }
    // 直す欄のある画面から、その欄も送ったか（続きを確かめるときは、送らない）
    const hasFixes = action !== "next" && find("[data-part]", form) !== null;
    screens[step].work = { bodies, pages: [], next, isRun: action === "run", hasFixes };
    void go();
  });
  document.addEventListener("click", (event) => {
    const { target } = event;
    if (target.matches("[data-resume]")) void go();
    // 同じ名前のファイルを直して選び直したときも、読み直す
    if (target.matches("#file")) target.value = "";
    // 誤りの一覧から欄へ移るときに、「戻る」の履歴を増やさない
    if (target.matches("[data-error-summary] a")) {
      event.preventDefault();
      document.getElementById(target.hash.slice(1)).focus();
    }
  });
  const readFile = async ({ target }) => {
    const [file] = target.files ?? [];
    if (!file) return;
    const text = file.size > MAX_BYTES ? null : decode(new Uint8Array(await file.arrayBuffer()));
    document.getElementById("file-error").hidden = text !== null;
    document.getElementById("text").value = text ?? "";
  };
  document.addEventListener("change", (event) => void readFile(event));
  // 送っている間と、途中で止まったときと、取り込んだ後に表の行が残っているときは、画面を離れる前に確かめる
  addEventListener("beforeunload", (event) => {
    if (screens[step].work || (find("[data-next]") && restOf(screens[step]) > 0)) event.preventDefault();
  });
  history.replaceState({ step }, "");
  ready();
}
