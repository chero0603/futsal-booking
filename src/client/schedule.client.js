// スケジュール表の画面（お客さんの表・台帳）と「今日」の動き（/assets/schedule.js）。
// - 1 分ごとと、ほかの画面から戻ったときに、同じ画面を取り直し、data-fresh の中の、変わった所だけを直す
// - 台帳で予約か休業を入れる・直す途中（form[data-draft]）なら、欄を変えたときにも取り直し、欄も直す。入れた内容を送って
//   （do=draft。保存はしない）、お客さんの名前・料金・空きの入った画面を受け取る（src/features/ledger/new.ts・edit.ts・closures.ts）
// - お客さんの表では、○ を押すと、枠を選ぶ所（.slot）を、表の上の窓（dialog）に出す。窓を開くと履歴が 1 つ増えるので、「戻る」でも閉じる
// - 窓で札を選ぶと、同じ画面のまま、選んだとおりに出し直す。選んであるものは、いつも URL に入れる
// 画面の中身は、どれもサーバーが作る。スクリプトが動かないときや、取り直せないときは、リンクのとおりに、同じ内容が普通のページで開く
{
  const MINUTE = 60_000;
  /** 返事を、これより長くは待たない */
  const PATIENCE = 10_000;
  /** 窓と、選んだ枠や画面の端とのあいだ（px） */
  const GAP = 8;
  /** 枠を選ぶ窓。お客さんの表にだけある */
  const sheet = document.querySelector("dialog");
  /** 窓を、選んだ枠のそばに出す幅（schedule-css.ts）。これより狭ければ、下から出す */
  const wide = matchMedia("(min-width:1200px)");

  // ---------- 変わった所だけを直す ----------

  /**
   * 同じ所か。class と id は、それが何か（マスなら、空きか予約かと、その時刻）を表す。目盛りの数のように、同じ所のままで変わる値を
   * 入れると、丸ごと作り直されて、見ている所が失われる
   */
  const isSame = (a, b) => a.nodeName === b.nodeName && a.id === b.id && a.className === b.className;

  /**
   * いまの now を、取り直した next と同じにする。変わらない所は作り直さないので、フォーカスと、横に送った位置が残る。
   * 表に出すコートの組（ラジオボタン）は、見ている人が選んだままにする
   */
  function patch(now, next) {
    if (now.isEqualNode(next) || now.type === "radio") return;
    if (now.nodeType === Node.TEXT_NODE) {
      now.data = next.data;
      return;
    }
    for (const name of now.getAttributeNames()) if (!next.hasAttribute(name)) now.removeAttribute(name);
    for (const { name, value } of next.attributes) now.setAttribute(name, value);
    const [rest, fresh] = [now, next].map((el) => [...el.childNodes]);
    for (const child of fresh) {
      // タグの間の改行は、すぐ次にあるものとだけ比べる（あいだにある、残したいものを追い越さないように）
      const index = rest.findIndex((old, i) => isSame(old, child) && (i === 0 || child.nodeType !== Node.TEXT_NODE));
      const passed = rest.splice(0, index + 1);
      const old = passed.pop();
      for (const gone of passed) gone.remove();
      if (old) patch(old, child);
      else now.insertBefore(child, rest[0] ?? null);
    }
    for (const gone of rest) gone.remove();
  }

  // ---------- 取り直す ----------

  /** 台帳の、予約か休業を入れる・直す欄。ほかの画面には無い */
  const form = document.querySelector("form[data-draft]");
  /** いちばん新しく頼んだものの番号。返事が来たときに、これより古ければ使わない */
  let latest = 0;
  let waiting = 0;
  /** 最後に変えた欄か、選んだ札。その画面を受け取るまで残す（通信が切れていたら、次の取り直しで受け取る） */
  let changed = null;

  /**
   * 台帳の欄の内容。打っている途中の欄（まだ変え終えていないか、日付としてそろっていない欄）は、前に受け取った値にする（途中の日付や
   * 名前では、表が別の週に、料金が別の人のものになる）
   */
  function draftOf() {
    const draft = new FormData(form);
    const at = document.activeElement;
    const isDone = at === changed && at.validity.valid;
    if (!isDone && at.matches("form[data-draft] :is(input:not([type=checkbox]), textarea)"))
      draft.set(at.id, at.defaultValue);
    draft.set("do", "draft");
    // 欄を変えていないか、チーム名を変えただけなら、種類と料金の欄は直さない（fill）ので、欄のそばの知らせも、欄のとおりにしてもらう
    if (!changed || changed.matches("#teamName")) draft.set("refresh", changed?.id ?? "1");
    return draft;
  }

  /**
   * 電話番号からお客さんを引いている間に、名前を打っていたら、その欄。引いた人とは別の人かもしれないので、チーム名などを入れずに、
   * その名前で引き直す
   */
  function renamed(page, sent) {
    const [known, name] = [page.getElementById("known"), document.getElementById("name")];
    return known && known.value !== sent.get("known") && name.value !== sent.get("name") ? name : null;
  }

  /**
   * 台帳の欄を、受け取った画面のとおりに直す。欄を変えていなければ、日時とコートの欄（選べるものと誤りが、ほかの人の予約で変わる）
   * だけにする。チーム名を変えただけなら、その欄（表に出るかの説明が変わる）も直す。ほかの欄は、施設が料金を変えたときに黙って
   * 変わらないように、触れない。sent（送った内容）と違う値の欄は、打っている途中なので、値を変えない
   */
  function fill(page, sent) {
    const fresh = page.querySelector("form[data-draft]").elements;
    const place = "#date, #start, #end, #court";
    const linked = !changed ? place : changed.matches("#teamName") ? `${place}, #teamName, #hideTeam` : "*";
    for (const control of form.elements) {
      const next = fresh[control.id];
      if (!next || !control.matches(linked)) continue;
      const value = control.value === sent.get(control.id) ? next.value : control.value;
      patch(control.closest(".field") ?? control, next.closest(".field") ?? next);
      if (control.value !== value) control.value = value;
      // 表で動かした後の、確かめるだけの形では、欄をたたんである（views.ts の folded）。誤りが出たら、開いて見せる
      if (control.matches("[aria-invalid]")) control.closest("details")?.toggleAttribute("open", true);
    }
    for (const next of page.querySelectorAll("[data-live]")) patch(document.getElementById(next.id), next);
    listErrors();
  }

  /**
   * 複製で、コートと種類を選び直してもらう案内は、取り直すたびに確かめる（new.ts の swapErrors）ので、欄のそばから消えたら、上の誤りの
   * 一覧からも消す。ほかの誤りは、ボタンを押すまで直ったか分からないので、残す
   */
  function listErrors() {
    const summary = document.querySelector("[data-error-summary]");
    for (const id of ["court", "kind"]) {
      if (document.getElementById(`${id}-error`)?.textContent) continue;
      summary?.querySelector(`a[href="#${id}"]`)?.closest("li").remove();
    }
    if (!summary?.querySelector("li")) summary?.remove();
  }

  /**
   * 直しているものを、もう直せないか。ほかの人が休業をやめたら、もうないと知らせる台帳（closures.ts の toTable）に、予約を取り消すか
   * 「来なかった」にしたら、その予約の画面（edit.ts の current）に移されていて、欄が無い。欄の URL を開き直しても、同じ画面が開く。
   * ログインが切れたときの画面とは、台帳の表があることで見分ける。料金をすべて消した後に、最後の休業をやめると、表も無くなるので、
   * もうないという知らせ（done）でも見分ける
   */
  const isGone = (page, { url }) =>
    !page.querySelector("form[data-draft]") &&
    (page.querySelector("[data-fresh]") || new URL(url).searchParams.get("done") === "gone");

  /** いまの URL の画面を取り直して、出す。台帳の欄があれば、その内容（draftOf）を送り、欄も直す */
  async function load() {
    const turn = ++latest;
    const sent = form && draftOf();
    waiting += 1;
    try {
      const signal = AbortSignal.timeout(PATIENCE);
      const response = await (form
        ? fetch(form.action, { method: "POST", body: new URLSearchParams(sent), signal })
        : fetch(location.href, { signal }));
      const text = await response.text();
      tidy();
      if (turn !== latest) return;
      const page = new DOMParser().parseFromString(text, "text/html");
      const name = form && renamed(page, sent);
      if (name) {
        changed = name;
        return load();
      }
      // 台帳の表をつかんで動かしている間（ledger-drag.client.js）は、置く先が分からなくならないように、表はそのままにする
      const isDragging = document.querySelector(".dragging") !== null;
      if (form && isGone(page, response)) {
        // 「戻る」で、もう使えない欄に戻らないように、置き換える
        if (!isDragging) location.replace(form.action);
        return;
      }
      if (!isDragging) show(page);
      if (form) fill(page, sent);
      changed = null;
    } catch (error) {
      // 窓を閉じた後に失敗したのなら、投げずに、閉じたままにする（投げると、follow が、枠を選んだ画面を開き直す）
      tidy();
      if (turn === latest) throw error;
    } finally {
      waiting -= 1;
    }
  }

  /**
   * はじめから選んであるもの（コート・おわり・種類）も、URL に入れる。入れないと、選んでいる間に取れなくなったときに、知らせずに、
   * 別のものに変わってしまう。どれも、進む先の URL に入っている。おわり（end）がもうあれば、選んだ後なので変えない（選んだとおりに
   * できなかったときの知らせを、選び直すまで出しておく）
   */
  function keepChoice() {
    const next = document.querySelector(".slot .btn");
    const url = new URL(location.href);
    if (!next || url.searchParams.has("end")) return;
    for (const [name, value] of new URL(next.href).searchParams) url.searchParams.set(name, value);
    history.replaceState(history.state, "", url);
  }

  /** 受け取った画面（はじめは、いまの画面）を出す。枠を選んでいれば、窓に出す */
  function show(page) {
    const [fresh, slot] = ["[data-fresh]", ".slot"].map((selector) => page.querySelector(selector));
    // ログインが切れたときや、サーバーの調子が悪いときは、別の画面が返る
    if (!fresh) throw new Error("表の無い画面が返った");
    patch(document.querySelector("[data-fresh]"), fresh);
    if (sheet && slot) showSheet(slot);
    keepChoice();
  }

  /** 選ぶ所 slot を、窓に出す。もう開いていれば、変わった所だけを直す */
  function showSheet(slot) {
    if (sheet.open) {
      const height = sheet.offsetHeight;
      patch(sheet.firstElementChild, slot);
      // 知らせが増えて窓が高くなったら、選んだ枠が隠れないようにし直す
      if (sheet.offsetHeight !== height) reveal();
      return;
    }
    sheet.showModal();
    sheet.replaceChildren(slot);
    // 横に送って選ぶスマホで、選んであるものを見せる
    for (const pick of sheet.querySelectorAll("[aria-current]")) {
      const list = pick.closest(".picks");
      const [area, at] = [list, pick].map((el) => el.getBoundingClientRect());
      list.scrollLeft += at.left - area.left - (area.width - at.width) / 2;
    }
  }

  // ---------- 枠を選ぶ窓 ----------

  /** 押した ○ の位置。押してから、窓を開くまで */
  let pressed = null;
  /** 枠を選んでいるか */
  const isChoosing = () => new URLSearchParams(location.search).has("start");
  /** 見ている表の、先頭の日 */
  const firstDay = () => document.querySelector(".day").id.slice(2);
  /** 表に出ている枠。つなげて貸すコートでは、使う面ごとにある */
  const allFrames = () => [...document.querySelectorAll(".frame")];

  /** 枠のすべてを囲む四角。無ければ undefined */
  function around(frames) {
    if (!frames.length) return undefined;
    const boxes = frames.map((frame) => frame.getBoundingClientRect());
    const edge = (outer, side) => outer(...boxes.map((box) => box[side]));
    return {
      left: edge(Math.min, "left"),
      top: edge(Math.min, "top"),
      right: edge(Math.max, "right"),
      bottom: edge(Math.max, "bottom"),
    };
  }

  /**
   * 広い画面で、窓を、選んだ枠の右か左に置く。入らなければ、下か上に置く。枠にかからない間は動かさない（選ぶたびに、押すものが
   * マウスの下から逃げないように）。狭い画面では、いつも下に出る（schedule-css.ts）
   */
  function place() {
    const box = around(allFrames()) ?? pressed;
    if (!sheet.open || !box) return;
    const { left, top, width, height } = sheet.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const [maxX, maxY] = [clientWidth - width - GAP, clientHeight - height - GAP];
    const inside = (value, max) => Math.max(GAP, Math.min(value, max));
    const [x, y] = [inside(box.left, maxX), inside(box.top, maxY)];
    const isClear = ([atX, atY]) =>
      atX === inside(atX, maxX) &&
      atY === inside(atY, maxY) &&
      (box.right <= atX || atX + width <= box.left || box.bottom <= atY || atY + height <= box.top);
    const [toX, toY] = [
      ...(sheet.style.length ? [[left, inside(top, maxY)]] : []),
      [box.right + GAP, y],
      [box.left - GAP - width, y],
      [x, box.bottom + GAP],
      [x, box.top - GAP - height],
    ].find(isClear) ?? [box.left + box.right < clientWidth ? maxX : GAP, y];
    sheet.style.setProperty("--x", `${toX}px`);
    sheet.style.setProperty("--y", `${toY}px`);
  }

  /**
   * 選んだ枠が見えるようにする。コートの組を切り替え、狭い画面では、窓に隠れない所まで表を送り、広い画面では窓を動かす。
   * 組は、コートの class（g1、g2 …）と同じ名前のラジオボタンで選ぶ（schedule.ts）
   */
  function reveal() {
    if (!sheet?.open) return;
    document.documentElement.style.setProperty("--sheet", `${sheet.offsetHeight}px`);
    const frames = allFrames();
    const group = document.getElementById(frames[0]?.closest(".court").classList[1]);
    if (group) group.checked = true;
    for (const frame of frames) frame.scrollIntoView({ block: "nearest", inline: "nearest" });
    place();
    pressed = null;
  }

  /** いまの URL の画面にする。取り直せないときは、must なら、普通のページとして開く */
  function follow(must) {
    load().then(reveal, () => {
      if (!must) return;
      // 開いた画面では、枠の見える所へ送るので、ブラウザには、いまの位置へ戻させない
      history.scrollRestoration = "manual";
      location.reload();
    });
  }

  /** link を選び、いまの URL の画面を受け取る。正しい印には、受け取った画面が直す */
  function select(link) {
    // 押したことが、すぐ分かるようにする
    for (const other of link.closest("ul").querySelectorAll("[aria-current]")) other.removeAttribute("aria-current");
    link.setAttribute("aria-current", "true");
    // 前に選んだもののまま進まないように、受け取るまでは「この内容で進む」を押せなくする
    document.querySelector(".slot .btn")?.toggleAttribute("inert", true);
    follow(true);
  }

  /**
   * 札 link を選んだ後の URL。札の URL は、出ている画面をもとにしているので、返事を待つ間に続けて選んだときは、いまの URL の、その札の
   * 組（ul の data-name）の値だけを替える。はじまりを替えたら、長さを保つ（features/facility/slot.ts と同じ）
   */
  function pickedUrl(link) {
    const [picked, current] = [link.href, location.href].map((href) => new URL(href));
    const [to, now] = [picked.searchParams, current.searchParams];
    const { name } = link.closest("ul").dataset;
    if (changed) {
      if (name === "start") now.set("end", now.get("end") - now.get("start") + Number(to.get("start")));
      now.set(name, to.get(name));
      return current;
    }
    // 選んでいる間も、見ている 7 日のままにする
    if (now.has("from")) to.set("from", now.get("from"));
    return picked;
  }

  /** 窓の札を選ぶ */
  function pick(link) {
    history.replaceState(history.state, "", pickedUrl(link));
    changed = link;
    select(link);
  }

  /** 表の ○ を押して、窓を開く */
  function press(link) {
    pressed = link.getBoundingClientRect();
    const url = new URL(link.href);
    // 選んでいる間も、見ている 7 日のままにする
    url.searchParams.set("from", firstDay());
    if (isChoosing()) history.replaceState(history.state, "", url);
    else {
      // 閉じて戻る先の URL から # を外す。残すと、戻ったときに、ブラウザがその日へ動かして、○ からフォーカスを外す
      history.replaceState(history.state, "", location.pathname + location.search);
      history.pushState({ sheet: true }, "", url);
    }
    // 閉じたときに戻る所。リンクを押してもフォーカスしないブラウザがある
    link.focus({ preventScroll: true });
    select(link);
  }

  /** 窓の外を押したか。窓の余白（選択肢の左右など）を押したときも、押したものは窓そのものになるので、位置で見分ける */
  function isOutside({ target, clientX, clientY }) {
    const { left, top, right, bottom } = sheet?.getBoundingClientRect() ?? {};
    return target === sheet && (clientX < left || clientX >= right || clientY < top || clientY >= bottom);
  }

  /** 窓の外を押したら、閉じる。広い画面で、そこに ○ があれば、それで開き直す */
  function pressOutside({ clientX, clientY }) {
    sheet.close();
    const link = wide.matches && document.elementFromPoint(clientX, clientY)?.closest(".free a");
    if (link) press(link);
  }

  /** スマホの日付。縦の位置を変えずに、その日へ横に送る */
  function goTo({ hash }) {
    const day = document.getElementById(hash.slice(1));
    day.parentElement.scrollLeft = day.offsetLeft;
    day.querySelector("h2").focus({ preventScroll: true });
    history.replaceState(history.state, "", hash);
  }

  /**
   * 窓を閉じた後の片づけ。閉じた知らせ（close）は、次に画面を描き直すときに来るので、取り直しの返事か失敗のほうが先のこともある。
   * それを使う前にも呼び（load）、先に済ませる。もう済んでいるか、開き直していれば、何もしない
   */
  function tidy() {
    if (!sheet || sheet.open || !sheet.hasChildNodes()) return;
    sheet.replaceChildren();
    sheet.removeAttribute("style");
    for (const frame of allFrames()) frame.remove();
    // 「戻る」で閉じたときと、ほかの ○ を押して、これから開き直すとき
    if (!isChoosing() || pressed) return;
    // 閉じる前に頼んだものは、使わない
    latest += 1;
    // 開いたときに増やした履歴を戻す。はじめから枠を選んで開いた画面（ログインから戻ったときなど）なら、表だけの URL にする
    if (history.state?.sheet) history.back();
    else history.replaceState(null, "", `?from=${firstDay()}`);
  }
  sheet?.addEventListener("close", tidy);

  // 枠を選んで開いた画面では、はじめから窓に出す（窓を出せないブラウザでは、ここで止まり、普通のページのまま使える）
  if (document.querySelector(".slot")) show(document);
  reveal();

  const ACTIONS = [
    [".dates a", goTo],
    [".slot .picks a", pick],
    ...(sheet
      ? [
          [".free a", press],
          [".close", () => sheet.close()],
        ]
      : []),
  ];
  document.addEventListener("click", (event) => {
    const { target, detail } = event;
    const link = target.closest("a");
    const action = isOutside(event)
      ? () => pressOutside(event)
      : ACTIONS.find(([selector]) => link?.matches(selector))?.[1];
    // 続けて 2 回押したときの 2 回目は、開いたばかりの窓や、窓を閉じた後の表に当たるので、使わない
    const isRepeat = detail > 1 && (action || sheet?.open);
    if (!action && !isRepeat) return;
    // 新しいタブで開くときなどは、そのまま開く
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!isRepeat) action(link);
  });
  if (sheet) {
    addEventListener("popstate", () => {
      if (!isChoosing()) sheet.close();
      follow(isChoosing());
    });
    addEventListener("resize", place);
  }
  form?.addEventListener("change", ({ target }) => {
    // 日付は、年を 1 桁打つたびに変わる。選べる日になるまで待つ
    if (!target.validity.valid) return;
    // ほかの欄に関わらない欄では、頼まない
    if (target.matches("#memo, #note, #notify")) return;
    // ほかの欄を変えて、まだ受け取っていなければ、そのまま残す（チーム名だけにすると、料金などが、変える前のものになる）
    if (!changed || !target.matches("#teamName")) changed = target;
    load().catch(() => {});
  });

  function refresh() {
    if (!document.hidden && !waiting) load().catch(() => {});
  }
  setInterval(refresh, MINUTE);
  document.addEventListener("visibilitychange", refresh);
}
