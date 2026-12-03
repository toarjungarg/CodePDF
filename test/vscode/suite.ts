// Integration tests that run inside a real VS Code window, launched by
// scripts/test-vscode.mjs. They drive CodePDF's commands and viewer the way a
// person would, answering its dialogs automatically.

import * as vscode from "vscode";
import { dialogs } from "../../src/vscode/dialogs";
import type { CodePdfApi } from "../../src/extension";
import type { ViewerState } from "../../src/viewer/pdfEditorProvider";

interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

const results: Result[] = [];

function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function run(): Promise<void> {
  const project = vscode.workspace.workspaceFolders?.[0]?.uri;
  check(project, "The test project folder isn't open.");
  const file = (...parts: string[]): vscode.Uri => vscode.Uri.joinPath(project, ...parts);
  const resultsFile = vscode.Uri.joinPath(project, "..", "results.json");

  const extension = vscode.extensions.getExtension<CodePdfApi>("toarjungarg.codepdf");
  check(extension, "CodePDF isn't loaded in the test window.");
  const api = await extension.activate();
  const viewer = api.viewer;

  // --- Automatic answers for CodePDF's dialogs -------------------------------
  const answers = {
    confirm: [] as (string | undefined)[],
    save: [] as (vscode.Uri | undefined)[],
    pickedLabels: [] as string[][],
  };
  dialogs.confirm = async () => answers.confirm.shift();
  dialogs.chooseSaveLocation = async () => answers.save.shift();
  dialogs.chooseFiles = async () => undefined;
  dialogs.notify = async () => undefined;
  dialogs.pickMany = (async (items: vscode.QuickPickItem[]) => {
    answers.pickedLabels.push(items.map((i) => i.label));
    return items;
  }) as typeof dialogs.pickMany;

  // --- Helpers ---------------------------------------------------------------
  const exists = async (uri: vscode.Uri): Promise<boolean> => {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  };
  const bytesOf = async (uri: vscode.Uri): Promise<Uint8Array> => vscode.workspace.fs.readFile(uri);
  const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

  const openPdf = async (uri: vscode.Uri, until: (s: ViewerState) => boolean = (s) => s.status !== "loading"): Promise<ViewerState> => {
    await vscode.commands.executeCommand("vscode.openWith", uri, "codepdf.pdfViewer");
    return viewer.waitForState(uri, until, 15000);
  };
  const closeAll = async (): Promise<void> => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(300);
  };

  const sourceNames = ["main.cpp", "lab.c", "stats.py", "styles.css", "index.html", "recipe.js", "scale.ts", "card.jsx", "list.tsx", "pantry.rs", "Kitchen.java", "Cookbook.cs", "shelf.go", "larder.php", "bookshop.sql", "backup.sh", "Bakery.kt", "Oven.swift", "loaves.rb", "dough.dart", "rolls.lua", "Scones.R", "pastry.m", "toaster.ino", "timer.sv", "gates.v", "alu.vhd", "adder.vhdl", "toast.s", "boot.asm", "Entry.S", "bread.tex", "crumbs.sty", "Report.cls", "cupboard.json", "tsconfig.json", "stove.jsonc", "package-lock.json", "cellar.yaml", "compose.yml", "pnpm-lock.yaml", "pantry-list.xml", "shape.xsd", "page.xsl", "sheet.xslt", "oven-settings.toml", "Cargo.toml", "bread-notes.md", "README.markdown", "util.h", "comments_strings.cpp", "unicode.cpp", "long_lines.cpp", "src/extra.cpp"];
  const sourcesBefore = new Map<string, Uint8Array>();
  for (const name of sourceNames) {
    sourcesBefore.set(name, await bytesOf(file(...name.split("/"))));
  }

  const saveResults = async (): Promise<void> => {
    await vscode.workspace.fs.writeFile(resultsFile, new TextEncoder().encode(JSON.stringify(results, null, 2)));
  };

  const test = async (name: string, body: () => Promise<string | void>): Promise<void> => {
    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("the test took longer than 60 seconds")), 60000),
      );
      const detail = (await Promise.race([body(), timeout])) ?? "";
      results.push({ name, ok: true, detail });
      console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      results.push({ name, ok: false, detail });
      console.log(`FAIL  ${name}: ${detail}`);
    }
    await saveResults();
  };

  // --- Viewer ------------------------------------------------------------------
  const combined = file("pdfs", "combined.pdf");

  await test("viewer: opens a valid PDF", async () => {
    const state = await openPdf(combined);
    check(state.status === "loaded", `status ${state.status}: ${state.error ?? ""}`);
    check(state.pagesCount === 3, `expected 3 pages, got ${state.pagesCount}`);
    return `${state.pagesCount} pages`;
  });

  await test("viewer: navigates between pages", async () => {
    await viewer.sendAction(combined, { action: "goToPage", page: 3 });
    await viewer.waitForState(combined, (s) => s.page === 3);
    await viewer.sendAction(combined, { action: "goToPage", page: 99 });
    await sleep(300);
    check(viewer.states.get(combined.toString())?.page === 3, "page 99 should stop at the last page (3)");
    await viewer.sendAction(combined, { action: "goToPage", page: 1 });
    await viewer.waitForState(combined, (s) => s.page === 1);
    return "page 3, clamp at 3, back to 1";
  });

  await test("viewer: zooms in and out, fit width and fit page", async () => {
    await viewer.sendAction(combined, { action: "setScale", value: "1" });
    await viewer.waitForState(combined, (s) => Math.abs(s.scale - 1) < 0.001);
    await viewer.sendAction(combined, { action: "zoomIn" });
    const zoomedIn = await viewer.waitForState(combined, (s) => s.scale > 1.01);
    await viewer.sendAction(combined, { action: "zoomOut" });
    await viewer.sendAction(combined, { action: "zoomOut" });
    const zoomedOut = await viewer.waitForState(combined, (s) => s.scale < 0.99);
    await viewer.sendAction(combined, { action: "setScale", value: "page-width" });
    await viewer.waitForState(combined, (s) => s.scaleValue === "page-width");
    await viewer.sendAction(combined, { action: "setScale", value: "page-fit" });
    const fit = await viewer.waitForState(combined, (s) => s.scaleValue === "page-fit");
    return `100% -> ${Math.round(zoomedIn.scale * 100)}% -> ${Math.round(zoomedOut.scale * 100)}%, fit page ${Math.round(fit.scale * 100)}%`;
  });

  await test("viewer: pinch and wheel zoom follow codepdf.zoomSensitivity", async () => {
    const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration("codepdf");
    const setSensitivity = async (value: number | undefined): Promise<void> => {
      await settings().update("zoomSensitivity", value, vscode.ConfigurationTarget.Global);
      await sleep(300); // let the setting reach the viewer
    };
    const resetTo100 = async (): Promise<void> => {
      await viewer.sendAction(combined, { action: "setScale", value: "1" });
      await viewer.waitForState(combined, (s) => Math.abs(s.scale - 1) < 0.001);
    };
    const near = (target: number) => (s: ViewerState) => Math.abs(s.scale - target) < 0.005;
    try {
      // Pinch zoom is proportional: 10 px at sensitivity 1 is e^0.1 = 1.105 -> 111%.
      await setSensitivity(undefined);
      await resetTo100();
      await viewer.sendAction(combined, { action: "wheel", deltaY: -10, pinch: true });
      await viewer.waitForState(combined, near(1.11));

      // Tiny pinches add up instead of being lost to pdf.js's 1% rounding.
      await resetTo100();
      await viewer.sendAction(combined, { action: "wheel", deltaY: -0.3, pinch: true });
      await sleep(300);
      check(Math.abs((viewer.states.get(combined.toString())?.scale ?? 0) - 1) < 0.001, "one tiny pinch should not zoom yet");
      await viewer.sendAction(combined, { action: "wheel", deltaY: -0.3, pinch: true });
      await viewer.waitForState(combined, near(1.01));

      // Sensitivity 2 doubles the same pinch: e^0.2 = 1.221 -> 122%.
      await setSensitivity(2);
      await resetTo100();
      await viewer.sendAction(combined, { action: "wheel", deltaY: -10, pinch: true });
      await viewer.waitForState(combined, near(1.22));

      // Cmd + wheel at sensitivity 0.5: one notch is half a step, two notches are one step (110%).
      await setSensitivity(0.5);
      await resetTo100();
      await viewer.sendAction(combined, { action: "wheel", deltaY: -100, pinch: false });
      await sleep(300);
      check(Math.abs((viewer.states.get(combined.toString())?.scale ?? 0) - 1) < 0.001, "half a step should not zoom yet");
      await viewer.sendAction(combined, { action: "wheel", deltaY: -100, pinch: false });
      await viewer.waitForState(combined, near(1.1));

      // Out of range values are clamped (50 acts like the maximum, 5).
      await setSensitivity(50);
      await resetTo100();
      await viewer.sendAction(combined, { action: "wheel", deltaY: -2, pinch: true });
      const clamped = await viewer.waitForState(combined, near(1.11));
      return `pinch 111%, tiny pinches add up to 101%, x2 pinch 122%, x0.5 wheel 2 notches 110%, x50 clamped to x5 (${Math.round(clamped.scale * 100)}%)`;
    } finally {
      await setSensitivity(undefined);
      await resetTo100();
    }
  });

  await test("viewer: the background behind the pages follows codepdf.viewerTheme and the background settings", async () => {
    const names = ["viewerTheme", "lightBackground", "darkBackground", "lightCustomBackground", "darkCustomBackground"];
    const set = async (name: string, value: string | undefined): Promise<void> => {
      await vscode.workspace.getConfiguration("codepdf").update(name, value, vscode.ConfigurationTarget.Global);
    };
    const resetAll = async (): Promise<void> => {
      for (const name of names) {
        await set(name, undefined);
      }
    };
    // "shown" is the colour really on screen behind the pages, so this also checks the stylesheet uses it.
    const shows = (theme: string, background: string) => (s: ViewerState) =>
      s.theme === theme && s.background === background && (background === "auto" || s.shown === background);
    try {
      const start = viewer.states.get(combined.toString())!;
      check(shows("auto", "auto")(start), "should start on auto with VS Code's colour");
      const vsCodeKind = start.used!;
      const otherKind = vsCodeKind === "dark" ? "light" : "dark";

      // On auto, the list matching VS Code's theme shows straight away; the other one doesn't.
      await set(`${otherKind}Background`, "Red");
      await sleep(300);
      check(viewer.states.get(combined.toString())?.background === "auto", `${otherKind} list shouldn't show while VS Code is ${vsCodeKind}`);
      await set(`${vsCodeKind}Background`, "Charcoal");
      await viewer.waitForState(combined, shows("auto", "#252526"));

      // Light and dark always use their own list, whatever VS Code is.
      await set("viewerTheme", "light");
      await set("lightBackground", "Light gray");
      await viewer.waitForState(combined, shows("light", "#e6e6e6"));
      // "VS Code" keeps VS Code's own colour; a name not on the list does too.
      await set("lightBackground", "VS Code");
      await viewer.waitForState(combined, shows("light", "auto"));
      await set("lightBackground", "Sparkly");
      await sleep(300);
      check(viewer.states.get(combined.toString())?.background === "auto", "a name not on the list should keep VS Code's colour");

      // Custom uses the typed hex colour; a bad one falls back to VS Code's colour.
      await set("viewerTheme", "dark");
      await set("darkBackground", "Custom");
      await set("darkCustomBackground", "#123456");
      await viewer.waitForState(combined, shows("dark", "#123456"));
      await set("darkCustomBackground", "blue-ish");
      await viewer.waitForState(combined, shows("dark", "auto"));

      // A theme that isn't auto, light or dark acts like auto.
      await set("viewerTheme", "purple");
      await set("darkBackground", "Navy");
      await set("lightBackground", "Navy");
      await viewer.waitForState(combined, shows("auto", "#1c2841"));
      return `VS Code is ${vsCodeKind}: auto ignores the ${otherKind} list and shows ${vsCodeKind} Charcoal, light Light gray, VS Code option, bad name, Custom #123456, bad custom, bad theme -> auto`;
    } finally {
      await resetAll();
    }
  });

  await test("viewer: searches text in the PDF", async () => {
    await viewer.sendAction(combined, { action: "find", query: "include" });
    const found = await viewer.waitForState(combined, (s) => (s.findMatches?.total ?? 0) > 0);
    await viewer.sendAction(combined, { action: "find", query: "zzqqxx_not_here" });
    await viewer.waitForState(combined, (s) => s.findMatches?.total === 0);
    return `"include": ${found.findMatches?.total} matches; nonsense word: 0`;
  });

  await test("viewer: two PDFs open at the same time", async () => {
    const longFile = file("pdfs", "long_file.pdf");
    const state = await openPdf(longFile);
    check(state.status === "loaded" && state.pagesCount > 50, `long file: ${state.status}, ${state.pagesCount} pages`);
    check(viewer.states.get(combined.toString())?.status === "loaded", "the first PDF should still be open");
    return `${state.pagesCount} pages + 3 pages`;
  });

  await test("viewer: A4 landscape page size", async () => {
    const state = await openPdf(file("pdfs", "settings.pdf"));
    check(state.status === "loaded", `status ${state.status}`);
    return `${state.pagesCount} page(s)`;
  });

  await test("viewer: a file that isn't a PDF shows a clear error", async () => {
    const state = await openPdf(file("pdfs", "notapdf.pdf"));
    check(state.status === "error", `status ${state.status}`);
    check(/valid PDF/.test(state.error ?? ""), `message: ${state.error}`);
    return state.error;
  });

  await test("viewer: an empty file shows a clear error", async () => {
    const state = await openPdf(file("pdfs", "empty.pdf"));
    check(state.status === "error", `status ${state.status}`);
    return state.error;
  });

  await test("viewer: a cut-off (corrupted) PDF doesn't hang or crash", async () => {
    const state = await openPdf(file("pdfs", "truncated.pdf"));
    check(state.status === "loaded" || state.status === "error", `status ${state.status}`);
    return state.status === "loaded" ? `recovered ${state.pagesCount} page(s)` : `error: ${state.error}`;
  });

  await test("viewer: a password-protected PDF asks for the password", async () => {
    const state = await openPdf(file("pdfs", "protected.pdf"), (s) => s.status !== "loading");
    check(state.status === "password", `status ${state.status}`);
  });

  await test("viewer: reloads when the PDF changes on disk", async () => {
    const target = file("pdfs", "reload.pdf");
    await vscode.workspace.fs.copy(file("pdfs", "basic.pdf"), target, { overwrite: true });
    const before = await openPdf(target);
    check(before.pagesCount === 1, `expected 1 page first, got ${before.pagesCount}`);
    await vscode.workspace.fs.writeFile(target, await bytesOf(combined));
    const after = await viewer.waitForState(target, (s) => s.status === "loaded" && s.pagesCount === 3, 15000);
    return `1 page -> ${after.pagesCount} pages`;
  });

  await closeAll();

  // --- Export ------------------------------------------------------------------
  await test("export: Export as PDF writes main.pdf next to main.cpp", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("main.cpp"));
    check(await exists(file("main.pdf")), "main.pdf wasn't created");
    const state = await openPdf(file("main.pdf"));
    check(state.status === "loaded", `exported PDF didn't open: ${state.error}`);
    return `${state.pagesCount} page(s)`;
  });

  await test("export: an existing PDF is only replaced after confirming", async () => {
    const before = await bytesOf(file("main.pdf"));
    await sleep(1100); // the PDF stores its creation time in seconds
    answers.confirm.push(undefined); // Cancel
    await vscode.commands.executeCommand("codepdf.exportFile", file("main.cpp"));
    check(sameBytes(before, await bytesOf(file("main.pdf"))), "Cancel should leave the old PDF untouched");
    answers.confirm.push("Replace");
    await vscode.commands.executeCommand("codepdf.exportFile", file("main.cpp"));
    check(!sameBytes(before, await bytesOf(file("main.pdf"))), "Replace should write a new PDF");
    return "Cancel kept it, Replace overwrote it";
  });

  await test("export: comments/strings, Unicode and long-line files", async () => {
    // Search each PDF right after opening it: VS Code shuts down a viewer tab once it's hidden.
    const searches: Record<string, string> = {
      comments_strings: "not a comment",
      unicode: "中文注释",
      long_lines: "MARKER_STRING_END",
    };
    for (const [name, query] of Object.entries(searches)) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(`${name}.cpp`));
      const pdf = file(`${name}.pdf`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${name}.pdf didn't open`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "all three open; string text, Chinese text and the end of the long line are searchable";
  });

  await test("export: Export as PDF works for a C file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("lab.c"));
    const pdf = file("lab.pdf");
    check(await exists(pdf), "lab.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `lab.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "_Generic" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), C code searchable`;
  });

  await test("export: Export as PDF works for a Python file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("stats.py"));
    const pdf = file("stats.pdf");
    check(await exists(pdf), "stats.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `stats.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "@dataclass" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Python code searchable`;
  });

  await test("export: Export as PDF works for a CSS file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("styles.css"));
    const pdf = file("styles.pdf");
    check(await exists(pdf), "styles.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `styles.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "@media" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), CSS code searchable`;
  });

  await test("export: Export as PDF works for an HTML file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("index.html"));
    const pdf = file("index.pdf");
    check(await exists(pdf), "index.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `index.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "recipe-card" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), HTML code searchable`;
  });

  await test("export: Export as PDF works for a JavaScript file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("recipe.js"));
    const pdf = file("recipe.pdf");
    check(await exists(pdf), "recipe.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `recipe.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "lookup.get" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), JavaScript code searchable`;
  });

  await test("export: Export as PDF works for TypeScript, JSX and TSX files", async () => {
    const results: string[] = [];
    for (const [name, query] of [["scale.ts", "isIngredient"], ["card.jsx", "RecipeCard"], ["list.tsx", "RecipeList"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(name));
      const pdf = file(name.replace(/\.\w+$/, ".pdf"));
      check(await exists(pdf), `${name}'s PDF wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${name}'s PDF didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
      results.push(`${name} ${state.pagesCount} page(s)`);
    }
    return `${results.join(", ")}, all searchable`;
  });

  await test("export: Export as PDF works for a Rust file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("pantry.rs"));
    const pdf = file("pantry.pdf");
    check(await exists(pdf), "pantry.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `pantry.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "Ingredient::new" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Rust code searchable`;
  });

  await test("export: Export as PDF works for a Java file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("Kitchen.java"));
    const pdf = file("Kitchen.pdf");
    check(await exists(pdf), "Kitchen.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `Kitchen.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "non-sealed" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Java code searchable`;
  });

  await test("export: Export as PDF works for a C# file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("Cookbook.cs"));
    const pdf = file("Cookbook.pdf");
    check(await exists(pdf), "Cookbook.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `Cookbook.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "Cookbook" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), C# code searchable`;
  });

  await test("export: Export as PDF works for a Go file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("shelf.go"));
    const pdf = file("shelf.pdf");
    check(await exists(pdf), "shelf.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `shelf.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "Shelf" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Go code searchable`;
  });

  await test("export: Export as PDF works for a PHP file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("larder.php"));
    const pdf = file("larder.pdf");
    check(await exists(pdf), "larder.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `larder.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "Shelf" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), PHP code searchable`;
  });

  await test("export: Export as PDF works for a SQL file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("bookshop.sql"));
    const pdf = file("bookshop.pdf");
    check(await exists(pdf), "bookshop.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `bookshop.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "authors" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), SQL code searchable`;
  });

  await test("export: Export as PDF works for a Shell file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("backup.sh"));
    const pdf = file("backup.pdf");
    check(await exists(pdf), "backup.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `backup.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "NOTES_DIR" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Shell code searchable`;
  });

  await test("export: Export as PDF works for a Kotlin file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("Bakery.kt"));
    const pdf = file("Bakery.pdf");
    check(await exists(pdf), "Bakery.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `Bakery.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "dishes" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Kotlin code searchable`;
  });

  await test("export: Export as PDF works for a Swift file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("Oven.swift"));
    const pdf = file("Oven.pdf");
    check(await exists(pdf), "Oven.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `Oven.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "trays" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Swift code searchable`;
  });

  await test("export: Export as PDF works for a Ruby file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("loaves.rb"));
    const pdf = file("loaves.pdf");
    check(await exists(pdf), "loaves.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `loaves.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "sourdough" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Ruby code searchable`;
  });

  await test("export: Export as PDF works for a Dart file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("dough.dart"));
    const pdf = file("dough.pdf");
    check(await exists(pdf), "dough.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `dough.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "sourdough" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Dart code searchable`;
  });

  await test("export: Export as PDF works for a Lua file", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("rolls.lua"));
    const pdf = file("rolls.pdf");
    check(await exists(pdf), "rolls.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `rolls.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "bakery" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Lua code searchable`;
  });

  // The file ends in a capital .R on purpose, since R files are often named that way.
  await test("export: Export as PDF works for an R file (.R)", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("Scones.R"));
    const pdf = file("Scones.pdf");
    check(await exists(pdf), "Scones.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `Scones.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "bakery" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), R code searchable`;
  });

  // A plain .m file works without any MATLAB extension, since CodePDF reads every .m file as MATLAB.
  await test("export: Export as PDF works for a MATLAB file (.m)", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("pastry.m"));
    const pdf = file("pastry.pdf");
    check(await exists(pdf), "pastry.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `pastry.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "bakery" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), MATLAB code searchable`;
  });

  // A plain .ino file works without the Arduino extension, since CodePDF picks the language from the file name.
  await test("export: Export as PDF works for an Arduino sketch (.ino)", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("toaster.ino"));
    const pdf = file("toaster.pdf");
    check(await exists(pdf), "toaster.pdf wasn't created");
    const state = await openPdf(pdf);
    check(state.status === "loaded", `toaster.pdf didn't open: ${state.error}`);
    await viewer.sendAction(pdf, { action: "find", query: "digitalWrite" });
    await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    return `${state.pagesCount} page(s), Arduino code searchable`;
  });

  // Plain .sv and .v files work without a Verilog extension, since CodePDF picks the language from the file name.
  await test("export: Export as PDF works for SystemVerilog (.sv) and Verilog (.v) files", async () => {
    for (const [source, query] of [["timer.sv", "next_state"], ["gates.v", "assign"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.s?v$/, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "SystemVerilog and Verilog code searchable";
  });

  // Same for VHDL: both .vhd and .vhdl work without a VHDL extension.
  await test("export: Export as PDF works for VHDL (.vhd and .vhdl) files", async () => {
    for (const [source, query] of [["alu.vhd", "next_state"], ["adder.vhdl", "entity"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.vhdl?$/, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "VHDL code searchable";
  });

  // Same for assembly: .s, .asm and a capital .S all work without an assembly extension.
  await test("export: Export as PDF works for Assembly (.s, .asm and .S) files", async () => {
    for (const [source, query] of [["toast.s", "Lloop"], ["boot.asm", "0FFh"], ["Entry.S", "entry"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.(s|asm)$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "Assembly code searchable";
  });

  // Same for LaTeX: VS Code calls .tex files "latex" and .sty and .cls files "tex", and all three export.
  await test("export: Export as PDF works for LaTeX (.tex, .sty and .cls) files", async () => {
    for (const [source, query] of [["bread.tex", "Baking"], ["crumbs.sty", "ProvidesPackage"], ["Report.cls", "LoadClass"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.(tex|sty|cls)$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "LaTeX code searchable";
  });

  // Same for JSON: VS Code calls .json files "json" and tsconfig.json and .jsonc files "jsonc", and all export.
  // A lock file picked on its own still exports (only a folder export skips it).
  await test("export: Export as PDF works for JSON (.json, tsconfig.json and .jsonc) files", async () => {
    for (const [source, query] of [["cupboard.json", "temperature"], ["tsconfig.json", "compilerOptions"], ["stove.jsonc", "preheat"], ["package-lock.json", "lockfileVersion"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.jsonc?$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "JSON code searchable";
  });

  // Same for YAML: VS Code calls both .yml and .yaml files "yaml". A lock file picked on its own still exports.
  await test("export: Export as PDF works for YAML (.yaml and .yml) files", async () => {
    for (const [source, query] of [["cellar.yaml", "temperature"], ["compose.yml", "services"], ["pnpm-lock.yaml", "lockfileVersion"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.ya?ml$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "YAML code searchable";
  });

  // Same for XML: VS Code calls .xml and .xsd files "xml", and .xsl and .xslt files "xsl". All four export.
  await test("export: Export as PDF works for XML (.xml, .xsd, .xsl and .xslt) files", async () => {
    for (const [source, query] of [["pantry-list.xml", "recipe"], ["shape.xsd", "schema"], ["page.xsl", "template"], ["sheet.xslt", "transform"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.(xml|xsd|xsl|xslt)$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "XML code searchable";
  });

  // Same for TOML. A plain .toml file works even when no TOML extension is installed, since the menus and the exporter go by the file extension.
  await test("export: Export as PDF works for TOML (.toml) files", async () => {
    for (const [source, query] of [["oven-settings.toml", "loaf"], ["Cargo.toml", "package"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.toml$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "TOML code searchable";
  });

  // Same for Markdown (.md and .markdown). VS Code knows Markdown by itself, so no extension is needed.
  await test("export: Export as PDF works for Markdown (.md and .markdown) files", async () => {
    for (const [source, query] of [["bread-notes.md", "bakery"], ["README.markdown", "Toaster"]] as const) {
      await vscode.commands.executeCommand("codepdf.exportFile", file(source));
      const pdf = file(source.replace(/\.(md|markdown)$/i, ".pdf"));
      check(await exists(pdf), `${pdf.fsPath} wasn't created`);
      const state = await openPdf(pdf);
      check(state.status === "loaded", `${source} export didn't open: ${state.error}`);
      await viewer.sendAction(pdf, { action: "find", query });
      await viewer.waitForState(pdf, (s) => (s.findMatches?.total ?? 0) > 0);
    }
    return "Markdown code searchable";
  });

  await closeAll();

  await test("export: Export Selection as PDF exports only the highlighted lines", async () => {
    const doc = await vscode.workspace.openTextDocument(file("main.cpp"));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(3, 2, 5, 4); // lines 4 to 6
    await vscode.commands.executeCommand("codepdf.exportSelection");
    const out = file("main-lines-4-6.pdf");
    check(await exists(out), "main-lines-4-6.pdf wasn't created");
    await openPdf(out);
    await viewer.sendAction(out, { action: "find", query: "sumOf" });
    await viewer.waitForState(out, (s) => (s.findMatches?.total ?? 0) > 0);
    await viewer.sendAction(out, { action: "find", query: "std::cout" });
    await viewer.waitForState(out, (s) => s.findMatches?.total === 0);
    return "has sumOf, doesn't have main's std::cout";
  });

  await closeAll();

  await test("export: Export Multiple Files combines them, headers first", async () => {
    const out = file("combined-out.pdf");
    answers.save.push(out);
    await vscode.commands.executeCommand("codepdf.exportMultiple", undefined, [file("main.cpp"), file("util.h"), file("unicode.cpp")]);
    const labels = answers.pickedLabels.pop() ?? [];
    check(labels[0] === "util.h", `headers should come first, got ${labels.join(", ")}`);
    const state = await openPdf(out);
    check(state.status === "loaded" && state.pagesCount === 3, `expected 3 pages, got ${state.pagesCount}`);
    return `order: ${labels.join(", ")}`;
  });

  await test("export: Export Folder skips hidden, dependency and build folders", async () => {
    const out = file("folder-out.pdf");
    answers.save.push(out);
    await vscode.commands.executeCommand("codepdf.exportFolder", project);
    const labels = answers.pickedLabels.pop() ?? [];
    for (const excluded of ["build/generated.cpp", "node_modules/dep/dep.cpp", "node_modules/dep/index.js", "node_modules/dep/index.d.ts", "node_modules/dep/README.md","dist/bundle.js", ".hidden.cpp", "__pycache__/cached.py", "venv/lib/site.py", "target/debug/build.rs", "out/production/Old.java", "obj/Debug/AssemblyInfo.cs", "vendor/dep/dep.go", "vendor/autoload.php", "Pods/Dep/Dep.swift", "DerivedData/Build/Gen.swift", "Carthage/Checkouts/Dep.swift", "vendor/bundle/ruby/gems/dep.rb", ".bundle/config.rb", ".dart_tool/gen/cache.dart", "lua_modules/share/lua/dep.lua", "renv/library/dep.R", "packrat/lib/dep.R", ".Rproj.user/cache.R", "slprj/sim/cache.m", "codegen/lib/gen.m", "obj_dir/Vtop.v", "xsim.dir/sim/gen.sv", "incremental_db/gen.v", "package-lock.json", "pnpm-lock.yaml"]) {
      check(!labels.includes(excluded), `${excluded} should have been skipped`);
    }
    for (const included of ["main.cpp", "lab.c", "stats.py", "styles.css", "index.html", "recipe.js", "scale.ts", "card.jsx", "list.tsx", "pantry.rs", "Kitchen.java", "Cookbook.cs", "shelf.go", "larder.php", "bookshop.sql", "backup.sh", "Bakery.kt", "Oven.swift", "loaves.rb", "dough.dart", "rolls.lua", "Scones.R", "pastry.m", "toaster.ino", "timer.sv", "gates.v", "alu.vhd", "adder.vhdl", "toast.s", "boot.asm", "Entry.S", "bread.tex", "crumbs.sty", "Report.cls", "cupboard.json", "tsconfig.json", "stove.jsonc", "cellar.yaml", "compose.yml", "pantry-list.xml", "shape.xsd", "page.xsl", "sheet.xslt", "oven-settings.toml", "Cargo.toml", "bread-notes.md", "README.markdown", "util.h", "src/extra.cpp"]) {
      check(labels.includes(included), `${included} should be included`);
    }
    const state = await openPdf(out);
    check(state.pagesCount >= labels.length, `${labels.length} files but ${state.pagesCount} pages`);
    return `${labels.length} files listed: ${labels.join(", ")}`;
  });

  await closeAll();

  await test("export: unsaved changes in the editor are included", async () => {
    const doc = await vscode.workspace.openTextDocument(file("main.cpp"));
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), "// UNSAVED_MARKER\n"));
    answers.confirm.push("Replace");
    await vscode.commands.executeCommand("codepdf.exportFile", file("main.cpp"));
    await vscode.commands.executeCommand("workbench.action.files.revert");
    const out = file("main.pdf");
    await openPdf(out);
    await viewer.sendAction(out, { action: "find", query: "UNSAVED_MARKER" });
    await viewer.waitForState(out, (s) => (s.findMatches?.total ?? 0) > 0);
  });

  await test("export: an unsupported file is refused", async () => {
    await vscode.commands.executeCommand("codepdf.exportFile", file("notes.txt"));
    check(!(await exists(file("notes.pdf"))), "notes.pdf should not exist");
  });

  await test("export: source files were never modified", async () => {
    for (const [name, before] of sourcesBefore) {
      check(sameBytes(before, await bytesOf(file(...name.split("/")))), `${name} changed`);
    }
    return `${sourcesBefore.size} files unchanged`;
  });

  await closeAll();
  await saveResults();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed > 0) {
    throw new Error(`${failed} VS Code test(s) failed`);
  }
}
