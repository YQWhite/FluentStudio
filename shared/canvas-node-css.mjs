import * as css from "css-tree";

const MAX_BYTES = 20 * 1024;
const nameOf = (name) => css.ident.decode(String(name)).toLowerCase();
const fail = (message) => {
  throw new Error(message);
};
const localUrl = (value) => {
  let decoded = String(value).trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return false;
  }
  return (
    /^\/(assets|uploads)\/[\w./% #@()-]+$/.test(decoded) &&
    !decoded.includes("..") &&
    !decoded.includes("\\") &&
    !decoded.includes("//")
  );
};

function parseSource(source) {
  if (typeof source !== "string") fail("CSS 必须是文本");
  if (new TextEncoder().encode(source).length > MAX_BYTES)
    fail("CSS 不能超过 20 KiB");
  if (/<\/?(?:style|script)\b/i.test(source)) fail("这里只能填写 CSS");
  let tree;
  try {
    tree = css.parse("&{" + source + "}", {
      positions: true,
      parseCustomProperty: true,
    });
  } catch (error) {
    fail(`CSS 语法错误：${error.message}`);
  }
  if (
    tree.children.size !== 1 ||
    tree.children.first.type !== "Rule" ||
    css.generate(tree.children.first.prelude) !== "&"
  )
    fail("CSS 不能跳出当前元素");
  let rules = 0,
    nodes = 0;
  function block(current, depth, scopeCount = 1) {
    if (depth > 12) fail("CSS 嵌套过深");
    const children = [];
    current.children.forEach((node) => {
      if (node.type === "Raw") {
        // CSSTree's nesting parser requires & for nested selectors. A complete
        // relative stylesheet such as `.label {...}` is parsed separately, then
        // scoped by exactly the same AST rules as an explicit `& .label` rule.
        let nested;
        try {
          nested = css.parse(node.value, {
            positions: true,
            parseCustomProperty: true,
            onParseError: (error) => {
              throw error;
            },
          });
        } catch (error) {
          fail(`CSS 语法错误：${error.message}`);
        }
        nested.children.forEach((item) => {
          if (!["Rule", "Atrule"].includes(item.type)) fail("CSS 声明不完整");
          children.push(item);
        });
      } else children.push(node);
    });
    current.children = new css.List();
    for (const node of children) {
      if (++rules > 400) fail("CSS 规则过多");
      if (node.type === "Rule") {
        if (!node.block || node.prelude?.type !== "SelectorList")
          fail("选择器无效");
        validateSelectors(node.prelude);
        const nextScopeCount = scopeCount * node.prelude.children.size;
        if (nextScopeCount > 128) fail("组合选择器过多");
        block(node.block, depth + 1, nextScopeCount);
      } else if (node.type === "Atrule") {
        if (
          !["media", "supports"].includes(nameOf(node.name)) ||
          !node.prelude ||
          !node.block
        )
          fail("仅支持 @media 和 @supports 条件规则");
        block(node.block, depth + 1, scopeCount);
      } else if (node.type === "Declaration") {
        const property = nameOf(node.property);
        if (["behavior", "-moz-binding", "binding"].includes(property))
          fail("不支持该 CSS 属性");
        if (!property.startsWith("--")) {
          const result = css.lexer.matchProperty(property, node.value);
          if (
            result.error &&
            !/Matching for a tree with var\(\) is not supported/.test(
              result.error.message,
            )
          )
            fail(
              `${node.property}：${result.error.rawMessage || result.error.message}`,
            );
        }
      } else fail("CSS 规则不完整");
      current.children.appendData(node);
    }
  }
  block(tree.children.first.block, 0);
  css.walk(tree, (node) => {
    if (++nodes > 6000) fail("CSS 内容过于复杂");
    if (node.type === "Raw") fail("CSS 语法不完整或不受支持");
    if (node.type === "Url" && !localUrl(node.value))
      fail("图片和字体只能使用本地 /assets/ 或 /uploads/ 地址");
    if (
      node.type === "Function" &&
      ["expression", "url", "image-set", "-webkit-image-set", "paint"].includes(
        nameOf(node.name),
      )
    )
      fail("不支持该 CSS 函数");
    if (node.type === "Function" && nameOf(node.name) === "var") {
      const first = node.children.first;
      if (
        first?.type !== "Identifier" ||
        !css.ident.decode(first.name).startsWith("--")
      )
        fail("var() 必须引用自定义属性名");
    }
    if (
      node.type === "String" &&
      /^(?:[a-z][\w+.-]*:|\/\/)/i.test(node.value.trim())
    )
      fail("CSS 中不能引用外部地址");
  });
  return tree.children.first.block;
}

