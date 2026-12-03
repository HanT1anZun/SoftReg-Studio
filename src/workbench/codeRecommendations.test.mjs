import test from 'node:test';
import assert from 'node:assert/strict';
import { matchCodeRecommendations } from './codeRecommendations.ts';

const candidates = new Map(['src/入口.ts', 'src/report.ts'].map(path => [path, { path, lines: 8 }]));

test('only exact current candidate paths with a nonblank reason become visible recommendations', () => {
  const raw = [
    { path: 'README.md', reason: '文档' },
    { path: 'src/report.ts', reason: '  ' },
    { path: 'src/REPORT.ts', reason: '不同大小写' },
    { path: 'src\\report.ts', reason: '不同路径分隔符' },
    { path: ' src/report.ts', reason: '路径不同' },
    { path: 'src/入口.ts', reason: ' 处理登记入口。 ' },
    { path: 'src/report.ts', reason: '生成报表。' },
    { path: 'src/入口.ts', reason: '重复条目' },
    { path: 'src/removed.ts', reason: '已移出项目' },
  ];
  assert.deepEqual([...matchCodeRecommendations(raw, candidates)], [
    ['src/入口.ts', '处理登记入口。'], ['src/report.ts', '生成报表。'],
  ]);
});

test('old projects, empty suggestions, malformed rows and empty candidate sets need no migration', () => {
  for (const raw of [undefined, null, {}, [], 'src/report.ts', [null, 2, {}, { path: 3, reason: 'x' }, { path: 'src/report.ts', reason: 4 }]]) {
    assert.equal(matchCodeRecommendations(raw, candidates).size, 0);
  }
  assert.equal(matchCodeRecommendations([{ path: 'src/report.ts', reason: '生成报表。' }], new Map()).size, 0);
});
