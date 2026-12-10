import test from "node:test";
import assert from "node:assert/strict";
import * as css from "css-tree";
import { compileNodeCss, validateNodeCss } from "../shared/canvas-node-css.mjs";

test("declarations override defaults only on the selected canvas node", () => {
  const output = compileNodeCss(
    "focus.name",
    "color: red; font-size: 24px; --ink: #fff;",
  );
  assert.match(output, /^\.overlay-stage \[data-ui-node="focus.name"\]/);
  assert.match(output, /color:red!important/);
  assert.match(output, /font-size:24px!important/);
  assert.match(output, /--ink:#fff!important/);
  assert.equal(compileNodeCss("focus.name", ""), "");
});
test("nested selectors and conditions remain contained in the same node", () => {
  const output = compileNodeCss(
    "scoreboard",
    "color:red;&:hover{opacity:.5}& .name,.label + .value{font-weight:700}@media(min-width:600px){font-size:20px}@supports(display:grid){& > span{display:grid}}",
  );
  const tree = css.parse(output);
  css.walk(tree, (node) => {
    if (node.type === "Rule") {
      node.prelude.children.forEach((selector) =>
        assert.ok(
          css
            .generate(selector)
            .startsWith(
              '.overlay-stage [data-ui-node="scoreboard"][data-ui-node="scoreboard"][data-ui-node="scoreboard"]',
            ),
        ),
      );
      node.block.children.forEach((child) => {
        if (child.type === "Declaration") assert.equal(child.important, true);
      });
    }
  });
  assert.match(output, /@media/);
  assert.match(output, /@supports/);
});
test("CSS cannot escape the selector scope, import rules, execute expressions or load remote URLs", () => {
  for (const source of [
    "}body{color:red}/*",
    "& + .other{color:red}",
    "& ~ *{opacity:0}",
    "html{color:red}",
    ":root{color:red}",
    "&:is(& + .other){color:red}",
    '@import "https://example.com/x.css";',
    "@font-face{font-family:x;src:url(/uploads/x.woff2)}",
    "@keyframes spin{to{opacity:0}}",
    "@layer x{color:red}",
    "behavior:url(/uploads/a.htc)",
    "-moz-binding:url(/uploads/a.xml)",
    "width:expression(alert(1))",
    "background:url(https://evil.example/x.png)",
    "background:url(//evil.example/x.png)",
    "background:url(data:text/html,hi)",
    'background:image-set("https://evil.example/x.png" 1x)',
    "background:url(/uploads/../private.png)",
    "background:url(/uploads/%2e%2e/private.png)",
    "color:red;<script>alert(1)</script>",
  ])
    assert.throws(() => validateNodeCss(source), undefined, source);
  assert.throws(() => compileNodeCss('focus"] body', "color:red"));
});
test("invalid drafts fail validation while local assets and common functions are accepted", () => {
  for (const source of [
    "color:",
    "color:???",
    "&:hover{background:",
    "font-size:potato",
  ])
    assert.throws(() => validateNodeCss(source));
  for (const source of [
    'background: url("/uploads/asset.png") center/cover;',
    "font-size:clamp(12px, 2vw, 30px);",
    "color:var(--team);",
    ".name{letter-spacing:1px}",
  ])
    assert.equal(validateNodeCss(source), source.trim());
  assert.throws(() => validateNodeCss(" ".repeat(20481)), /20 KiB/);
});
