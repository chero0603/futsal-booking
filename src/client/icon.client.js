// アイコンの切り抜き（/assets/icon.js。先に読み込む /assets/icon-rules.js の規則と、/assets/form.js の誤りの出し方を使う）。
// 選んだ画像を丸い枠の中に出し、ドラッグ・矢印キーで位置を、つまみ・＋−キーで大きさを決める。仕上がりを小さく見せ、
// 送るときに枠の中を正方形の PNG に描いて、選んだファイルと差し替える（EXIF は描き直すときに落ちる）。
// サーバーは受け取った画像を必ず確かめ、512×512 の WebP に作り直す（src/domain/icon.ts）。JavaScript が無いときは、
// 選んだ画像をそのまま送り、サーバーが中央を正方形に切り抜く
// 画面の作りは src/http/views/public-profile.ts（data-icon-form・data-cropper）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  // 先に読み込むスクリプトを読めていなければ、ここで止まる。JavaScript が無いときと同じく、選んだ画像をそのまま送れる
  const { iconFileError, iconPixelsError, broken } = globalThis.memberAuthIcon;
  const { show } = globalThis.memberAuthForm;
  const form = document.querySelector("[data-icon-form]");
  const input = form.querySelector("input[type=file]");
  const cropper = form.querySelector("[data-cropper]");
  const area = cropper.querySelector("canvas.crop-area");
  const preview = cropper.querySelector("canvas.crop-preview");
  const zoom = cropper.querySelector("input[type=range]");
  const nameInput = form.querySelector("#username");
  const count = form.querySelector("[data-count]");
  const remove = form.querySelector("[name=removeIcon]");
  const save = form.querySelector("button[type=submit]");
  const clear = form.querySelector(".clear-choice");
  const details = form.closest("details");
  const segmenter = Intl.Segmenter && new Intl.Segmenter("ja");

  /** 枠（area）の内側の大きさ。送る画像もこの大きさで描く */
  const SIZE = area.width;
  /** 選んだ画像と、枠の中での位置（左上）・倍率。選んでいなければ null、読み込んでいる間と断ったときは空 */
  let state = null;
  /** 指・マウス・ペンで動かしている間の、前の位置 */
  let drag = null;

  /** 画像が枠からはみ出さない（枠に隙間ができない）よう、位置を戻す */
  const clamp = () => {
    const { image, scale } = state;
    state.x = Math.min(0, Math.max(SIZE - image.width * scale, state.x));
    state.y = Math.min(0, Math.max(SIZE - image.height * scale, state.y));
  };

  /** 枠の中を、canvas いっぱいに描く */
  const drawCrop = (canvas) => {
    const { image, scale, x, y } = state;
    const k = canvas.width / SIZE;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, x * k, y * k, image.width * scale * k, image.height * scale * k);
  };

  const draw = () => {
    drawCrop(area);
    const ctx = area.getContext("2d");
    // 丸い枠の外を、文字の色（CSS の変数で決まる）で暗くする（ほかの会員には丸く見えるため）
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = getComputedStyle(area).color;
    ctx.beginPath();
    ctx.rect(0, 0, SIZE, SIZE);
    ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
    ctx.fill("evenodd");
    ctx.restore();
    const p = preview.getContext("2d");
    p.save();
    p.beginPath();
    p.arc(preview.width / 2, preview.height / 2, preview.width / 2, 0, Math.PI * 2);
    p.clip();
    drawCrop(preview);
    p.restore();
  };

  /** 倍率を変える（枠の中心に見えている点は動かさない） */
  const setZoom = (value) => {
    const z = Math.min(Number(zoom.max), Math.max(Number(zoom.min), value));
    const next = state.base * z;
    const cx = (SIZE / 2 - state.x) / state.scale;
    const cy = (SIZE / 2 - state.y) / state.scale;
    state.scale = next;
    state.x = SIZE / 2 - cx * next;
    state.y = SIZE / 2 - cy * next;
    zoom.value = String(z);
    clamp();
    draw();
  };

  const move = (dx, dy) => {
    state.x += dx;
    state.y += dy;
    clamp();
    draw();
  };

  /** 画像を読み込む。受け付けないなら、そのわけ（problem） */
  const load = async (file) => {
    const refused = iconFileError(file.size, new Uint8Array(await file.slice(0, 16).arrayBuffer()));
    if (refused) return { problem: refused };
    const image = await createImageBitmap(file);
    return { image, problem: iconPixelsError(image.width, image.height) };
  };

  /** 選んだ画像を確かめ、切り抜きの枠に出す。待つ間に選び直したら、何もしない */
  const choose = async () => {
    const [file] = input.files;
    const chosen = file ? {} : null;
    state = chosen;
    drag = null;
    cropper.hidden = true;
    if (!file) return show(input, null);
    const { image, problem } = await load(file).catch(() => ({ problem: broken }));
    if (state !== chosen) return;
    show(input, problem);
    if (problem) return;
    // はじめは、枠を覆う最小の倍率で中央に置く
    const base = Math.max(SIZE / image.width, SIZE / image.height);
    state = { image, base, scale: base, x: (SIZE - image.width * base) / 2, y: (SIZE - image.height * base) / 2 };
    zoom.value = "1";
    cropper.hidden = false;
    draw();
  };

  const refresh = () => {
    clear.hidden = !input.files.length;
    if (segmenter) {
      count.hidden = false;
      count.textContent = `${[...segmenter.segment(nameInput.value)].length} / ${count.dataset.count}`;
    }
    if (form.hasAttribute("data-current"))
      save.disabled = nameInput.value === form.dataset.current && !input.files.length && !remove?.checked;
  };

  input.closest(".photo").classList.add("enhanced");
  input.addEventListener("change", () => {
    if (input.files.length && remove) remove.checked = false;
    void choose();
  });
  clear.addEventListener("click", () => {
    input.value = "";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.focus();
  });
  remove?.addEventListener("change", () => {
    if (!remove.checked) return;
    input.value = "";
    void choose();
  });
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  refresh();

  details?.querySelector("summary").addEventListener("click", (e) => {
    if (e.target.closest(".icon")) {
      e.preventDefault();
      details.open = true;
      input.click();
    }
  });
  details?.querySelector("a.btn-plain").addEventListener("click", (e) => {
    e.preventDefault();
    form.reset();
    nameInput.value = form.dataset.current;
    form.querySelector("[data-error-summary]")?.remove();
    show(nameInput, null);
    input.dispatchEvent(new Event("change", { bubbles: true }));
    details.open = false;
    details.querySelector("summary").focus();
  });

  zoom.addEventListener("input", () => setZoom(Number(zoom.value)));

  // 指・マウス・ペンで動かす（画面上の移動量を枠の内側の大きさに直す）
  area.addEventListener("pointerdown", (e) => {
    area.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY };
  });
  area.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const k = SIZE / area.getBoundingClientRect().width;
    move((e.clientX - drag.x) * k, (e.clientY - drag.y) * k);
    drag = { x: e.clientX, y: e.clientY };
  });
  area.addEventListener("lostpointercapture", () => (drag = null));

  // キーボード: 矢印キーで動かす（Shift で大きく）、＋・−で大きさを変える
  area.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? SIZE / 8 : SIZE / 32;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) move(...moves[e.key]);
    else if (e.key === "+" || e.key === "=") setZoom(Number(zoom.value) + 0.1);
    else if (e.key === "-") setZoom(Number(zoom.value) - 0.1);
    else return;
    e.preventDefault();
  });

  form.addEventListener("submit", (e) => {
    const chosen = state;
    if (!chosen) return;
    e.preventDefault();
    // 読み込んでいる間と、断った画像のままでは、送らない（仕上がりを見ないまま登録しないように）
    if (!chosen.image) return;
    const out = document.createElement("canvas");
    out.width = SIZE;
    out.height = SIZE;
    drawCrop(out);
    out.toBlob((blob) => {
      if (state !== chosen) return;
      const files = new DataTransfer();
      files.items.add(new File([blob], "icon.png", { type: "image/png" }));
      input.files = files.files;
      form.submit();
    }, "image/png");
  });
}
