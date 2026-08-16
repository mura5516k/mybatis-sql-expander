import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMybatisXml } from '../src/parser.js';
import { renderSql, rawLiteral } from '../src/renderer.js';

function render(xml, params = {}, flags = {}) {
  return renderSql(parseMybatisXml(xml), params, flags);
}

test('if renders its content when the flag is true', () => {
  const out = render('SELECT 1\n<if test="x">AND a = 1</if>', {}, { 'if:0': true });
  assert.equal(out, 'SELECT 1\nAND a = 1');
});

test('if renders nothing when the flag is false or absent', () => {
  const out = render('SELECT 1\n<if test="x">AND a = 1</if>', {}, { 'if:0': false });
  assert.equal(out, 'SELECT 1');
  const out2 = render('SELECT 1\n<if test="x">AND a = 1</if>');
  assert.equal(out2, 'SELECT 1');
});

test('nested if: outer false hides inner regardless of inner flag', () => {
  const xml = '<if test="outer">A<if test="inner">B</if></if>';
  const out = render(xml, {}, { 'if:0': false, 'if:1': true });
  assert.equal(out, '');
});

test('nested if content assembles correctly depending on which flags are active', () => {
  const xml = '<if test="outer">A<if test="inner">B</if>C</if>';
  const outerOnly = render(xml, {}, { 'if:0': true, 'if:1': false });
  assert.equal(outerOnly, 'AC');
  const bothOn = render(xml, {}, { 'if:0': true, 'if:1': true });
  assert.equal(bothOn, 'ABC');
});

test('where strips a leading AND and adds WHERE', () => {
  const xml = '<where>\n<if test="a">AND name = #{name}</if>\n</where>';
  const out = render(xml, { name: 'Sato' }, { 'if:0': true });
  assert.equal(out, "WHERE name = 'Sato'");
});

test('where strips a leading OR case-insensitively', () => {
  const out = render('<where>\n  or x = 1\n</where>');
  assert.equal(out, 'WHERE x = 1');
});

test('where disappears entirely when its content is empty', () => {
  const out = render('SELECT 1\n<where>\n<if test="a">AND x = 1</if>\n</where>', {}, { 'if:0': false });
  assert.equal(out, 'SELECT 1');
});

test('trim applies prefix/suffix and strips one matching prefixOverrides/suffixOverrides token', () => {
  const xml = '<trim prefix="WHERE " prefixOverrides="AND |OR ">AND name = #{name}</trim>';
  const out = render(xml, { name: 'Sato' });
  assert.equal(out, "WHERE name = 'Sato'");
});

test('trim with multiple prefixOverrides picks whichever one matches', () => {
  const xml = '<trim prefix="WHERE " prefixOverrides="AND |OR ">OR name = #{name}</trim>';
  const out = render(xml, { name: 'Sato' });
  assert.equal(out, "WHERE name = 'Sato'");
});

test('trim disappears when its content is empty', () => {
  const xml = '<trim prefix="WHERE " prefixOverrides="AND |OR "><if test="a">AND x = 1</if></trim>';
  const out = render(xml, {}, { 'if:0': false });
  assert.equal(out, '');
});

test('foreach with 3 elements joins with separator and wraps with open/close', () => {
  const xml = '<foreach item="i" collection="ids" open="(" close=")" separator=",">#{i}</foreach>';
  const out = render(xml, { ids: [1, 2, 3] });
  assert.equal(out, '(1,2,3)');
});

test('foreach with 1 element still applies open/close', () => {
  const xml = '<foreach item="i" collection="ids" open="(" close=")" separator=",">#{i}</foreach>';
  const out = render(xml, { ids: [42] });
  assert.equal(out, '(42)');
});

test('foreach with 0 elements (empty array) renders nothing, including open/close', () => {
  const xml = 'X<foreach item="i" collection="ids" open="(" close=")" separator=",">#{i}</foreach>Y';
  const out = render(xml, { ids: [] });
  assert.equal(out, 'XY');
});

test('foreach with a missing collection is treated as 0 elements', () => {
  const xml = 'X<foreach item="i" collection="ids" open="(" close=")" separator=",">#{i}</foreach>Y';
  const out = render(xml, {});
  assert.equal(out, 'XY');
});

