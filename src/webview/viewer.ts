// The PDF viewer page. Runs inside a locked-down VS Code webview: it receives
// the PDF's bytes from the extension and draws them with pdf.js.

import type * as PdfJsLib from "pdfjs-dist";
import type * as PdfViewerLib from "pdfjs-dist/web/pdf_viewer.mjs";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

type Action =
  | { action: "zoomIn" }
  | { action: "zoomOut" }
  | { action: "setScale"; value: string }
  | { action: "goToPage"; page: number }
  | { action: "find"; query: string; previous?: boolean }
  | { action: "wheel"; deltaY: number; pinch: boolean }
  | { action: "pickBackground"; colour: string };

type ToViewer =
  | { type: "load"; data: unknown; reload: boolean }
  | { type: "error"; message: string }
  | ({ type: "settings"; zoomSensitivity: unknown } & Record<string, unknown>)
  | ({ type: "action" } & Action);

interface ViewerState {
  status: "loading" | "loaded" | "error" | "password";
  pagesCount: number;
  page: number;
  scale: number;
  scaleValue: string;
  error?: string;
  findMatches?: { current: number; total: number };
  theme: "auto" | "light" | "dark";
  /** The colour behind the pages, as #rrggbb, or "auto" when it follows VS Code. */
  background: string;
}

interface SavedState {
  page?: number;
  scaleValue?: string;
}

const vscode = acquireVsCodeApi();
const PRESET_SCALES = new Set(["auto", "page-width", "page-fit"]);

// Zoom tuning (the same numbers PDF.js's own viewer uses, scaled by the
// codepdf.zoomSensitivity setting).
/** A pinch of this many pixels zooms by a factor of e (about 2.7x). */
const PINCH_PIXELS_PER_E = 100;
/** One pinch event can't move more than this, so a glitchy event can't jump the zoom. */
const PINCH_MAX_PIXELS = 50;
/** Off a Mac, a "pinch" event this big or bigger is really Ctrl + a mouse wheel. */
const PINCH_MAX_PIXELS_OFF_MAC = 5;
/** Ctrl/Cmd + scrolling this many pixels is one zoom step (pdf.js's 10%), like one mouse wheel notch. */
const WHEEL_PIXELS_PER_STEP = 100;
/** Limits for codepdf.zoomSensitivity. Keep in step with "minimum" and "maximum" in package.json. */
const ZOOM_SENSITIVITY_MIN = 0.1;
const ZOOM_SENSITIVITY_MAX = 5;
const IS_MAC = /Mac/i.test(navigator.userAgent);

// The background behind the pages (codepdf.viewerTheme, codepdf.lightBackground,
// codepdf.darkBackground and their Custom colours). Keep the names, defaults
// and order in step with the "enum" lists in package.json.
const BACKGROUND_COLOURS: Record<string, string> = {
  White: "#ffffff",
  "Light gray": "#e6e6e6",
  Gray: "#a0a0a0",
  "Dark gray": "#3c3c3c",
  Charcoal: "#252526",
  Black: "#000000",
  Beige: "#efe6d2",
  Pink: "#f2c4ce",
  Red: "#a83232",
  Orange: "#d9822b",
  Yellow: "#f0dc82",
  Green: "#4f7942",
  Teal: "#2f6f6f",
  Blue: "#35608f",
  Navy: "#1c2841",
  Purple: "#5e4b8b",
  Brown: "#5c4033",
};
const DEFAULT_BACKGROUND = { light: "Light gray", dark: "Dark gray" } as const;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`The viewer page is missing #${id}.`);
  }
  return found as T;
}

