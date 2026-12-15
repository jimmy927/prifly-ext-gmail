/**
 * How a formatted mail looks and reads: the fixed inline style put on the plain
 * tags a session wrote, the plain-text copy made from the same HTML, and the
 * refusal of a table too wide for a phone. Pure. The Gmail and Outlook
 * extensions hold this file byte for byte the same: change both together.
 *
 * Why these styles: only inline styles survive every client, so there is no
 * <style> block. No text or background colour, since dark mode rewrites them,
 * and a mid-grey border shows on white and on black. No margin on a table:
 * classic Outlook adds it as padding inside every cell, so the block after a
 * table carries the space. Lists are indented by margin, not padding.
 */

const FAMILY = "font-family:Arial,Helvetica,sans-serif";
const FONT = `${FAMILY};font-size:14px;line-height:1.45`;
const CELL = `border:1px solid #808080;padding:6px 10px;vertical-align:top;${FONT}`;
const HEADING = `${FAMILY};font-size:16px;line-height:1.3;font-weight:bold`;

type Look = { top: number; bottom: string; style: string };

/** The blocks that stand under one another: the space over them, and the rest of their style. */
const BLOCKS: Record<string, Look> = {
  p: { top: 0, bottom: "0 12px 0", style: FONT },
  h1: { top: 20, bottom: "0 6px 0", style: HEADING },
  h2: { top: 20, bottom: "0 6px 0", style: HEADING },
  h3: { top: 20, bottom: "0 6px 0", style: HEADING },
  ul: { top: 0, bottom: "0 12px 25px", style: `padding:0;${FONT}` },
  ol: { top: 0, bottom: "0 12px 25px", style: `padding:0;${FONT}` },
  blockquote: { top: 0, bottom: "0 12px 25px", style: `padding:0;${FONT}` },
};

const INNER: Record<string, string> = {
  li: `margin:0 0 4px 0;${FONT}`,
  table: "border-collapse:collapse",
  th: `${CELL};font-weight:bold`,
  td: CELL,
  code: "font-family:Consolas,Menlo,monospace",
};

/** The space over a block that follows a table, which has no margin of its own. */
const AFTER_TABLE = 14;

const ALIGN = /^(left|right|center)$/i;

/**
 * The HTML with the fixed style on every tag that has no `style` of its own (a
 * mail designed by hand keeps its look), in a wrapper that gives loose text the
 * same font. A cell's `align` is kept.
 */
export function styledMail(html: string): string {
  const after = { table: false };
  let rewriter = new HTMLRewriter();
  for (const [tag, look] of Object.entries(BLOCKS)) {
    rewriter = rewriter.on(tag, {
      element(element) {
        const top = after.table ? Math.max(AFTER_TABLE, look.top) : look.top;
        after.table = false;
        if (element.hasAttribute("style")) return;
        element.setAttribute("style", `margin:${top}px ${look.bottom};${look.style}`);
      },
    });
  }
  for (const [tag, style] of Object.entries(INNER)) {
    rewriter = rewriter.on(tag, {
      element(element) {
        after.table = false;
        if (tag === "table") element.onEndTag(() => void (after.table = true));
        if (element.hasAttribute("style")) return;
        const align = element.getAttribute("align") ?? "left";
        const cell = tag === "td" || tag === "th";
        const side = cell && ALIGN.test(align) ? `;text-align:${align.toLowerCase()}` : "";
        element.setAttribute("style", style + side);
        if (tag === "table") {
          if (!element.hasAttribute("cellspacing")) element.setAttribute("cellspacing", "0");
          if (!element.hasAttribute("cellpadding")) element.setAttribute("cellpadding", "0");
        }
      },
    });
  }
  const styled = rewriter.transform(html);
  return /<(html|body)[\s>]/i.test(html) ? styled : `<div style="${FONT}">${styled}</div>`;
}

/** The most columns a table may have: more cannot be read on a phone. */
export const MAX_COLUMNS = 4;

/** Why a table in the mail is too wide for a phone, or null. A table with its own style is a designed mail's and passes. */
export function tooWide(html: string): string | null {
  const widest = { columns: 0 };
  const row = { cells: 0 };
  const open: boolean[] = [];
  const count = (element: HTMLRewriterTypes.Element) => {
    if (open.at(-1) !== true) return;
    row.cells += Math.max(1, Number(element.getAttribute("colspan") ?? 1) || 1);
    widest.columns = Math.max(widest.columns, row.cells);
  };
  new HTMLRewriter()
    .on("table", {
      element(element) {
        open.push(!element.hasAttribute("style"));
        element.onEndTag(() => void open.pop());
      },
    })
    .on("tr", { element: () => void (row.cells = 0) })
    .on("td", { element: count })
    .on("th", { element: count })
    .transform(html);
  if (widest.columns <= MAX_COLUMNS) return null;
  return `Not done: a table in \`html\` has ${widest.columns} columns, and more than ${MAX_COLUMNS} cannot be read on a phone. Merge or drop columns, split the table, or attach a spreadsheet.`;
}

