/*
 * An HSL colour picker in place of the browser's native one, for every <input type="color">.
 *
 * The inputs stay in the page as the value holders: a click opens this popover instead of the
 * native dialog, and every change sets input.value and dispatches an "input" event, exactly like
 * picking in the native dialog. So whatever listens to the inputs (shape styles, undo, copy
 * buttons, right-click reset, disabled sections) works unchanged.
 *
 * Mouse wheel works everywhere without clicking first: number fields ±1 (Shift ±10), the square
 * changes lightness (Shift: saturation), the hue bar changes hue (Shift ±10).
 */
(function () {
  const MODE_KEY = "mapmaker.colorPickerMode";

  // --- Colour maths (HSL in degrees / percent, RGB 0–255) ---
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function parseHex(text) {
    let hex = String(text).trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(hex)) hex = hex.split("").map((c) => c + c).join("");
    return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : null;
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(rgb) {
    return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;
  }

  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [null, 0, l * 100]; // grey: no hue (the caller keeps the current one)
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s * 100, l * 100];
  }

  function hslToRgb(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }

  // --- Small DOM helpers ---
  function el(tag, className, attributes = {}) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    return element;
  }

  const CHEVRON_UP = '<svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 5 5 1l4 4" /></svg>';
  const CHEVRON_DOWN = '<svg viewBox="0 0 10 6" aria-hidden="true"><path d="m1 1 4 4 4-4" /></svg>';

  // One wheel "notch" = one step, whether a mouse (big deltas) or a touchpad (many small ones).
  let wheelRest = 0;
  function wheelSteps(event) {
    let delta = event.deltaY || event.deltaX; // Shift+wheel scrolls sideways on some systems
    if (event.deltaMode === 1) delta *= 33; // lines
    if (event.deltaMode === 2) delta *= 400; // pages
    if (Math.abs(delta) >= 50) {
      wheelRest = 0;
      return -Math.sign(delta);
    }
    wheelRest += delta;
    if (Math.abs(wheelRest) < 50) return 0;
    const step = -Math.sign(wheelRest);
    wheelRest = 0;
    return step;
  }

  // Press-and-hold repeats (after a short pause), like a native spinner.
  function repeatOnHold(button, action) {
    let timer = null;
    const stop = () => {
      window.clearTimeout(timer);
      window.clearInterval(timer);
      timer = null;
    };
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault(); // keep focus where it is
      stop();
      action(event.shiftKey);
      timer = window.setTimeout(() => {
        timer = window.setInterval(() => action(event.shiftKey), 50);
      }, 400);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach((type) => button.addEventListener(type, stop));
  }

  function dragOn(element, onMove) {
    element.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      element.setPointerCapture(event.pointerId);
      onMove(event);
      const move = (moveEvent) => onMove(moveEvent);
      const end = () => element.removeEventListener("pointermove", move);
      element.addEventListener("pointermove", move);
      element.addEventListener("pointerup", end, { once: true });
      element.addEventListener("pointercancel", end, { once: true });
    });
  }

  // A number field with ▲▼ buttons, arrow keys, and the wheel. `modulo`: wraps instead of clamping (hue).
  function numberField() {
    const field = { label: "", max: 100, modulo: false, value: 0, onChange: null };
    const element = el("label", "cp-num");
    const name = el("span", "cp-num-label");
    const input = el("input", "", { type: "text", inputmode: "numeric", autocomplete: "off", spellcheck: "false" });
    const spin = el("span", "cp-spin");
    const up = el("button", "", { type: "button", tabindex: "-1", "aria-label": "Increase" });
    const down = el("button", "", { type: "button", tabindex: "-1", "aria-label": "Decrease" });
    up.innerHTML = CHEVRON_UP;
    down.innerHTML = CHEVRON_DOWN;
    spin.append(up, down);
    element.append(name, input, spin);

    const normalize = (value) => {
      const rounded = Math.round(value);
      return field.modulo ? ((rounded % (field.max + 1)) + (field.max + 1)) % (field.max + 1) : clamp(rounded, 0, field.max);
    };
    const commit = (value) => {
      field.value = normalize(value);
      if (document.activeElement !== input) input.value = String(field.value);
      field.onChange?.(field.value);
    };
    const step = (amount) => {
      commit(field.value + amount);
      input.value = String(field.value);
    };

    input.addEventListener("input", () => {
      const number = Number(input.value);
      if (input.value.trim() !== "" && Number.isFinite(number)) commit(number);
    });
    input.addEventListener("blur", () => { input.value = String(field.value); });
    input.addEventListener("keydown", (event) => {
      const big = event.shiftKey ? 10 : 1;
      const steps = { ArrowUp: big, ArrowDown: -big, PageUp: 10, PageDown: -10 }[event.key];
      if (!steps) return;
      event.preventDefault();
      step(steps);
    });
    element.addEventListener("wheel", (event) => {
      event.preventDefault();
      const steps = wheelSteps(event);
      if (steps) step(steps * (event.shiftKey ? 10 : 1));
    }, { passive: false });
    repeatOnHold(up, (shift) => step(shift ? 10 : 1));
    repeatOnHold(down, (shift) => step(shift ? -10 : -1));

    field.element = element;
    field.configure = (label, max, modulo = false) => {
      field.label = label;
      field.max = max;
      field.modulo = modulo;
      name.textContent = label;
      input.setAttribute("aria-label", label);
    };
    field.set = (value) => {
      field.value = normalize(value);
      if (document.activeElement !== input) input.value = String(field.value);
    };
    return field;
  }

  // --- The popover (one, shared by every colour input) ---
  const root = el("div", "color-picker", { role: "dialog", "aria-label": "Colour picker" });
  root.hidden = true;

  const area = el("div", "cp-area");
  const canvas = el("canvas", "", { width: "216", height: "128" });
  const areaThumb = el("div", "cp-thumb");
  area.append(canvas, areaThumb);

  const hueBar = el("div", "cp-hue");
  const hueThumb = el("div", "cp-thumb");
  hueBar.append(hueThumb);

  const row = el("div", "cp-row");
  const preview = el("div", "cp-preview");
  const modes = el("div", "cp-modes", { role: "group", "aria-label": "Colour format" });
  const modeButtons = ["hsl", "rgb", "hex"].map((mode) => {
    const button = el("button", "", { type: "button", "data-mode": mode });
    button.textContent = mode.toUpperCase();
    modes.append(button);
    return button;
  });
  row.append(preview, modes);

  const fields = el("div", "cp-fields");
  const numbers = [numberField(), numberField(), numberField()];
  numbers.forEach((field) => fields.append(field.element));
  const hexField = el("label", "cp-num cp-hex");
  const hexName = el("span", "cp-num-label");
  hexName.textContent = "#";
  const hexInput = el("input", "", { type: "text", maxlength: "7", autocomplete: "off", spellcheck: "false", "aria-label": "Hex" });
  hexField.append(hexName, hexInput);
  fields.append(hexField);


  const palette = el("div", "cp-palette", { role: "group", "aria-label": "Colours in use and recent" });

  root.append(area, hueBar, row, fields, palette); // the palette last, apart from the controls
  document.body.append(root);

  // --- State: HSL, exact (fields show it rounded), so opening on a colour doesn't shift it.
  // The hue is kept even where RGB loses it (greys). ---
  let h = 0;
  let s = 0;
  let l = 0;
  let target = null; // the input being edited
  let emitting = false;
  let drawnHue = null;
  let mode = "hsl";
  try {
    const saved = window.localStorage.getItem(MODE_KEY);
    if (["hsl", "rgb", "hex"].includes(saved)) mode = saved;
  } catch (error) {
    // storage unavailable: the default mode
  }

  const currentHex = () => rgbToHex(hslToRgb(h, s, l));

  function setFromHex(hex) {
    const [hue, saturation, lightness] = rgbToHsl(hexToRgb(hex));
    if (hue !== null) h = hue % 360;
    s = saturation;
    l = lightness;
  }

  function drawArea() {
    const context = canvas.getContext("2d");
    const { width, height } = canvas;
    const image = context.createImageData(width, height);
    for (let y = 0; y < height; y += 1) {
      const lightness = 100 - (y / (height - 1)) * 100;
      for (let x = 0; x < width; x += 1) {
        const [r, g, b] = hslToRgb(h, (x / (width - 1)) * 100, lightness);
        const i = (y * width + x) * 4;
        image.data[i] = r;
        image.data[i + 1] = g;
        image.data[i + 2] = b;
        image.data[i + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    drawnHue = h;
  }

  function render() {
    if (drawnHue !== h) drawArea();
    const hex = currentHex();
    areaThumb.style.left = `${s}%`;
    areaThumb.style.top = `${100 - l}%`;
    areaThumb.style.background = hex;
    hueThumb.style.left = `${(h / 359) * 100}%`;
    hueThumb.style.background = `hsl(${h}, 100%, 50%)`;
    preview.style.background = hex;
    modeButtons.forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    hexField.hidden = mode !== "hex";
    numbers.forEach((field) => { field.element.hidden = mode === "hex"; });
    if (mode === "hsl") {
      numbers[0].configure("H", 359, true);
      numbers[1].configure("S", 100);
      numbers[2].configure("L", 100);
      [h, s, l].forEach((value, i) => numbers[i].set(value));
    } else if (mode === "rgb") {
      ["R", "G", "B"].forEach((label, i) => numbers[i].configure(label, 255));
      hslToRgb(h, s, l).forEach((value, i) => numbers[i].set(value));
    }
    if (document.activeElement !== hexInput) hexInput.value = hex.slice(1);
  }

  // Applies the current colour to the input, as if picked in the native dialog.
  function emit() {
    render();
    if (!target) return;
    const hex = currentHex();
    if (hex === target.value) return;
    target.value = hex;
    emitting = true;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    emitting = false;
  }

  function setHsl(hue, saturation, lightness) {
    h = ((hue % 360) + 360) % 360;
    s = clamp(saturation, 0, 100);
    l = clamp(lightness, 0, 100);
    emit();
  }

  numbers.forEach((field, i) => {
    field.onChange = () => {
      if (mode === "hsl") {
        setHsl(numbers[0].value, numbers[1].value, numbers[2].value);
      } else {
        const [hue, saturation, lightness] = rgbToHsl(numbers.map((number) => number.value));
        setHsl(hue ?? h, saturation, lightness);
      }
    };
  });

  hexInput.addEventListener("input", () => {
    const hex = parseHex(hexInput.value);
    if (!hex) return;
    setFromHex(hex);
    emit();
  });
  hexInput.addEventListener("blur", () => { hexInput.value = currentHex().slice(1); });

  modeButtons.forEach((button) => button.addEventListener("click", () => {
    mode = button.dataset.mode;
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch (error) {
      // not remembered: fine
    }
    render();
  }));

  dragOn(area, (event) => {
    const rect = area.getBoundingClientRect();
    setHsl(h, ((event.clientX - rect.left) / rect.width) * 100, 100 - ((event.clientY - rect.top) / rect.height) * 100);
  });
  area.addEventListener("wheel", (event) => {
    event.preventDefault();
    const steps = wheelSteps(event);
    if (!steps) return;
    if (event.shiftKey) setHsl(h, s + steps, l);
    else setHsl(h, s, l + steps);
  }, { passive: false });

  dragOn(hueBar, (event) => {
    const rect = hueBar.getBoundingClientRect();
    setHsl(clamp((event.clientX - rect.left) / rect.width, 0, 1) * 359, s, l);
  });
  hueBar.addEventListener("wheel", (event) => {
    event.preventDefault();
    const steps = wheelSteps(event);
    if (steps) setHsl(h + steps * (event.shiftKey ? 10 : 1), s, l);
  }, { passive: false });

  // --- Open / close ---
  function position() {
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    const left = clamp(rect.right - width, 8, window.innerWidth - width - 8);
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  }

  // --- Palette: colours in use (from the app, most used first), then recent picks ---
  const RECENT_KEY = "mapmaker.recentColors";
  const PALETTE_SIZE = 16;
  let paletteSource = () => []; // set by the app: the colours its map uses
  let openedWith = null; // the input's value when the picker opened

  function recentColors() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
      return Array.isArray(saved) ? saved.map(parseHex).filter(Boolean) : [];
    } catch (error) {
      return [];
    }
  }

  function rememberColor(hex) {
    const recent = [hex, ...recentColors().filter((other) => other !== hex)].slice(0, PALETTE_SIZE);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
    } catch (error) {
      // not remembered: fine
    }
  }

  function renderPalette() {
    const used = (paletteSource() ?? []).map(parseHex).filter(Boolean);
    const colors = [...new Set([...used, ...recentColors()])].slice(0, PALETTE_SIZE);
    palette.replaceChildren(...colors.map((hex) => {
      const swatch = el("button", "cp-swatch", { type: "button", title: hex, "aria-label": `Use ${hex}` });
      swatch.style.background = hex;
      swatch.classList.toggle("is-current", hex === currentHex());
      swatch.addEventListener("click", () => {
        setFromHex(hex);
        emit();
        renderPalette(); // the current one is outlined
      });
      return swatch;
    }));
    palette.hidden = colors.length === 0;
  }

  function open(input) {
    if (input.disabled || input.matches(":disabled")) return;
    target = input;
    input._tippy?.hide(); // its tooltip (shown on focus) would sit over the picker
    setFromHex(parseHex(input.value) ?? "#000000");
    openedWith = currentHex();
    root.hidden = false;
    render();
    renderPalette();
    position();
  }

  function close() {
    if (target && currentHex() !== openedWith) rememberColor(currentHex()); // a colour was picked
    root.hidden = true;
    target = null;
  }

  // Every colour input opens this picker instead of the native dialog (also via Enter / Space,
  // and via its <label>, which clicks it).
  function attach(input) {
    input.addEventListener("click", (event) => {
      event.preventDefault();
      if (target === input && !root.hidden) close();
      else open(input);
    });
  }

  document.querySelectorAll('input[type="color"]').forEach(attach);

  // The input changed from elsewhere (right-click reset, copy buttons): follow it.
  document.addEventListener("input", (event) => {
    if (emitting || root.hidden || event.target !== target) return;
    setFromHex(parseHex(target.value) ?? currentHex());
    render();
  }, true);

  document.addEventListener("pointerdown", (event) => {
    if (!root.hidden && !root.contains(event.target) && event.target !== target) close();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (root.hidden) return;
    if (event.key === "Escape" || (event.key === "Enter" && root.contains(event.target))) {
      event.preventDefault();
      event.stopPropagation(); // not the map's Escape (cancel drawing etc.)
      const input = target;
      close();
      input?.focus();
    }
  }, true);

  window.addEventListener("resize", position);
  document.addEventListener("scroll", position, true); // a card scrolled: stay by the input

  // wheelSteps is shared with app.js (sliders), so the wheel feels the same everywhere.
  // setPaletteSource(fn): fn returns the colours the app uses (hex), most used first.
  window.ColorPicker = {
    open,
    close,
    attach,
    wheelSteps,
    setPaletteSource: (source) => { paletteSource = source; },
  };
})();