const config = document.body.dataset as Record<"pdfjs" | "worker" | "viewer" | "cmaps" | "standardFonts" | "wasm" | "iccs", string>;
const container = element<HTMLDivElement>("viewerContainer");
const pageInput = element<HTMLInputElement>("pageNumber");
const pageCount = element<HTMLSpanElement>("pageCount");
const prevPage = element<HTMLButtonElement>("prevPage");
const nextPage = element<HTMLButtonElement>("nextPage");
const zoomIn = element<HTMLButtonElement>("zoomIn");
const zoomOut = element<HTMLButtonElement>("zoomOut");
const scaleSelect = element<HTMLSelectElement>("scaleSelect");
const customScale = element<HTMLOptionElement>("customScale");
const findInput = element<HTMLInputElement>("findInput");
const findPrev = element<HTMLButtonElement>("findPrev");
const findNext = element<HTMLButtonElement>("findNext");
const findResult = element<HTMLSpanElement>("findResult");
const messageBox = element<HTMLDivElement>("message");
const passwordBox = element<HTMLDivElement>("passwordBox");
const passwordPrompt = element<HTMLParagraphElement>("passwordPrompt");
const passwordInput = element<HTMLInputElement>("passwordInput");
const passwordSubmit = element<HTMLButtonElement>("passwordSubmit");
const backgroundPicker = element<HTMLInputElement>("backgroundPicker");

/** From the codepdf.zoomSensitivity setting; the extension sends it on start and on change. */
let zoomSensitivity = 1;

let state: ViewerState = { status: "loading", pagesCount: 0, page: 1, scale: 1, scaleValue: "auto", theme: "auto", background: "auto" };

/** Reads "#rgb" or "#rrggbb" as red, green and blue from 0 to 255, or undefined if it isn't one. */
function parseHexColour(value: unknown): [number, number, number] | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  let hex = value.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    hex = hex.replace(/./g, (c) => c + c);
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return undefined;
  }
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex(colour: [number, number, number]): string {
  return "#" + colour.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");
}

/** Which of light or dark matches VS Code's own theme right now. */
function vsCodeThemeKind(): "light" | "dark" {
  const classes = document.body.classList;
  return classes.contains("vscode-dark") || classes.contains("vscode-high-contrast") ? "dark" : "light";
}

/** The background colour showing behind the pages right now, as #rrggbb. */
function currentBackground(): string {
  const [r, g, b] = (getComputedStyle(container).backgroundColor.match(/\d+(\.\d+)?/g) ?? ["0", "0", "0"]).map(Number);
  return toHex([r, g, b]);
}

/** Settings as the extension last sent them (the picker needs the theme). */
let themeSetting: "auto" | "light" | "dark" = "auto";

/**
 * Colours the area behind the pages. Auto follows VS Code's theme (no colour
 * set, so the stylesheet's VS Code colour shows). Light and dark use their
 * named colour, or their Custom colour (set by the toolbar's colour button).
 * Anything unexpected falls back to the defaults. Pages are never changed.
 */
function applyBackground(message: Record<string, unknown>): void {
  themeSetting = message.theme === "light" || message.theme === "dark" ? message.theme : "auto";
  let background = "auto";
  if (themeSetting === "auto") {
    document.body.style.removeProperty("--codepdf-background");
  } else {
    const name = message[`${themeSetting}Background`];
    const custom = parseHexColour(message[`${themeSetting}Custom`]);
    background =
      name === "Custom" && custom
        ? toHex(custom)
        : typeof name === "string" && Object.hasOwn(BACKGROUND_COLOURS, name)
          ? BACKGROUND_COLOURS[name]
          : BACKGROUND_COLOURS[DEFAULT_BACKGROUND[themeSetting]];
    document.body.style.setProperty("--codepdf-background", background);
  }
  backgroundPicker.value = currentBackground();
  report({ theme: themeSetting, background });
}

function report(patch: Partial<ViewerState>): void {
  state = { ...state, ...patch };
  vscode.postMessage({ type: "state", state });
}

function saved(): SavedState {
  const value = vscode.getState();
  return value && typeof value === "object" ? (value as SavedState) : {};
}

function save(patch: SavedState): void {
  vscode.setState({ ...saved(), ...patch });
}

/** Shows a message box. Text is set with textContent, so nothing in it can run as code. */
function showMessage(title: string, detail?: string): void {
  messageBox.replaceChildren();
  const heading = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = title;
  heading.append(strong);
  messageBox.append(heading);
  if (detail) {
    const body = document.createElement("p");
    body.textContent = detail;
    messageBox.append(body);
  }
  messageBox.classList.add("error");
  messageBox.hidden = false;
}

function hideMessages(): void {
  messageBox.hidden = true;
  passwordBox.hidden = true;
}