const NAMED: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  euro: "€",
  pound: "£",
  copy: "©",
  reg: "®",
  deg: "°",
  middot: "·",
  bull: "•",
  times: "×",
  aring: "å",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  eacute: "é",
  egrave: "è",
  aelig: "æ",
  oslash: "ø",
  Aring: "Å",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  Eacute: "É",
  AElig: "Æ",
  Oslash: "Ø",
  szlig: "ß",
};

function unescaped(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole;
    const hex = name[1]?.toLowerCase() === "x";
    const code = hex ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Marks in the text while it is built, so the source's own line breaks can be told from a tag's. */
const LINE = "\u0001";
const BLANK = "\u0002";
const CELL_END = "\u0003";
const CELL_START = "\u0004";

type OpenList = { ordered: boolean; next: number };

/**
 * The HTML as the plain text of the same mail: blocks apart, `- ` and `1. ` on
 * list items, a table row on one line with ` | ` between its cells, a link as
 * its words and then its address, a picture as `[image: alt]`.
 */
export function mailText(html: string): string {
  const out: string[] = [];
  const lists: OpenList[] = [];
  const skipped = { depth: 0 };
  const put = (text: string) => void out.push(text);
  const around = (mark: string) => ({
    element(element: HTMLRewriterTypes.Element) {
      put(mark);
      element.onEndTag(() => put(mark));
    },
  });
  const cell = {
    element(element: HTMLRewriterTypes.Element) {
      put(CELL_START);
      element.onEndTag(() => put(CELL_END));
    },
  };
  const list = {
    element(element: HTMLRewriterTypes.Element) {
      const start = Number(element.getAttribute("start") ?? 1);
      put(lists.length === 0 ? BLANK : LINE);
      lists.push({ ordered: element.tagName === "ol", next: Number.isInteger(start) ? start : 1 });
      element.onEndTag(() => {
        lists.pop();
        put(lists.length === 0 ? BLANK : LINE);
      });
    },
  };
  let rewriter = new HTMLRewriter();
  for (const tag of ["style", "script", "head", "title"]) {
    rewriter = rewriter.on(tag, {
      element(element) {
        skipped.depth += 1;
        element.onEndTag(() => void (skipped.depth -= 1));
      },
    });
  }
  for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "pre"]) {
    rewriter = rewriter.on(tag, around(BLANK));
  }
  rewriter
    .on("p", {
      element(element) {
        // A paragraph inside a list item or a cell does not leave it.
        const mark = lists.length > 0 ? "" : BLANK;
        put(mark);
        element.onEndTag(() => put(mark));
      },
    })
    .on("div", around(LINE))
    .on("tr", around(LINE))
    .on("td", cell)
    .on("th", cell)
    .on("ul", list)
    .on("ol", list)
    .on("li", {
      element(element) {
        const current = lists.at(-1);
        const bullet = current?.ordered === true ? `${current.next++}. ` : "- ";
        put(`${LINE}${"  ".repeat(Math.max(0, lists.length - 1))}${bullet}`);
        element.onEndTag(() => put(LINE));
      },
    })
    .on("br", { element: () => put(LINE) })
    .on("hr", { element: () => put(BLANK) })
    .on("img", {
      element(element) {
        const alt = element.getAttribute("alt") ?? "";
        if (alt !== "") put(`[image: ${unescaped(alt)}]`);
      },
    })
    .on("a", {
      element(element) {
        const href = unescaped(element.getAttribute("href") ?? "");
        const from = out.length;
        element.onEndTag(() => {
          const words = unescaped(out.slice(from).join("")).trim();
          const address = href.replace(/^mailto:/i, "");
          const same = words === address || `https://${words}` === address.replace(/\/$/, "");
          if (/^(https?:|mailto:)/i.test(href) && !same)
            put(words === "" ? address : ` (${address})`);
        });
      },
    })
    .onDocument({
      text(chunk) {
        if (skipped.depth === 0 && chunk.text !== "") put(chunk.text.replace(/\s+/g, " "));
      },
    })
    .transform(html);
  return tidy(unescaped(out.join("")));
}

/** The marks as line breaks, without the spaces and blank lines they leave over. */
function tidy(text: string): string {
  return text
    .replace(/ *\u0003(?=[ \u0001\u0002]*(?:[\u0001\u0002]|$))/g, "")
    .replace(/[ \u0001\u0002]*\u0003[ \u0001\u0002]*\u0004?[ \u0001\u0002]*/g, " | ")
    .replace(/\u0004/g, "")
    .replace(/ *([\u0001\u0002]) ?(?! )/g, "$1")
    .replace(/[\u0001\u0002]*\u0002[\u0001\u0002]*/g, "\n\n")
    .replace(/\u0001+/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
