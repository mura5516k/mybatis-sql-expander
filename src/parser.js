// Minimal hand-written tokenizer for MyBatis-style dynamic SQL fragments.
// Deliberately does NOT use DOMParser/XML libraries: real mapper XML often
// contains attribute values that are not well-formed XML (e.g. test="a < b"),
// so tags are scanned structurally and attribute values are read literally
// from the opening quote to the next matching quote character.

const TAGS_WITH_ID = new Set(['if', 'where', 'trim', 'foreach', 'choose']);
const VALID_TAGS = new Set(['if', 'where', 'trim', 'foreach', 'choose', 'when', 'otherwise']);

// Thrown for structurally-unrecognized input (an unsupported/unknown tag name,
// including the empty name produced when a bare `<` appears in text content
// outside of an attribute value). Carries a 1-based line/column so a caller
// like a UI can point at the offending spot in the original source.
export class MybatisParseError extends Error {
  constructor(message, offset, src) {
    const { line, column } = offsetToLineColumn(src, offset);
    super(`${message} (line ${line}, column ${column})`);
    this.name = 'MybatisParseError';
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}

function offsetToLineColumn(src, offset) {
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === '\n') {
      line++;
      lastNewline = i;
    }
  }
  return { line, column: offset - lastNewline };
}

export function parseMybatisXml(source) {
  const ctx = {
    src: source,
    counters: { if: 0, where: 0, trim: 0, foreach: 0, choose: 0 },
  };
  const { nodes } = parseNodes(ctx, 0);
  return { type: 'root', children: nodes };
}

function parseNodes(ctx, startPos) {
  const src = ctx.src;
  const nodes = [];
  let pos = startPos;

  while (pos < src.length) {
    const lt = src.indexOf('<', pos);

    if (lt === -1) {
      pushText(nodes, src.slice(pos));
      pos = src.length;
      break;
    }

    if (lt > pos) {
      pushText(nodes, src.slice(pos, lt));
    }
    pos = lt;

    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      pos = end === -1 ? src.length : end + 3;
      continue;
    }

    if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      const contentEnd = end === -1 ? src.length : end;
      const content = src.slice(pos + 9, contentEnd);
      if (content) nodes.push({ type: 'text', value: content });
      pos = end === -1 ? src.length : end + 3;
      continue;
    }

    if (src.startsWith('</', pos)) {
      const end = src.indexOf('>', pos);
      pos = end === -1 ? src.length : end + 1;
      return { nodes, pos };
    }

    const tagStart = pos;
    const open = parseOpenTag(src, pos);
    if (!VALID_TAGS.has(open.tagName)) {
      throw new MybatisParseError(`Unsupported tag: <${open.tagName}>`, tagStart, src);
    }
    const id = TAGS_WITH_ID.has(open.tagName)
      ? `${open.tagName}:${ctx.counters[open.tagName]++}`
      : null;

    let children = [];
    if (open.selfClosing) {
      pos = open.pos;
    } else {
      const result = parseNodes(ctx, open.pos);
      children = result.nodes;
      pos = result.pos;
    }

    nodes.push(buildNode(open.tagName, open.attrs, id, children));
  }

  return { nodes, pos };
}

function pushText(nodes, raw) {
  if (!raw) return;
  nodes.push({ type: 'text', value: decodeEntities(raw) });
}

// pos points at the '<' of an opening tag (not a closing tag).
function parseOpenTag(src, pos) {
  let i = pos + 1;
  const nameStart = i;
  while (i < src.length && !/[\s/>]/.test(src[i])) i++;
  const tagName = src.slice(nameStart, i);

  const attrs = {};
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;

    if (src[i] === '/' && src[i + 1] === '>') {
      return { tagName, attrs, selfClosing: true, pos: i + 2 };
    }
    if (src[i] === '>') {
      return { tagName, attrs, selfClosing: false, pos: i + 1 };
    }
    if (i >= src.length) break;

    const nameStart2 = i;
    while (i < src.length && !/[\s=/>]/.test(src[i])) i++;
    const attrName = src.slice(nameStart2, i);
    if (!attrName) {
      i++;
      continue;
    }

    while (i < src.length && /\s/.test(src[i])) i++;

    let value = '';
    if (src[i] === '=') {
      i++;
      while (i < src.length && /\s/.test(src[i])) i++;
      const quote = src[i];
      if (quote === '"' || quote === "'") {
        i++;
        const closeIdx = src.indexOf(quote, i);
        const valueEnd = closeIdx === -1 ? src.length : closeIdx;
        value = src.slice(i, valueEnd);
        i = closeIdx === -1 ? src.length : closeIdx + 1;
      } else {
        const valueStart = i;
        while (i < src.length && !/[\s/>]/.test(src[i])) i++;
        value = src.slice(valueStart, i);
      }
    }
    attrs[attrName] = decodeEntities(value);
  }

  return { tagName, attrs, selfClosing: false, pos: i };
}

