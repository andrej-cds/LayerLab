import type { FontData } from "three/examples/jsm/loaders/FontLoader.js";

type FontsBridge = {
  listFonts?: () => Promise<string[]>;
  readFont?: (fileName: string) => Promise<ArrayBuffer | Uint8Array | null>;
};

type PathCommand = { type: string; x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number };
type OpenTypeGlyph = { advanceWidth?: number; xMin?: number; xMax?: number; unicode?: number; unicodes?: number[]; path: { commands: PathCommand[] } };
type OpenTypeFont = {
  unitsPerEm?: number;
  ascender: number;
  descender: number;
  encoding: { cmap: { glyphIndexMap: Record<string, number> } };
  glyphs: { glyphs: Record<string, OpenTypeGlyph> };
  getEnglishName: (name: string) => string;
  tables: { post: { underlinePosition: number; underlineThickness: number }; head: { xMin: number; xMax: number; yMin: number; yMax: number }; name: unknown };
};

/**
 * Pretvorba pisave v obrise črk (isti zapis kot vgrajene pisave). Enako kot TTFLoader v three.js, vendar z opentype.js
 * iz paketa, ne iz omrežja: namizna različica ne sme nalagati ničesar z interneta.
 */
function convertFont(font: OpenTypeFont): FontData {
  const round = Math.round;
  const glyphs: Record<string, { ha: number; x_min: number; x_max: number; o: string }> = {};
  const scale = 100000 / ((font.unitsPerEm || 2048) * 72);
  const glyphIndexMap = font.encoding.cmap.glyphIndexMap;
  for (const unicode of Object.keys(glyphIndexMap)) {
    const glyph = font.glyphs.glyphs[glyphIndexMap[unicode]];
    if (!glyph) continue;
    const token = {
      ha: round((glyph.advanceWidth ?? 0) * scale),
      x_min: round((glyph.xMin ?? 0) * scale),
      x_max: round((glyph.xMax ?? 0) * scale),
      o: "",
    };
    for (const command of glyph.path.commands) {
      const type = command.type.toLowerCase() === "c" ? "b" : command.type.toLowerCase();
      token.o += `${type} `;
      if (command.x !== undefined && command.y !== undefined) token.o += `${round(command.x * scale)} ${round(command.y * scale)} `;
      if (command.x1 !== undefined && command.y1 !== undefined) token.o += `${round(command.x1 * scale)} ${round(command.y1 * scale)} `;
      if (command.x2 !== undefined && command.y2 !== undefined) token.o += `${round(command.x2 * scale)} ${round(command.y2 * scale)} `;
    }
    const codes = Array.isArray(glyph.unicodes) && glyph.unicodes.length > 0 ? glyph.unicodes : glyph.unicode !== undefined ? [glyph.unicode] : [];
    for (const code of codes) glyphs[String.fromCodePoint(code)] = token;
  }
  return {
    glyphs,
    familyName: font.getEnglishName("fullName"),
    ascender: round(font.ascender * scale),
    descender: round(font.descender * scale),
    underlinePosition: font.tables.post.underlinePosition,
    underlineThickness: font.tables.post.underlineThickness,
    boundingBox: { xMin: font.tables.head.xMin, xMax: font.tables.head.xMax, yMin: font.tables.head.yMin, yMax: font.tables.head.yMax },
    resolution: 1000,
    original_font_information: font.tables.name,
  } as unknown as FontData;
}

async function parseFont(buffer: ArrayBuffer): Promise<FontData> {
  const opentype = (await import("opentype.js")) as unknown as { parse?: (data: ArrayBuffer) => unknown; default?: { parse?: (data: ArrayBuffer) => unknown } };
  const parse = opentype.parse ?? opentype.default?.parse;
  if (!parse) throw new Error("opentype.js ni na voljo");
  return convertFont(parse(buffer) as OpenTypeFont);
}

/**
 * Lastne pisave namizne različice: datoteke .ttf in .otf iz mape s pisavami.
 * Vsaka se pretvori v obrise črk (isti zapis kot vgrajene pisave); ime pisave je ime datoteke brez končnice.
 * V brskalniku (brez lupine) vrne prazen seznam.
 */
export async function readUserFontData(): Promise<Array<[string, FontData]>> {
  const bridge = (typeof window === "undefined" ? undefined : (window as unknown as { layerlingDesktop?: FontsBridge }).layerlingDesktop);
  if (!bridge?.listFonts || !bridge.readFont) return [];
  let files: string[] = [];
  try {
    files = (await bridge.listFonts()) ?? [];
  } catch {
    return [];
  }
  const result: Array<[string, FontData]> = [];
  for (const file of files) {
    try {
      const raw = await bridge.readFont(file);
      if (!raw) continue;
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const data = await parseFont(buffer);
      const name = file.replace(/\.(ttf|otf)$/i, "").trim();
      if (name && Object.keys(data.glyphs ?? {}).length > 0) result.push([name, data]);
    } catch (error) {
      console.warn(`Pisave ${file} ni mogoče prebrati:`, error);
    }
  }
  return result;
}
