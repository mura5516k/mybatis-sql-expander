// Renders a parsed MyBatis-fragment AST (see parser.js) into plain SQL text.
// `flags` decides which <if>/<choose> branches are active (the caller must
// evaluate the OGNL-ish `test` strings itself; this module never does).

export function renderSql(ast, params = {}, flags = {}) {
  const raw = renderNodes(ast.children, params, flags, {});
  return cleanupFormatting(raw);
}

function renderNodes(nodes, params, flags, scope) {
  let out = '';
  for (const node of nodes) out += renderNode(node, params, flags, scope);
  return out;
}

function renderNode(node, params, flags, scope) {
  switch (node.type) {
    case 'text':
      return substitutePlaceholders(node.value, params, scope);
    case 'if':
      return flags[node.id] ? renderNodes(node.children, params, flags, scope) : '';
    case 'where':
      return renderWhere(node, params, flags, scope);
    case 'trim':
      return renderTrim(node, params, flags, scope);
    case 'foreach':
      return renderForeach(node, params, flags, scope);
    case 'choose':
      return renderChoose(node, params, flags, scope);
    default:
      return '';
  }
}

function renderWhere(node, params, flags, scope) {
  const content = renderNodes(node.children, params, flags, scope).trim();
  if (!content) return '';
  const stripped = content.replace(/^(AND|OR)\s+/i, '');
  return `WHERE ${stripped}`;
}

function renderTrim(node, params, flags, scope) {
  let body = renderNodes(node.children, params, flags, scope).trim();
  if (!body) return '';

  for (const override of node.prefixOverrides) {
    if (body.toUpperCase().startsWith(override.toUpperCase())) {
      body = body.slice(override.length).trimStart();
      break;
    }
  }
  for (const override of node.suffixOverrides) {
    if (body.toUpperCase().endsWith(override.toUpperCase())) {
      body = body.slice(0, body.length - override.length).trimEnd();
      break;
    }
  }

  return `${node.prefix}${body}${node.suffix}`;
}

function renderForeach(node, params, flags, scope) {
  const collection = resolveVar(node.collection, scope, params);
  if (!Array.isArray(collection) || collection.length === 0) return '';

  const parts = collection.map((value, i) => {
    const childScope = { ...scope };
    if (node.item) childScope[node.item] = value;
    if (node.index) childScope[node.index] = i;
    return renderNodes(node.children, params, flags, childScope).trim();
  });

  return `${node.open}${parts.join(node.separator)}${node.close}`;
}

function renderChoose(node, params, flags, scope) {
  const selection = flags[node.id];

  if (typeof selection === 'string' && selection.startsWith('when:')) {
    const when = node.whens[Number(selection.slice('when:'.length))];
    if (when) return renderNodes(when.children, params, flags, scope);
  }
  // No when was validly selected: mirror MyBatis's own semantics, where
  // <otherwise> is the default branch when none of the <when> tests match.
  if (node.otherwise) return renderNodes(node.otherwise.children, params, flags, scope);
  return '';
}

const PLACEHOLDER_RE = /(#|\$)\{\s*([^}]+?)\s*\}/g;

function substitutePlaceholders(text, params, scope) {
  return text.replace(PLACEHOLDER_RE, (match, sigil, rawName) => {
    const name = rawName.split(',')[0].trim();
    const value = resolveVar(name, scope, params);
    if (sigil === '#') return formatLiteral(value);
    return value === undefined || value === null ? '' : String(value);
  });
}

function resolveVar(name, scope, params) {
  if (scope && Object.prototype.hasOwnProperty.call(scope, name)) return scope[name];
  return params ? params[name] : undefined;
}

const RAW_LITERAL = Symbol('rawLiteral');

// Wraps `text` so #{} embeds it verbatim, unquoted. Use this instead of
// converting to a JS `number` when the exact source text must survive
// (e.g. a BigDecimal/Long with more digits than a JS number can hold exactly).
export function rawLiteral(text) {
  return { [RAW_LITERAL]: true, text: String(text) };
}

function formatLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (value && typeof value === 'object' && value[RAW_LITERAL]) return value.text;
  if (value instanceof Date) return `'${formatDate(value)}'`;
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return String(value);
}

function formatDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

// Collapses blank lines left behind by removed tags and strips trailing
// whitespace, without touching each remaining line's leading indentation.
function cleanupFormatting(str) {
  return str
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line) => line.trim().length > 0)
    .join('\n');
}