function buildNode(tagName, attrs, id, children) {
  switch (tagName) {
    case 'if':
      return { type: 'if', id, test: attrs.test ?? '', children };
    case 'where':
      return { type: 'where', id, children };
    case 'trim':
      return {
        type: 'trim',
        id,
        prefix: attrs.prefix ?? '',
        suffix: attrs.suffix ?? '',
        prefixOverrides: splitOverrides(attrs.prefixOverrides),
        suffixOverrides: splitOverrides(attrs.suffixOverrides),
        children,
      };
    case 'foreach':
      return {
        type: 'foreach',
        id,
        item: attrs.item ?? null,
        index: attrs.index ?? null,
        collection: attrs.collection ?? '',
        open: attrs.open ?? '',
        close: attrs.close ?? '',
        separator: attrs.separator ?? '',
        children,
      };
    case 'choose': {
      const whens = [];
      let otherwise = null;
      for (const child of children) {
        if (child.type === 'when') {
          whens.push({ index: whens.length, test: child.test, children: child.children });
        } else if (child.type === 'otherwise' && !otherwise) {
          otherwise = { children: child.children };
        }
      }
      return { type: 'choose', id, whens, otherwise };
    }
    case 'when':
      return { type: 'when', test: attrs.test ?? '', children };
    case 'otherwise':
      return { type: 'otherwise', children };
    default:
      throw new Error(`Unsupported tag: <${tagName}>`);
  }
}

function splitOverrides(value) {
  if (!value) return [];
  return value.split('|').filter((s) => s.length > 0);
}

function decodeEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// Flattens the AST (pre-order) into the info a caller needs to build `flags`
// for renderSql: every <if> and <choose> node, in the deterministic id order
// assigned by the parser. <where>/<trim>/<foreach> are included too, purely
// for inspection, since they never require a flag.
export function getNodeIds(ast) {
  const result = [];

  function walkChildren(children) {
    for (const node of children) walk(node);
  }

  function walk(node) {
    switch (node.type) {
      case 'if':
        result.push({ id: node.id, type: 'if', test: node.test });
        walkChildren(node.children);
        break;
      case 'where':
        result.push({ id: node.id, type: 'where' });
        walkChildren(node.children);
        break;
      case 'trim':
        result.push({ id: node.id, type: 'trim' });
        walkChildren(node.children);
        break;
      case 'foreach':
        result.push({ id: node.id, type: 'foreach', collection: node.collection });
        walkChildren(node.children);
        break;
      case 'choose':
        result.push({
          id: node.id,
          type: 'choose',
          whens: node.whens.map((w) => ({ index: w.index, test: w.test })),
          hasOtherwise: !!node.otherwise,
        });
        for (const w of node.whens) walkChildren(w.children);
        if (node.otherwise) walkChildren(node.otherwise.children);
        break;
      default:
        break;
    }
  }

  walkChildren(ast.children);
  return result;
}

const PLACEHOLDER_NAME_RE = /(#|\$)\{\s*([^}]+?)\s*\}/g;

// Walks the AST to find every #{}/${} name a caller needs to supply as a
// top-level param, together with the list of <foreach> nodes. A name bound
// by an ancestor <foreach>'s item/index (i.e. only meaningful inside that
// loop's own scope) is excluded from `params`, since the UI shouldn't ask
// the user to fill it in directly - it comes from the foreach's own array.
export function analyzeParams(ast) {
  const params = new Map();
  const foreachNodes = [];

  function recordPlaceholders(text, scopeNames) {
    PLACEHOLDER_NAME_RE.lastIndex = 0;
    let match;
    while ((match = PLACEHOLDER_NAME_RE.exec(text))) {
      const sigil = match[1];
      const name = match[2].split(',')[0].trim();
      if (scopeNames.has(name)) continue;
      const entry = params.get(name) ?? { name, usedAsHash: false, usedAsDollar: false };
      if (sigil === '#') entry.usedAsHash = true;
      else entry.usedAsDollar = true;
      params.set(name, entry);
    }
  }

  function walkChildren(children, scopeNames) {
    for (const node of children) walk(node, scopeNames);
  }

  function walk(node, scopeNames) {
    switch (node.type) {
      case 'text':
        recordPlaceholders(node.value, scopeNames);
        break;
      case 'if':
      case 'where':
      case 'trim':
        walkChildren(node.children, scopeNames);
        break;
      case 'foreach': {
        foreachNodes.push({
          id: node.id,
          collection: node.collection,
          item: node.item,
          index: node.index,
        });
        const innerScope = new Set(scopeNames);
        if (node.item) innerScope.add(node.item);
        if (node.index) innerScope.add(node.index);
        walkChildren(node.children, innerScope);
        break;
      }
      case 'choose':
        for (const w of node.whens) walkChildren(w.children, scopeNames);
        if (node.otherwise) walkChildren(node.otherwise.children, scopeNames);
        break;
      default:
        break;
    }
  }

  walkChildren(ast.children, new Set());
  return { params: [...params.values()], foreachNodes };
}