function validateSelectors(prelude) {
  if (prelude.children.size > 16) fail("单条规则的选择器过多");
  prelude.children.forEach((selector) => {
    if (selector.type !== "Selector") fail("选择器无效");
    const parts = selector.children.toArray();
    let descendant =
      parts[0]?.type !== "NestingSelector" && parts[0]?.type !== "Combinator";
    parts.forEach((part, index) => {
      if (part.type === "NestingSelector" && index !== 0)
        fail("& 只能位于选择器开头");
      if (part.type === "Combinator") {
        if (["+", "~", "||"].includes(part.name) && !descendant)
          fail("选择器不能影响当前元素以外的同级元素");
        if ([" ", ">"].includes(part.name)) descendant = true;
      }
    });
    css.walk(selector, (part) => {
      if (
        part.type === "TypeSelector" &&
        ["html", "body"].includes(nameOf(part.name))
      )
        fail("不能使用全局页面选择器");
      if (
        part.type === "PseudoClassSelector" &&
        ["root", "host", "host-context", "global", "scope"].includes(
          nameOf(part.name),
        )
      )
        fail("不能使用全局页面选择器");
      if (part.type === "NestingSelector" && part !== parts[0])
        fail("& 只能位于选择器开头");
      if (part.type === "Raw") fail("选择器不完整");
    });
  });
}

export function validateNodeCss(source) {
  parseSource(source);
  return source.trim();
}

export function canvasCssAssetReferences(source) {
  const references = [];
  css.walk(parseSource(source), { visit: "Url", enter: (node) => references.push(node.value.trim()) });
  return references;
}

// 将样式限定在当前图层内，避免编辑一个元素时影响整张画布。
export function compileNodeCss(id, source) {
  if (typeof id !== "string" || !/^[a-z][\w.-]{0,159}$/i.test(id))
    fail("画布元素标识无效");
  const block = parseSource(source);
  // Repeated attributes increase specificity without widening the target.
  const anchor = `.overlay-stage [data-ui-node="${id}"][data-ui-node="${id}"][data-ui-node="${id}"]`;
  function emit(current, scopes) {
    let output = "",
      declarations = "";
    const flush = () => {
      if (declarations) {
        output += scopes.join(",") + "{" + declarations + "}";
        declarations = "";
      }
    };
    current.children.forEach((node) => {
      if (node.type === "Declaration") {
        node.important = true;
        declarations += css.generate(node) + ";";
        return;
      }
      flush();
      if (node.type === "Rule") {
        const next = [];
        node.prelude.children.forEach((selector) => {
          const text = css.generate(selector);
          for (const scope of scopes)
            next.push(
              text.startsWith("&") ? scope + text.slice(1) : scope + " " + text,
            );
        });
        if (next.length > 128) fail("组合选择器过多");
        output += emit(node.block, next);
      } else
        output +=
          "@" +
          nameOf(node.name) +
          " " +
          css.generate(node.prelude) +
          "{" +
          emit(node.block, scopes) +
          "}";
    });
    flush();
    return output;
  }
  return emit(block, [anchor]);
}
