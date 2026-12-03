import assert from "node:assert/strict";
import test from "node:test";
import { codePages, fieldPages, manualPages, sameSelection } from "./paperLayout.ts";

test("uses each allowed density for line numbering and every submitted code row", () => {
  for (let density = 50; density <= 65; density++) {
    for (const count of [0, 1, density, density + 1, density * 59 + 1, density * 60]) {
      const lines = Array.from({ length: count }, (_, index) => String(index + 1));
      const pages = codePages(lines, density);
      assert.equal(pages.length, Math.ceil(count / density));
      assert.deepEqual(pages.flatMap(page => page.code), lines);
      assert.ok(pages.every((page, i) => page.linesPerPage === density && page.firstLine === 1 + i * density));
    }
  }
  for (const invalid of [0, 49, 66, 50.5, NaN]) assert.throws(() => codePages(["line"], invalid), RangeError);
});

test("changing source order or adding/removing a file makes the saved preview stale", () => {
  assert.equal(sameSelection(["a", "b"], ["a", "b"]), true);
  assert.equal(sameSelection(["a", "b"], ["b", "a"]), false);
  assert.equal(sameSelection(["a", "b"], ["a"]), false);
});

test("long Chinese fields and paragraphs fit across sheets without losing characters", () => {
  const value = "登记软件与实际操作步骤".repeat(1000);
  const form = fieldPages([["软件的主要功能", value]]);
  const manual = manualPages(value);
  for (const pages of [form, manual]) {
    assert.ok(pages.length > 2);
    assert.ok(pages.every(rows => rows.reduce((sum, row) => sum + row.height, 0) <= 612));
    assert.equal(pages.flat().map(row => row.text.replaceAll("\n", "")).join(""), value);
  }
});

test("matches local screenshot slots in manifest order, preserves unmatched slots and never loads Markdown URLs", () => {
  const id = "a".repeat(32);
  const thumbnail = { id, name: "screen.png", exists: true, previewUrl: "data:image/png;base64,AAAA" };
  const rows = manualPages([
    "前文【截图预留：起始操作】后文",
    "【截图预留：第二步】",
    `![复核插图](../截图/${id}.png)`,
    "![外部图](https://example.invalid/image.png)",
    "```text", "【截图预留：字面文本】", "```"
  ].join("\n"), [thumbnail]).flat();
  assert.deepEqual(rows.filter(row => row.kind === "image").map(row => row.text), ["起始操作", "复核插图"]);
  assert.ok(rows.some(row => row.kind === "literal" && row.text === "【截图预留：字面文本】"));
  assert.ok(rows.some(row => row.kind === "caption" && row.text === "【截图预留：第二步】"));
  assert.ok(rows.every(row => !row.imageUrl || row.imageUrl === thumbnail.previewUrl));
  for (const previewUrl of ["file:///C:/unrelated.png", "file://remote/secret.png", "data:image/svg+xml;base64,AAAA", "https://example.invalid/x.png"]) {
    assert.equal(manualPages("【截图预留：内容】", [{ ...thumbnail, previewUrl }]).flat()[0].kind, "caption");
  }
});
