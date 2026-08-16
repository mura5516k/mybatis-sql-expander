import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMybatisXml, MybatisParseError, analyzeParams } from '../src/parser.js';

test('MybatisParseError reports the 1-based line/column of the offending tag', () => {
  const xml = 'SELECT 1\n<bind name="x" value="y"/>';
  assert.throws(
    () => parseMybatisXml(xml),
    (err) => {
      assert.ok(err instanceof MybatisParseError);
      assert.equal(err.line, 2);
      assert.equal(err.column, 1);
      assert.match(err.message, /Unsupported tag: <bind>.*line 2, column 1/);
      return true;
    }
  );
});

test('MybatisParseError also fires (with a position) for a bare < in text content', () => {
  // Only attribute values may safely contain a literal <; a bare < in text
  // is genuinely ambiguous and gets reported as an (empty-named) unsupported tag.
  const xml = 'SELECT * FROM t WHERE id < 10';
  assert.throws(
    () => parseMybatisXml(xml),
    (err) => {
      assert.ok(err instanceof MybatisParseError);
      assert.equal(err.line, 1);
      assert.equal(err.column, 26);
      return true;
    }
  );
});

test('analyzeParams collects #{} and ${} names used at the top level', () => {
  const ast = parseMybatisXml('SELECT * FROM users WHERE name = #{name} AND col = ${col}');
  const { params } = analyzeParams(ast);
  assert.deepEqual(
    params.map((p) => p.name).sort(),
    ['col', 'name']
  );
  const name = params.find((p) => p.name === 'name');
  assert.equal(name.usedAsHash, true);
  assert.equal(name.usedAsDollar, false);
  const col = params.find((p) => p.name === 'col');
  assert.equal(col.usedAsDollar, true);
  assert.equal(col.usedAsHash, false);
});

test('analyzeParams excludes names bound by an ancestor foreach item/index', () => {
  const xml =
    '<foreach item="i" index="idx" collection="ids" separator=",">#{idx}:#{i}</foreach> AND owner = #{owner}';
  const ast = parseMybatisXml(xml);
  const { params, foreachNodes } = analyzeParams(ast);
  assert.deepEqual(
    params.map((p) => p.name).sort(),
    ['owner']
  );
  assert.equal(foreachNodes.length, 1);
  assert.equal(foreachNodes[0].collection, 'ids');
  assert.equal(foreachNodes[0].item, 'i');
  assert.equal(foreachNodes[0].index, 'idx');
});

test('analyzeParams still reports the outer name once the foreach scope ends', () => {
  const xml = '<foreach item="i" collection="ids">#{i}</foreach> AND i = #{i}';
  const { params } = analyzeParams(parseMybatisXml(xml));
  // The second #{i} is outside the foreach, so it IS a top-level param.
  assert.deepEqual(
    params.map((p) => p.name),
    ['i']
  );
});

test('analyzeParams lists foreach nodes in document order, nested included', () => {
  const xml =
    '<foreach item="g" collection="groups">' +
    '<foreach item="x" collection="items">#{x}</foreach>' +
    '</foreach>';
  const { foreachNodes } = analyzeParams(parseMybatisXml(xml));
  assert.deepEqual(
    foreachNodes.map((f) => f.collection),
    ['groups', 'items']
  );
});

test('analyzeParams ignores test attribute strings (never scanned for placeholders)', () => {
  const xml = '<if test="#{fake} != null">AND x = #{real}</if>';
  const { params } = analyzeParams(parseMybatisXml(xml));
  assert.deepEqual(
    params.map((p) => p.name),
    ['real']
  );
});

test('analyzeParams reaches placeholders inside both if and choose branches regardless of selection', () => {
  const xml =
    '<if test="a">AND x = #{x}</if>' +
    '<choose><when test="b">AND y = #{y}</when><otherwise>AND z = #{z}</otherwise></choose>';
  const { params } = analyzeParams(parseMybatisXml(xml));
  assert.deepEqual(
    params.map((p) => p.name).sort(),
    ['x', 'y', 'z']
  );
});
