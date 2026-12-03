import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { analysisRequest } from "./evidence.ts";
import { changes, draftFrom } from "./types.ts";

const provider = { id: "local", revision: "first", name: "测试模型", baseUrl: "http://localhost:3100", model: "fixture", isDefault: true, status: "connected" };
const evidence = [{ path: "docs/业务.md", text: "\ufeff第一行\r\n第二行  \n" }, { path: "src/app.ts", text: "unselected" }];

test("analysis binds exact UTF-8 bytes and the previewed provider revision without including unselected evidence", async () => {
  const expected = createHash("sha256").update(evidence[0].text, "utf8").digest("hex");
  assert.deepEqual(await analysisRequest(provider, evidence, [evidence[0].path]), {
    paths: [evidence[0].path], providerId: provider.id, providerRevision: provider.revision, evidenceHashes: { [evidence[0].path]: expected },
  });
  const refreshed = await analysisRequest({ ...provider, revision: "second" }, [{ ...evidence[0], text: evidence[0].text.trim() }], [evidence[0].path]);
  assert.notEqual(refreshed.evidenceHashes[evidence[0].path], expected);
  assert.equal(refreshed.providerRevision, "second");
});

test("analysis rejects missing, ambiguous, unselected or untested preview inputs", async () => {
  for (const candidate of [null, { ...provider, revision: "" }, { ...provider, isDefault: false }, { ...provider, status: "untested" }]) {
    await assert.rejects(analysisRequest(candidate, evidence, [evidence[0].path]));
  }
  await assert.rejects(analysisRequest(provider, evidence, []));
  await assert.rejects(analysisRequest(provider, evidence, ["missing"]));
  await assert.rejects(analysisRequest(provider, [evidence[0], evidence[0]], [evidence[0].path]));
});

test("a legacy material view starts at 56 without writing overrides, changed fields and calibration save independently", () => {
  const project = { path: "local", manual: "", fields: { "软件全称": "测试", "版本号": "V1" }, business: null, screenshotMethod: "skip", selectedFiles: [], confirmations: {}, files: [] };
  const draft = draftFrom(project);
  assert.equal(draft.codeLinesPerPage, 56);
  assert.deepEqual(changes(project, draft), {});
  assert.deepEqual(changes(project, { ...draft, codeLinesPerPage: 65, fields: { ...draft.fields, "版本号": "V2" } }), {
    codeLinesPerPage: 65, fields: { "版本号": "V2" },
  });
});