test('foreach exposes the index variable when specified', () => {
  const xml = '<foreach item="v" index="idx" collection="vals" separator=",">#{idx}:#{v}</foreach>';
  const out = render(xml, { vals: ['a', 'b'] });
  assert.equal(out, "0:'a',1:'b'");
});

test('nested foreach: inner loop can reference the outer loop item', () => {
  const xml =
    '<foreach item="outer" collection="groups" separator=";">' +
    '<foreach item="inner" collection="items" separator=",">#{outer}-#{inner}</foreach>' +
    '</foreach>';
  const out = render(xml, { groups: ['g1', 'g2'], items: [1, 2] });
  assert.equal(out, "'g1'-1,'g1'-2;'g2'-1,'g2'-2");
});

test('choose renders the selected when branch', () => {
  const xml = '<choose><when test="a">A</when><when test="b">B</when><otherwise>C</otherwise></choose>';
  const out = render(xml, {}, { 'choose:0': 'when:1' });
  assert.equal(out, 'B');
});

test('choose falls back to otherwise when no when is selected', () => {
  const xml = '<choose><when test="a">A</when><otherwise>C</otherwise></choose>';
  const out = render(xml, {}, {});
  assert.equal(out, 'C');
});

test('choose renders nothing when no when matches and there is no otherwise', () => {
  const xml = '<choose><when test="a">A</when></choose>';
  const out = render(xml, {}, {});
  assert.equal(out, '');
});

test('string params are quoted, and an embedded single quote is escaped by doubling', () => {
  const out = render('name = #{name}', { name: "O'Brien" });
  assert.equal(out, "name = 'O''Brien'");
});

test('numeric and boolean params are embedded unquoted', () => {
  const out = render('a = #{n} AND b = #{flag}', { n: 42, flag: true });
  assert.equal(out, 'a = 42 AND b = true');
});

test('null params render as NULL', () => {
  const out = render('a = #{n}', { n: null });
  assert.equal(out, 'a = NULL');
});

test('undefined params render as NULL', () => {
  const out = render('a = #{n}', {});
  assert.equal(out, 'a = NULL');
});

test('Date params are formatted as YYYY-MM-DD HH:mm:ss and quoted', () => {
  const d = new Date(2026, 0, 5, 9, 3, 7); // 2026-01-05 09:03:07 local
  const out = render('a = #{d}', { d });
  assert.equal(out, "a = '2026-01-05 09:03:07'");
});

test('#{} with a jdbcType modifier ignores everything after the comma', () => {
  const out = render('a = #{name,jdbcType=VARCHAR}', { name: 'x' });
  assert.equal(out, "a = 'x'");
});

test('${} substitutes the raw value with no quoting', () => {
  const out = render('ORDER BY ${col} ${dir}', { col: 'created_at', dir: 'DESC' });
  assert.equal(out, 'ORDER BY created_at DESC');
});

test('rawLiteral embeds text unquoted and exactly as given, no numeric precision loss', () => {
  const out = render('a = #{n}', { n: rawLiteral('123456789012345678901.123456789') });
  assert.equal(out, 'a = 123456789012345678901.123456789');
});

test('rawLiteral is distinct from a plain string param (which would be quoted)', () => {
  const raw = render('a = #{n}', { n: rawLiteral('42') });
  assert.equal(raw, 'a = 42');
  const str = render('a = #{n}', { n: '42' });
  assert.equal(str, "a = '42'");
});

test('${} with a null/undefined value renders as empty string', () => {
  const out = render('X${maybe}Y', {});
  assert.equal(out, 'XY');
});

test('formatting cleanup removes blank lines left behind by removed tags and trailing whitespace', () => {
  const xml = [
    'SELECT * FROM users',
    'WHERE 1=1',
    '<if test="name != null">',
    '  AND name LIKE #{name}',
    '</if>',
    '<if test="ids != null">',
    '  AND id IN',
    '  <foreach item="i" collection="ids" open="(" close=")" separator=",">',
    '    #{i}',
    '  </foreach>',
    '</if>',
  ].join('\n');
  const out = render(xml, { name: 'Sato', ids: [1, 2, 3] }, { 'if:0': true, 'if:1': true });
  assert.equal(
    out,
    ["SELECT * FROM users", "WHERE 1=1", "  AND name LIKE 'Sato'", '  AND id IN', '  (1,2,3)'].join('\n')
  );
});
