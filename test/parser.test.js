import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMybatisXml, getNodeIds } from '../src/parser.js';

test('plain text with no tags parses to a single text node', () => {
  const ast = parseMybatisXml('SELECT * FROM users');
  assert.equal(ast.type, 'root');
  assert.equal(ast.children.length, 1);
  assert.equal(ast.children[0].type, 'text');
  assert.equal(ast.children[0].value, 'SELECT * FROM users');
});

test('if tag captures test attribute as a raw string and gets a deterministic id', () => {
  const ast = parseMybatisXml('<if test="name != null">AND name = #{name}</if>');
  const ifNode = ast.children[0];
  assert.equal(ifNode.type, 'if');
  assert.equal(ifNode.id, 'if:0');
  assert.equal(ifNode.test, 'name != null');
  assert.equal(ifNode.children[0].value, 'AND name = #{name}');
});

test('sibling if tags are numbered in document order', () => {
  const ast = parseMybatisXml('<if test="a">A</if><if test="b">B</if>');
  assert.equal(ast.children[0].id, 'if:0');
  assert.equal(ast.children[1].id, 'if:1');
});

test('nested if tags are numbered outer-first (pre-order)', () => {
  const ast = parseMybatisXml('<if test="outer"><if test="inner">X</if></if>');
  const outer = ast.children[0];
  assert.equal(outer.id, 'if:0');
  assert.equal(outer.test, 'outer');
  const inner = outer.children[0];
  assert.equal(inner.id, 'if:1');
  assert.equal(inner.test, 'inner');
});

test('where tag parses its children and gets an id', () => {
  const ast = parseMybatisXml('<where><if test="x">AND x = 1</if></where>');
  const whereNode = ast.children[0];
  assert.equal(whereNode.type, 'where');
  assert.equal(whereNode.id, 'where:0');
  assert.equal(whereNode.children[0].type, 'if');
});

test('trim tag parses prefix/suffix and splits overrides on pipe without trimming tokens', () => {
  const ast = parseMybatisXml(
    '<trim prefix="WHERE " prefixOverrides="AND |OR " suffix=" END" suffixOverrides="AND|OR">body</trim>'
  );
  const trimNode = ast.children[0];
  assert.equal(trimNode.type, 'trim');
  assert.equal(trimNode.prefix, 'WHERE ');
  assert.equal(trimNode.suffix, ' END');
  assert.deepEqual(trimNode.prefixOverrides, ['AND ', 'OR ']);
  assert.deepEqual(trimNode.suffixOverrides, ['AND', 'OR']);
});

test('trim with no overrides attributes yields empty arrays', () => {
  const ast = parseMybatisXml('<trim prefix="WHERE ">body</trim>');
  const trimNode = ast.children[0];
  assert.deepEqual(trimNode.prefixOverrides, []);
  assert.deepEqual(trimNode.suffixOverrides, []);
});

test('foreach tag parses item/index/collection/open/close/separator', () => {
  const ast = parseMybatisXml(
    '<foreach item="i" index="idx" collection="ids" open="(" close=")" separator=",">#{i}</foreach>'
  );
  const node = ast.children[0];
  assert.equal(node.type, 'foreach');
  assert.equal(node.id, 'foreach:0');
  assert.equal(node.item, 'i');
  assert.equal(node.index, 'idx');
  assert.equal(node.collection, 'ids');
  assert.equal(node.open, '(');
  assert.equal(node.close, ')');
  assert.equal(node.separator, ',');
});

test('nested foreach tags are numbered outer-first', () => {
  const ast = parseMybatisXml(
    '<foreach item="g" collection="groups"><foreach item="i" collection="items">#{i}</foreach></foreach>'
  );
  const outer = ast.children[0];
  assert.equal(outer.id, 'foreach:0');
  const inner = outer.children[0];
  assert.equal(inner.id, 'foreach:1');
});

