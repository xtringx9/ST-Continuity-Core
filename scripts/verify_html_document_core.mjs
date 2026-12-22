import assert from 'node:assert/strict';
import {
    looksLikeHtmlDocument,
    splitHtmlDocument,
    splitHtmlDocuments,
    extractPlainTextFromHtml,
    protectSvgBlocks,
    restoreSvgBlocks,
} from '../src/shared/htmlDocumentCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('looksLikeHtmlDocument detects doctype, html, and head+body', () => {
    assert.equal(looksLikeHtmlDocument('<!DOCTYPE html><html><body>hi</body></html>'), true);
    assert.equal(looksLikeHtmlDocument('<html><body>hi</body></html>'), true);
    assert.equal(looksLikeHtmlDocument('<head></head><body>hi</body>'), true);
    assert.equal(looksLikeHtmlDocument('<div>just a fragment</div>'), false);
    assert.equal(looksLikeHtmlDocument(''), false);
});

test('splitHtmlDocuments splits multiple fenced HTML blocks with interleaved markdown', () => {
    const input = [
        '前文说明',
        '```html',
        '<!DOCTYPE html><html><body><h1>第一页</h1></body></html>',
        '```',
        '中间正文段落',
        '```html',
        '<html><head><title>2</title></head><body><p>第二页</p></body></html>',
        '```',
        '结尾总结',
    ].join('\n');

    const segs = splitHtmlDocuments(input);
    assert.ok(Array.isArray(segs));
    assert.equal(segs.length, 5);
    assert.deepEqual(segs.map(s => s.type), ['text', 'doc', 'text', 'doc', 'text']);
    assert.equal(segs[0].content, '前文说明');
    assert.ok(segs[1].content.includes('第一页'));
    assert.equal(segs[2].content, '中间正文段落');
    assert.ok(segs[3].content.includes('第二页'));
    assert.equal(segs[4].content, '结尾总结');
});

test('splitHtmlDocuments splits multiple bare HTML documents without swallowing the second', () => {
    const input = [
        '开场白',
        '<!DOCTYPE html><html><body>第一份文档</body></html>',
        '过渡文字',
        '<html><body>第二份文档</body></html>',
        '结束语',
    ].join('\n');

    const segs = splitHtmlDocuments(input);
    assert.ok(Array.isArray(segs));
    assert.equal(segs.length, 5);
    assert.deepEqual(segs.map(s => s.type), ['text', 'doc', 'text', 'doc', 'text']);
    assert.ok(segs[1].content.includes('第一份文档'));
    assert.ok(!segs[1].content.includes('第二份文档'));
    assert.ok(segs[3].content.includes('第二份文档'));
});

test('splitHtmlDocument remains backwards compatible with first doc + trailing text', () => {
    const input = '前置\n```html\n<html><body>DOC1</body></html>\n```\n中间\n```html\n<html><body>DOC2</body></html>\n```\n后置';
    const res = splitHtmlDocument(input);
    assert.ok(res);
    assert.equal(res.before, '前置');
    assert.equal(res.doc, '<html><body>DOC1</body></html>');
    assert.ok(res.after.includes('中间'));
    assert.ok(res.after.includes('DOC2'));
    assert.ok(res.after.includes('后置'));
});

test('splitHtmlDocuments returns null when no full HTML document is present', () => {
    assert.equal(splitHtmlDocuments('普通 markdown 正文，偶尔提到 <html> 标签'), null);
    assert.equal(splitHtmlDocuments('<div>片段</div>'), null);
});

test('protectSvgBlocks and restoreSvgBlocks preserve multiline SVG with quotes and unwrap <p>', () => {
    const svg = '<svg viewBox="0 0 100 40" xmlns="http://www.w3.org/2000/svg">\n  <rect width="100" height="40" fill="#fff"/>\n  <text x="10" y="25">"Hello"</text>\n</svg>';
    const md = `标题\n\n${svg}\n\n结尾`;
    const { text, blocks } = protectSvgBlocks(md);
    assert.equal(blocks.length, 1);
    assert.ok(!text.includes('<svg'));

    const simulatedShowdown = `<p>标题</p>\n<p>CCORE_SVG_BLOCK_0_TOKEN</p>\n<p>结尾</p>`;
    const restored = restoreSvgBlocks(simulatedShowdown, blocks);
    assert.equal(restored, `<p>标题</p>\n${svg}\n<p>结尾</p>`);
});

test('extractPlainTextFromHtml strips style/script/tags and decodes basic entities', () => {
    const html = `<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body><script>const x=1;</script><h1>标题 &amp; 副标</h1><p>第一段&nbsp;内容 &lt;ok&gt;</p></body></html>`;
    const plain = extractPlainTextFromHtml(html);
    assert.equal(plain, '标题 & 副标 第一段 内容 <ok>');
});

test('protectSvgBlocks and restoreSvgBlocks preserve nested SVG blocks without early close', () => {
    const nested = '<svg viewBox="0 0 200 100"><rect width="200" height="100"/><svg x="10" y="10" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg><text x="40" y="50">Nested</text></svg>';
    const md = `前\n\n${nested}\n\n后`;
    const { text, blocks } = protectSvgBlocks(md);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0], nested);
    assert.ok(!text.includes('<svg'));
    assert.ok(!text.includes('</svg>'));
    assert.equal(restoreSvgBlocks(`<p>前</p>\n<p>CCORE_SVG_BLOCK_0_TOKEN</p>\n<p>后</p>`, blocks), `<p>前</p>\n${nested}\n<p>后</p>`);
});

test('protectSvgBlocks and restoreSvgBlocks preserve fenced SVG and complex defs/quotes/comments intact', () => {
    const complexSvg = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1260 1085">',
        '  <defs>',
        '    <pattern id="gridPaper" width="24" height="24"><path d="M 24 0 L 0 0 0 24"/></pattern>',
        '  </defs>',
        '  <!-- A -> B -->',
        '  <rect width="1260" height="1085" fill="url(#gridPaper)"/>',
        '',
        '  <text x="602" y="155">「サンプル台詞」→ 確認テスト！</text>',
        '</svg>',
    ].join('\n');
    const md = `标题\n\n\`\`\`svg\n${complexSvg}\n\`\`\`\n\n结尾`;
    const { text, blocks } = protectSvgBlocks(md);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0], complexSvg);
    assert.ok(!text.includes('```'));
    assert.ok(!text.includes('<svg'));
    assert.ok(!text.includes('サンプル'));
    const restored = restoreSvgBlocks(`<p>标题</p>\n<p>CCORE_SVG_BLOCK_0_TOKEN</p>\n<p>结尾</p>`, blocks);
    assert.equal(restored, `<p>标题</p>\n${complexSvg}\n<p>结尾</p>`);
});

console.log(`\nALL ${passed} TESTS PASSED`);
