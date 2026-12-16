import { readFileSync } from "node:fs";
import { join } from "node:path";
import { windowsFamily } from "../../shared/font-family.js";
import type { TextFormat, TextObject, TextStyle } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";
import { fontError } from "./preview.js";

const TRUE_TYPE = 2;
const CID_FONT = 1;
const WINDOWS_FONTS = new Map([
  ["Times New Roman", ["times", "timesbd", "timesi", "timesbi"]],
  ["Arial", ["arial", "arialbd", "ariali", "arialbi"]],
  ["Courier New", ["cour", "courbd", "couri", "courbi"]],
  ["Calibri", ["calibri", "calibrib", "calibrii", "calibriz"]],
  ["Georgia", ["georgia", "georgiab", "georgiai", "georgiaz"]],
  ["Consolas", ["consola", "consolab", "consolai", "consolaz"]],
  ["Verdana", ["verdana", "verdanab", "verdanai", "verdanaz"]],
  ["Segoe UI", ["segoeui", "segoeuib", "segoeuii", "segoeuiz"]],
  ["Tahoma", ["tahoma", "tahomabd"]],
]);

// Read fsType from the Windows font's OS/2 table. Allow editable or installable embedding.
const DIRECTORY = 12;
const RECORD = 16;
const FS_TYPE = 8;
const EDITABLE = 8;
function canEmbed(bytes: Buffer) {
  if (bytes.length < DIRECTORY || bytes.readUInt32BE(0) !== 0x00010000) return false;
  const end = DIRECTORY + RECORD * bytes.readUInt16BE(4);
  if (end > bytes.length) return false;
  for (let offset = DIRECTORY; offset < end; offset += RECORD) {
    if (bytes.toString("ascii", offset, offset + 4) !== "OS/2") continue;
    const start = bytes.readUInt32BE(offset + 8);
    if (start + FS_TYPE + 2 > bytes.length) return false;
    const flags = bytes.readUInt16BE(start + FS_TYPE);
    return flags === 0 || flags === EDITABLE;
  }
  return false;
}

function localFace(api: PdfiumApi, document: unknown, style: TextStyle) {
  const name = windowsFamily(style.family);
  if (!name) throw fontError();
  const variant = Number(style.bold) + Number(style.italic) * 2;
  const file = WINDOWS_FONTS.get(name)?.[variant];
  const root = process.env.SystemRoot;
  if (!file || !root) throw fontError();
  let bytes: Buffer;
  try {
    bytes = readFileSync(join(root, "Fonts", file + ".ttf"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw fontError();
    throw new Error("Не удалось прочитать системный шрифт.", { cause: error });
  }
  if (!canEmbed(bytes)) throw fontError();
  const font = api.loadFont(document, bytes, bytes.length, TRUE_TYPE, CID_FONT);
  if (!font) throw fontError();
  return font;
}

export interface LineFont {
  handle: unknown;
  isOwned: boolean;
  useNbsp?: boolean;
}

export function sourceFont(api: PdfiumApi, document: unknown, page: unknown, first: TextObject,
  items: readonly TextObject[], text: string, format: TextFormat): LineFont {
  const style = first.style;
  if (!style) throw fontError();
  if (style.bold !== format.bold || style.italic !== format.italic) {
    const variant = { ...style, bold: format.bold, italic: format.italic };
    return { handle: localFace(api, document, variant), isOwned: true };
  }
  // Subset ToUnicode maps can include letters whose outlines were stripped.
  // Never rely on text extraction alone to prove that these letters will print.
  if (style.subset) {
    const known = new Set(items.filter(item => item.style && item.style.subset === style.subset &&
      item.style.family === style.family && item.style.bold === style.bold && item.style.italic === style.italic)
      .map(item => item.text).join(""));
    if (Array.from(text).some(char => !/\s/u.test(char) && !known.has(char))) {
      return { handle: localFace(api, document, style), isOwned: true };
    }
  }
  const object = api.objectAt(page, first.index);
  const handle = object && api.textFont(object);
  if (!handle) throw fontError();
  return { handle, isOwned: false, useNbsp: first.text.includes("\u00a0") && !first.text.includes(" ") };
}