test('choose/when/otherwise are folded into a single choose node with local when indexes', () => {
  const ast = parseMybatisXml(
    '<choose><when test="a = 1">A</when><when test="b = 2">B</when><otherwise>C</otherwise></choose>'
  );
  const chooseNode = ast.children[0];
  assert.equal(chooseNode.type, 'choose');
  assert.equal(chooseNode.id, 'choose:0');
  assert.equal(chooseNode.whens.length, 2);
  assert.equal(chooseNode.whens[0].index, 0);
  assert.equal(chooseNode.whens[0].test, 'a = 1');
  assert.equal(chooseNode.whens[1].index, 1);
  assert.equal(chooseNode.whens[1].test, 'b = 2');
  assert.ok(chooseNode.otherwise);
  assert.equal(chooseNode.otherwise.children[0].value, 'C');
});

test('choose without otherwise leaves otherwise null', () => {
  const ast = parseMybatisXml('<choose><when test="a">A</when></choose>');
  assert.equal(ast.children[0].otherwise, null);
});

test('whitespace text between when/otherwise tags inside choose is discarded from the model', () => {
  const ast = parseMybatisXml(`
    <choose>
      <when test="a">A</when>
      <otherwise>B</otherwise>
    </choose>
  `);
  const chooseNode = ast.children.find((n) => n.type === 'choose');
  assert.equal(chooseNode.whens.length, 1);
  assert.ok(chooseNode.otherwise);
});

test('CDATA content is kept as literal text, including angle brackets', () => {
  const ast = parseMybatisXml('<if test="a < b">AND id <![CDATA[< 10 AND x > 1]]></if>');
  const ifNode = ast.children[0];
  assert.equal(ifNode.test, 'a < b');
  const text = ifNode.children.map((c) => c.value).join('');
  assert.equal(text, 'AND id < 10 AND x > 1');
});

test('comments are discarded', () => {
  const ast = parseMybatisXml('SELECT 1 <!-- this is a comment --> FROM dual');
  const text = ast.children.map((c) => c.value).join('');
  assert.equal(text, 'SELECT 1  FROM dual');
});

test('malformed attribute value containing a raw < is parsed without breaking the tag scan', () => {
  // The `<` here is only inside the (unquoted-XML-wise) attribute value; MyBatis
  // mapper text content itself is expected to stay well-formed (use &lt; or CDATA).
  const ast = parseMybatisXml('<if test="a < b AND c > d">AND flag = 1</if><if test="e">E</if>');
  assert.equal(ast.children.length, 2);
  assert.equal(ast.children[0].test, 'a < b AND c > d');
  assert.equal(ast.children[0].children[0].value, 'AND flag = 1');
  assert.equal(ast.children[1].id, 'if:1');
  assert.equal(ast.children[1].test, 'e');
});

test('getNodeIds lists if and choose nodes with the info needed to build flags', () => {
  const ast = parseMybatisXml(
    '<if test="a">A</if><choose><when test="b">B</when><otherwise>C</otherwise></choose>'
  );
  const ids = getNodeIds(ast);
  const ifEntry = ids.find((e) => e.id === 'if:0');
  assert.equal(ifEntry.type, 'if');
  assert.equal(ifEntry.test, 'a');
  const chooseEntry = ids.find((e) => e.id === 'choose:0');
  assert.equal(chooseEntry.type, 'choose');
  assert.deepEqual(chooseEntry.whens, [{ index: 0, test: 'b' }]);
  assert.equal(chooseEntry.hasOtherwise, true);
});

test('getNodeIds also lists where/trim/foreach ids (no flags needed, but useful for inspection)', () => {
  const ast = parseMybatisXml(
    '<where><if test="a">A</if></where><trim prefix="X">x</trim><foreach item="i" collection="ids">#{i}</foreach>'
  );
  const ids = getNodeIds(ast).map((e) => e.id);
  assert.deepEqual(ids, ['where:0', 'if:0', 'trim:0', 'foreach:0']);
});

test('unsupported tags raise a clear error', () => {
  assert.throws(() => parseMybatisXml('<bind name="x" value="y"/>'), /Unsupported tag: <bind>/);
});