function describeLoadError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  switch (name) {
    case "InvalidPDFException":
      return /empty/i.test(message)
        ? "The file is empty (0 bytes)."
        : "This file isn't a valid PDF, or it's damaged. Try re-downloading or re-exporting it.";
    case "MissingPDFException":
      return "The PDF file is missing.";
    case "PasswordException":
      return "This PDF needs a password.";
    default:
      return message || "An unknown error happened while reading the PDF.";
  }
}

/** Sends a diagnostic line to the extension's "CodePDF" log (Output panel). */
function log(level: "info" | "warn" | "error", message: string): void {
  vscode.postMessage({ type: "log", level, message });
}

/**
 * Starts pdf.js's background worker. Webviews can't start workers from
 * extension files directly, so the worker's code is loaded and started from an
 * in-memory copy. The worker says "ready" when it's up; if that doesn't happen
 * (or it errors), pdf.js runs inside this page instead: slower, but it works.
 */
async function setUpWorker(pdfjsLib: typeof PdfJsLib): Promise<void> {
  let worker: Worker | undefined;
  try {
    const response = await fetch(config.worker);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} loading the worker code`);
    }
    const code = await response.text();
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    const started = new Worker(url, { type: "module" });
    worker = started;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the worker didn't answer within 4 seconds")), 4000);
      started.addEventListener(
        "message",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      started.addEventListener(
        "error",
        (event) => {
          clearTimeout(timer);
          reject(new Error(event.message || "the worker failed to start"));
        },
        { once: true },
      );
    });
    pdfjsLib.GlobalWorkerOptions.workerPort = started;
    log("info", "pdf.js worker started.");
  } catch (error) {
    worker?.terminate();
    pdfjsLib.GlobalWorkerOptions.workerSrc = config.worker;
    log("warn", `Background worker unavailable (${error instanceof Error ? error.message : String(error)}); running pdf.js in the page instead.`);
  }
}

/** The PDF's bytes as a Uint8Array, whatever shape the message delivered them in. */
function toBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data && typeof data === "object") {
    const inner = (data as { data?: unknown }).data;
    if (Array.isArray(inner)) {
      return Uint8Array.from(inner as number[]);
    }
    return Uint8Array.from(Object.values(data as Record<string, number>));
  }
  throw new Error("The PDF's contents didn't arrive in a readable form.");
}

async function main(): Promise<void> {
  const pdfjsLib = (await import(config.pdfjs)) as typeof PdfJsLib;
  (globalThis as unknown as { pdfjsLib: typeof PdfJsLib }).pdfjsLib = pdfjsLib;
  const viewerLib = (await import(config.viewer)) as typeof PdfViewerLib;
  await setUpWorker(pdfjsLib);

  const eventBus = new viewerLib.EventBus();
  const linkService = new viewerLib.PDFLinkService({ eventBus });
  const findController = new viewerLib.PDFFindController({ eventBus, linkService });
  const pdfViewer = new viewerLib.PDFViewer({
    container,
    viewer: element<HTMLDivElement>("viewer"),
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    annotationMode: pdfjsLib.AnnotationMode.ENABLE,
  });
  linkService.setViewer(pdfViewer);

  let loadingTask: PdfJsLib.PDFDocumentLoadingTask | null = null;
  let pendingPage: number | undefined;
  let pendingScale: string | undefined;

  const updateNavButtons = (): void => {
    prevPage.disabled = pdfViewer.currentPageNumber <= 1;
    nextPage.disabled = pdfViewer.currentPageNumber >= pdfViewer.pagesCount;
  };

  const showScale = (scale: number, preset: string | undefined): void => {
    const value = preset ?? String(scale);
    const match = [...scaleSelect.options].find((o) => o.value === value && o !== customScale);
    if (match) {
      customScale.hidden = true;
      scaleSelect.value = match.value;
    } else {
      customScale.textContent = `${Math.round(scale * 100)}%`;
      customScale.hidden = false;
      scaleSelect.value = "custom";
    }
  };

  eventBus.on("pagesinit", () => {
    pdfViewer.currentScaleValue = pendingScale ?? "auto";
    if (pendingPage && pendingPage <= pdfViewer.pagesCount) {
      pdfViewer.currentPageNumber = pendingPage;
    }
    updateNavButtons();
    if (findInput.value) {
      runFind("");
    }
  });

  eventBus.on("pagechanging", (event: { pageNumber: number }) => {
    pageInput.value = String(event.pageNumber);
    updateNavButtons();
    save({ page: event.pageNumber });
    report({ page: event.pageNumber });
  });

  eventBus.on("scalechanging", (event: { scale: number; presetValue?: string }) => {
    showScale(event.scale, event.presetValue);
    const scaleValue = event.presetValue ?? String(event.scale);
    save({ scaleValue });
    report({ scale: event.scale, scaleValue });
  });

  const showMatches = (matches: { current: number; total: number } | undefined, notFound: boolean): void => {
    if (!findInput.value) {
      findResult.textContent = "";
    } else if (notFound || !matches || matches.total === 0) {
      findResult.textContent = "No matches";
    } else {
      findResult.textContent = `${matches.current} of ${matches.total}`;
    }
    if (matches) {
      report({ findMatches: { current: matches.current, total: matches.total } });
    }
  };
  eventBus.on("updatefindmatchescount", (event: { matchesCount: { current: number; total: number } }) => {
    showMatches(event.matchesCount, false);
  });
  eventBus.on("updatefindcontrolstate", (event: { state: number; matchesCount: { current: number; total: number } }) => {
    showMatches(event.matchesCount, event.state === 1 /* FindState.NOT_FOUND */);
  });

  function runFind(type: "" | "again", previous = false): void {
    const query = findInput.value;
    if (!query) {
      eventBus.dispatch("findbarclose", { source: null });
      showMatches(undefined, false);
      return;
    }
    eventBus.dispatch("find", {
      source: null,
      type,
      query,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });
  }

  const goToPage = (page: number): void => {
    if (!pdfViewer.pagesCount) {
      return;
    }
    const target = Math.min(pdfViewer.pagesCount, Math.max(1, Math.round(page)));
    pdfViewer.currentPageNumber = target;
    pageInput.value = String(target);
  };

  const setScale = (value: string): void => {
    if (value !== "custom" && pdfViewer.pagesCount) {
      pdfViewer.currentScaleValue = value;
    }
  };

  async function load(data: unknown, reload: boolean): Promise<void> {
    hideMessages();
    const remembered = saved();
    pendingPage = reload && pdfViewer.pagesCount ? pdfViewer.currentPageNumber : remembered.page;
    pendingScale = reload && pdfViewer.pagesCount ? pdfViewer.currentScaleValue : remembered.scaleValue;
    if (loadingTask) {
      await loadingTask.destroy();
    }
    report({ status: "loading" });

    const fail = (error: unknown): void => {
      const detail = describeLoadError(error);
      pdfViewer.setDocument(null as unknown as PdfJsLib.PDFDocumentProxy);
      pageCount.textContent = "/ 0";
      showMessage("CodePDF can't open this PDF.", detail);
      report({ status: "error", pagesCount: 0, error: detail });
      log("error", `Couldn't open the PDF: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
    };

    let task: PdfJsLib.PDFDocumentLoadingTask;
    try {
      const params: Record<string, unknown> = {
        data: toBytes(data),
        cMapUrl: config.cmaps,
        cMapPacked: true,
        standardFontDataUrl: config.standardFonts,
        wasmUrl: config.wasm,
        iccUrl: config.iccs,
        useWasm: false,
        isEvalSupported: false,
        enableXfa: false,
        verbosity: 0,
      };
      task = pdfjsLib.getDocument(params as Parameters<typeof pdfjsLib.getDocument>[0]);
    } catch (error) {
      fail(error);
      return;
    }
    loadingTask = task;
    task.onPassword = (supply: (password: string) => void, reason: number) => {
      const wrong = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
      passwordPrompt.textContent = wrong
        ? "That password didn't work. Try again."
        : "This PDF is protected. Enter its password to open it.";
      passwordBox.hidden = false;
      passwordInput.value = "";
      passwordInput.focus();
      report({ status: "password" });
      const submit = (): void => {
        passwordBox.hidden = true;
        passwordSubmit.removeEventListener("click", submit);
        passwordInput.removeEventListener("keydown", onKey);
        supply(passwordInput.value);
      };
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === "Enter") {
          submit();
        }
      };
      passwordSubmit.addEventListener("click", submit);
      passwordInput.addEventListener("keydown", onKey);
    };

    try {
      const pdf = await task.promise;
      if (task !== loadingTask) {
        return;
      }
      pdfViewer.setDocument(pdf);
      linkService.setDocument(pdf, null);
      pageCount.textContent = `/ ${pdf.numPages}`;
      pageInput.max = String(pdf.numPages);
      report({ status: "loaded", pagesCount: pdf.numPages, error: undefined });
    } catch (error) {
      if (task !== loadingTask) {
        return;
      }
      fail(error);
    }
  }

  // Toolbar
  prevPage.addEventListener("click", () => goToPage(pdfViewer.currentPageNumber - 1));
  nextPage.addEventListener("click", () => goToPage(pdfViewer.currentPageNumber + 1));
  pageInput.addEventListener("change", () => goToPage(Number(pageInput.value)));
  zoomIn.addEventListener("click", () => pdfViewer.increaseScale());
  zoomOut.addEventListener("click", () => pdfViewer.decreaseScale());
  scaleSelect.addEventListener("change", () => setScale(scaleSelect.value));

  let findTimer: ReturnType<typeof setTimeout> | undefined;
  findInput.addEventListener("input", () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(() => runFind(""), 200);
  });
  findInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runFind("again", event.shiftKey);
    } else if (event.key === "Escape") {
      findInput.value = "";
      runFind("");
      container.focus();
    }
  });
  findPrev.addEventListener("click", () => runFind("again", true));
  findNext.addEventListener("click", () => runFind("again", false));

  // The colour button: shows the colour live while picking, then saves it to
  // Settings as the Custom background of the theme in use. On auto, it saves
  // to whichever of light or dark matches VS Code now, and switches to it.
  backgroundPicker.addEventListener("input", () => {
    document.body.style.setProperty("--codepdf-background", backgroundPicker.value);
  });
  backgroundPicker.addEventListener("change", () => {
    const colour = parseHexColour(backgroundPicker.value);
    if (colour) {
      const theme = themeSetting === "auto" ? vsCodeThemeKind() : themeSetting;
      vscode.postMessage({ type: "pickBackground", theme, colour: toHex(colour) });
    }
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      findInput.focus();
      findInput.select();
    }
  });

  // Ctrl/Cmd + mouse wheel (or a trackpad pinch) zooms, toward the pointer.
  // A pinch arrives as wheel events with ctrlKey set but no Ctrl key really
  // held, so the real Ctrl key is tracked to tell the two apart.
  let ctrlHeld = false;
  window.addEventListener("keydown", (event) => {
    if (event.key === "Control") {
      ctrlHeld = true;
    }
  });
  window.addEventListener("keyup", (event) => {
    if (event.key === "Control") {
      ctrlHeld = false;
    }
  });
  window.addEventListener("blur", () => {
    ctrlHeld = false;
  });

  // Small movements are saved up until they add up to a visible change:
  // pdf.js rounds zoom to 1%, and wheel zoom moves in whole 10% steps.
  let pendingPinchFactor = 1;
  let pendingWheelSteps = 0;

  container.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      if (!pdfViewer.pagesCount) {
        return;
      }
      const origin: [number, number] = [event.clientX, event.clientY];
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
      const pinch =
        event.ctrlKey &&
        !event.metaKey &&
        !ctrlHeld &&
        pixels &&
        event.deltaX === 0 &&
        (IS_MAC || Math.abs(event.deltaY) < PINCH_MAX_PIXELS_OFF_MAC);

      if (pinch) {
        const deltaY = Math.max(-PINCH_MAX_PIXELS, Math.min(PINCH_MAX_PIXELS, event.deltaY));
        pendingPinchFactor *= Math.exp((-deltaY / PINCH_PIXELS_PER_E) * zoomSensitivity);
        const before = pdfViewer.currentScale;
        if (Math.round(before * pendingPinchFactor * 100) !== Math.round(before * 100)) {
          pdfViewer.updateScale({ scaleFactor: pendingPinchFactor, origin, drawingDelay: 400 });
          pendingPinchFactor = 1;
        }
        return;
      }

      // A real wheel: pixel scrolls count by distance (capped at one notch per
      // event); line and page scrolls count one notch per event.
      const notches = pixels
        ? Math.min(Math.abs(event.deltaY), WHEEL_PIXELS_PER_STEP) / WHEEL_PIXELS_PER_STEP
        : event.deltaY === 0
          ? 0
          : 1;
      if (pendingWheelSteps !== 0 && Math.sign(pendingWheelSteps) !== -Math.sign(event.deltaY)) {
        pendingWheelSteps = 0; // the direction changed
      }
      pendingWheelSteps += -Math.sign(event.deltaY) * notches * zoomSensitivity;
      const steps = Math.trunc(pendingWheelSteps);
      if (steps !== 0) {
        pendingWheelSteps -= steps;
        pdfViewer.updateScale({ steps, origin });
      }
    },
    { passive: false },
  );

  /** Fakes a zoom gesture over the middle of the page (for tests). */
  const fakeWheel = (deltaY: number, pinch: boolean): void => {
    const box = container.getBoundingClientRect();
    container.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        ctrlKey: pinch,
        metaKey: !pinch,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        cancelable: true,
        bubbles: true,
      }),
    );
  };

  // Keep "Automatic", "Fit Width" and "Fit Page" correct when the tab is resized.
  new ResizeObserver(() => {
    if (pdfViewer.pagesCount && PRESET_SCALES.has(pdfViewer.currentScaleValue)) {
      pdfViewer.currentScaleValue = pdfViewer.currentScaleValue;
    }
  }).observe(container);

  // Links inside the PDF: page links are handled by pdf.js; anything else goes
  // to the extension, which asks before opening it.
  container.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a");
      if (!anchor) {
        return;
      }
      const href = anchor.getAttribute("href") ?? "";
      if (!href || href.startsWith("#")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      vscode.postMessage({ type: "openLink", url: anchor.href });
    },
    true,
  );

  window.addEventListener("message", (event: MessageEvent<ToViewer>) => {
    const message = event.data;
    switch (message.type) {
      case "load":
        void load(message.data, message.reload);
        break;
      case "error":
        showMessage("CodePDF can't open this PDF.", message.message);
        report({ status: "error", error: message.message });
        break;
      case "settings": {
        const value = Number(message.zoomSensitivity);
        zoomSensitivity = Number.isFinite(value)
          ? Math.max(ZOOM_SENSITIVITY_MIN, Math.min(ZOOM_SENSITIVITY_MAX, value))
          : 1;
        pendingPinchFactor = 1;
        pendingWheelSteps = 0;
        applyBackground(message);
        break;
      }
      case "action":
        switch (message.action) {
          case "zoomIn":
            pdfViewer.increaseScale();
            break;
          case "zoomOut":
            pdfViewer.decreaseScale();
            break;
          case "setScale":
            setScale(message.value);
            break;
          case "goToPage":
            goToPage(message.page);
            break;
          case "find":
            findInput.value = message.query;
            runFind(message.previous === undefined ? "" : "again", message.previous ?? false);
            break;
          case "wheel":
            fakeWheel(message.deltaY, message.pinch);
            break;
          case "pickBackground":
            // Acts like choosing a colour with the toolbar's colour button.
            backgroundPicker.value = message.colour;
            backgroundPicker.dispatchEvent(new Event("change"));
            break;
        }
        break;
    }
  });

  vscode.postMessage({ type: "ready" });
}

// Report anything that goes wrong in the page to the extension's log.
window.addEventListener("error", (event) => {
  log("error", `Script error: ${event.message} (${event.filename?.split("/").pop() ?? "?"}:${event.lineno})`);
});
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  log("error", `Unhandled error: ${reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)}`);
});
document.addEventListener("securitypolicyviolation", (event) => {
  log("warn", `Blocked by the security policy: ${event.violatedDirective} for ${event.blockedURI || "inline content"}`);
});

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  showMessage("The PDF viewer couldn't start.", detail);
  report({ status: "error", error: detail });
});
