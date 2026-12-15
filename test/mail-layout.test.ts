import { describe, expect, test } from "bun:test";
import { mailText, styledMail, tooWide } from "../mail-layout";

const TABLE =
  '<table><tr><th>Voucher</th><th align="right">Amount</th></tr><tr><td>A212</td><td align="right">4,980 kr</td></tr></table>';

describe("mailText", () => {
  test("keeps table cells apart, one row a line", () => {
    expect(mailText(`<p>Here:</p>${TABLE}<p>Bye</p>`)).toBe(
      "Here:\n\nVoucher | Amount\nA212 | 4,980 kr\n\nBye",
    );
  });
  test("numbers and bullets, a start kept, source line breaks not", () => {
    expect(
      mailText(
        "<p>Do\n  this:</p>\n<ol>\n <li>One</li>\n <li><p>Two</p></li>\n</ol><ol start='3'><li>Three</li></ol><ul><li>a</li><li>b</li></ul>",
      ),
    ).toBe("Do this:\n\n1. One\n2. Two\n\n3. Three\n\n- a\n- b");
  });
  test("a link is its words and address, or the address alone", () => {
    expect(
      mailText(
        '<p>See <a href="https://a.example/x?a=1&amp;b=2">the list</a>, <a href="https://b.example">b.example</a> and <a href="mailto:a@b.example">a@b.example</a>.</p>',
      ),
    ).toBe("See the list (https://a.example/x?a=1&b=2), b.example and a@b.example.");
  });
  test("entities, br, a picture, empty cells, no style text", () => {
    expect(
      mailText(
        '<style>p{}</style><p>R&auml;ksm&ouml;rg&aring;s &amp; 5 &lt; 6<br>Jonas</p><p><img alt="pool" src="cid:x"></p><table><tr><td></td><td>b</td></tr></table>',
      ),
    ).toBe("Räksmörgås & 5 < 6\nJonas\n\n[image: pool]\n\n| b");
  });
});

describe("styledMail", () => {
  test("styles plain tags, keeps align, puts the space after a table on the next block", () => {
    const out = styledMail(`${TABLE}<p>Bye</p>`);
    expect(out).toContain(
      '<table style="border-collapse:collapse" cellspacing="0" cellpadding="0">',
    );
    expect(out).toContain("line-height:1.45;text-align:right");
    expect(out).toContain('<p style="margin:14px 0 12px 0;');
  });
  test("leaves a tag with its own style alone", () => {
    expect(styledMail('<p style="color:red">x</p>')).toContain('<p style="color:red">x</p>');
  });
});

test("a table of five columns is refused, one of four is not", () => {
  const row = (n: number) => `<table><tr>${"<td>x</td>".repeat(n)}</tr></table>`;
  expect(tooWide(row(4))).toBeNull();
  expect(tooWide(row(5))).toContain("5 columns");
});
