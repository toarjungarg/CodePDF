# Changelog

## 1.32.2
- Removed the colour button from the PDF viewer's toolbar. The background is now set only in settings.
- On auto, the viewer now uses Light Background or Dark Background to match VS Code's theme, and follows it when VS Code switches.
- Both background lists start with a new "VS Code" option (the default), which keeps VS Code's own colour.

## 1.32.1
- The viewer theme now only changes the background behind the pages. PDF pages always look as the PDF draws them again.
- `codepdf.viewerTheme` is now `auto` (follows VS Code, the default), `light` or `dark`.
- Pick each theme's background from a list of colours with `codepdf.lightBackground` and `codepdf.darkBackground`, or pick any colour with the new colour button in the viewer's toolbar.
- Removed the page and text colour settings from 1.32.0.

## 1.32.0
- Added the `codepdf.viewerTheme` setting to show PDF pages light or dark in the viewer. Open tabs switch right away.
- Added page and text colour settings for each theme (`codepdf.lightPageColor`, `codepdf.lightTextColor`, `codepdf.darkPageColor`, `codepdf.darkTextColor`), so pages can be any two colours, like light grey or red and white.

## 1.31.0
- Trackpad pinch zoom in the PDF viewer is now smooth and follows how far you pinch.
- Ctrl/Cmd + scroll zoom no longer jumps on smooth-scrolling mice and trackpads.
- Zoom now happens toward the pointer.
- Added the `codepdf.zoomSensitivity` setting to make zoom faster or slower.

## 1.30.1
- Fixed exports that were very slow, or failed, on some unusual files (very long lines, or strings nested thousands of levels deep).

## 1.30.0
- Added Markdown export (`.md`, `.markdown`).

## 1.29.0
- Added TOML export (`.toml`).

## 1.28.0
- Added XML export (`.xml`, `.xsd`, `.xsl`, `.xslt`).

## 1.27.0
- Added YAML export (`.yml`, `.yaml`).
- Folder export now also skips `pnpm-lock.yaml`.

## 1.26.0
- Added JSON export (`.json`, `.jsonc`).
- Folder export now skips `package-lock.json` and `npm-shrinkwrap.json`.

## 1.25.0
- Added LaTeX export (`.tex`, `.sty`, `.cls`).

## 1.24.0
- Added Assembly export (`.s`, `.S`, `.asm`).

## 1.23.0
- Added VHDL export (`.vhd`, `.vhdl`).

## 1.22.0
- Added Verilog and SystemVerilog export (`.v`, `.vh`, `.sv`, `.svh`). Every `.v` file is treated as Verilog.
- Folder export now skips `obj_dir`, `xsim.dir` and `incremental_db` folders.

## 1.21.0
- Added Arduino export (`.ino`). Sketches are coloured as C++.

## 1.20.0
- Added MATLAB export (`.m`). Every `.m` file is treated as MATLAB.
- Folder export now skips `slprj` and `codegen` folders.

## 1.19.0
- Added R export (`.r`, `.R`).
- Folder export now skips `renv` and `packrat` folders.

## 1.18.0
- Added Lua export (`.lua`).
- Folder export now skips `lua_modules` folders.

## 1.17.0
- Added Dart export (`.dart`).

## 1.16.0
- Added Ruby export (`.rb`).

## 1.15.0
- Added Swift export (`.swift`).
- Folder export now skips `Pods`, `DerivedData` and `Carthage` folders.

## 1.14.0
- Added Kotlin export (`.kt`, `.kts`).

## 1.13.0
- Added Shell / Bash export (`.sh`, `.bash`).

## 1.12.0
- Added SQL export (`.sql`).

## 1.11.0
- Added PHP export (`.php`).

## 1.10.0
- Added Go export (`.go`).
- Folder export now skips `vendor` folders.

## 1.9.0
- Added C# export (`.cs`).

## 1.8.0
- Added Java export (`.java`).

## 1.7.0
- Added Rust export (`.rs`).

## 1.6.0
- Added TypeScript export (`.ts`, `.mts`, `.cts`).
- Added React export (`.jsx`, `.tsx`). JSX tags are coloured like HTML.

## 1.5.0
- Added JavaScript export (`.js`, `.mjs`, `.cjs`).
- JavaScript inside HTML `<script>` tags and attributes like `onclick` is coloured too.

## 1.4.0
- Added HTML export (`.html`, `.htm`). CSS inside `<style>` tags is coloured too.

## 1.3.0
- Added CSS export (`.css`).

## 1.2.1
- Optimized file size: the download is about half as big.
- Tidied up small UI details.

## 1.2.0
- Added Python export (`.py`, `.pyw`).

## 1.1.0
- Added C export (`.c`).

## 1.0.0
- First release: PDF viewer and C++ export.
