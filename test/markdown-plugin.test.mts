/*-------------------------------------------------
 * Markdown Preview GH - VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { createGfmPlugin, reclassifyMermaidPlaceholders, type RenderOptions } from '../src/markdown-plugin.mts';
import { githubFileContextKey } from '../src/preferences-menu.mts';

const defaultOptions: RenderOptions = { direction: 'ltr', width: 'normal', themeMode: 'auto' };

/**
 * Creates a Markdown-it instance with the plugin installed. The injected
 * provider records every resource it is asked about.
 */
function createRenderer(options: RenderOptions = defaultOptions): { md: MarkdownIt; requested: string[] } {
    const requested: string[] = [];
    const md = new MarkdownIt().use(
        createGfmPlugin((resource) => {
            requested.push(resource);
            return options;
        })
    );
    return { md, requested };
}

/**
 * Renders Markdown through the extension's plugin and returns only the
 * rendered content, without the wrapper elements the plugin adds.
 */
function render(source: string, options: RenderOptions = defaultOptions): string {
    return createRenderer(options)
        .md.render(source)
        .replace(/^[\s\S]*?<div class="mpgh-content"[^>]*>/, '')
        .replace(/<\/div>\s*<\/div>\s*$/, '');
}

test('task lists render a disabled checked checkbox for [x]', () => {
    const html = render('- [x] done\n');
    assert.match(html, /<li class="task-list-item">/);
    assert.match(html, /<input type="checkbox" disabled checked class="task-list-item-checkbox" aria-label="Completed task">/);
});

test('task lists render a disabled unchecked checkbox for [ ]', () => {
    const html = render('- [ ] todo\n');
    assert.match(html, /<input type="checkbox" disabled class="task-list-item-checkbox" aria-label="Incomplete task">/);
    assert.doesNotMatch(html, /disabled checked/);
});

test('task lists accept an uppercase X as checked', () => {
    const html = render('- [X] upper\n');
    assert.match(html, /disabled checked class="task-list-item-checkbox"/);
});

test('task lists remove the marker from the item text', () => {
    const html = render('- [x] done\n- [ ] todo\n');
    assert.doesNotMatch(html, /\[x\]/i);
    assert.doesNotMatch(html, /\[ \]/);
    assert.match(html, /> done<\/li>/);
    assert.match(html, /> todo<\/li>/);
});

test('task lists mark the parent list with contains-task-list', () => {
    const html = render('- [x] done\n- plain\n');
    assert.match(html, /<ul class="contains-task-list">/);
});

test('task lists mark nested task lists independently', () => {
    const html = render('- [X] upper\n  - [ ] nested\n');
    assert.equal(html.match(/<ul class="contains-task-list">/g)?.length, 2);
    assert.equal(html.match(/class="task-list-item-checkbox"/g)?.length, 2);
});

test('task lists work in ordered lists', () => {
    const html = render('1. [ ] ordered\n');
    assert.match(html, /<ol class="contains-task-list">/);
    assert.match(html, /task-list-item-checkbox/);
});

test('task lists leave regular list items untouched', () => {
    const html = render('- [x] done\n- plain\n');
    assert.match(html, /<li>plain<\/li>/);
});

test('task lists ignore markers outside of list items', () => {
    const html = render('[x] not a list\n');
    assert.match(html, /<p>\[x\] not a list<\/p>/);
    assert.doesNotMatch(html, /task-list-item-checkbox/);
});

test('task lists ignore malformed markers', () => {
    const html = render('- [] empty\n');
    assert.match(html, /<li>\[\] empty<\/li>/);
    assert.doesNotMatch(html, /task-list-item-checkbox/);
});

test('the render wrapper carries the injected render options', () => {
    const { md } = createRenderer({ direction: 'rtl', width: 'wide', themeMode: 'dark' });
    const html = md.render('text\n');
    assert.match(html, /^<div class="mpgh-body" dir="rtl" data-vscode-context='[^']*' data-theme-mode="dark">/);
    assert.match(html, /<div class="mpgh-content" data-content-width="wide"><p>text<\/p>/);
});

test('the render wrapper asks the provider about the current document', () => {
    const { md, requested } = createRenderer();
    const html = md.render('x\n', { currentDocument: { toString: () => 'file:///c%3A/a.md' } });
    assert.deepEqual(requested, ['file:///c%3A/a.md']);
    assert.match(html, /data-vscode-context='\{&quot;resource&quot;:&quot;file:\/\/\/c%3A\/a\.md&quot;,/);
});

test('the render wrapper carries the effective preferences as context values', () => {
    const { md } = createRenderer({ direction: 'rtl', width: 'wide', themeMode: 'dark' });
    const html = md.render('x\n', { currentDocument: { toString: () => 'file:///c%3A/a.md' } });
    const attribute = /data-vscode-context='([^']*)'/.exec(html)?.[1] ?? '';
    const context = JSON.parse(attribute.replaceAll('&quot;', '"')) as Record<string, string>;
    assert.deepEqual(context, {
        resource: 'file:///c%3A/a.md',
        mpghWidth: 'wide',
        mpghDirection: 'rtl',
        mpghTheme: 'dark',
    });
});

test('the render wrapper carries the GitHub file key only for a true verdict', () => {
    const contextOf = (githubFile: boolean | undefined): Record<string, unknown> => {
        const { md } = createRenderer({ ...defaultOptions, githubFile });
        const html = md.render('x\n', { currentDocument: { toString: () => 'file:///c%3A/a.md' } });
        const attribute = /data-vscode-context='([^']*)'/.exec(html)?.[1] ?? '';
        return JSON.parse(attribute.replaceAll('&quot;', '"')) as Record<string, unknown>;
    };
    assert.equal(contextOf(true)[githubFileContextKey], true);
    assert.equal(githubFileContextKey in contextOf(false), false, 'a false verdict writes nothing');
    assert.equal(githubFileContextKey in contextOf(undefined), false, 'an unknown verdict writes nothing');
    assert.equal(contextOf(true)['mpghWidth'], 'normal', 'the preference values stay beside it');
});

test('the render wrapper uses an empty resource when no document is given', () => {
    const { md, requested } = createRenderer();
    md.render('x\n');
    assert.deepEqual(requested, ['']);
});

test('alerts render as GitHub callouts with the English title', () => {
    const html = render('> [!WARNING]\n> Careful\n');
    assert.match(html, /<div class="markdown-alert markdown-alert-warning"><p class="markdown-alert-title"><svg class="octicon octicon-alert mr-2"/);
    assert.match(html, /<\/svg>Warning<\/p>/);
    assert.match(html, /<p>Careful<\/p>\s*<\/div>/);
    assert.doesNotMatch(html, /blockquote/);
});

test('alert titles are localized to Arabic only for rtl documents', () => {
    const rtl = render('> [!NOTE]\n> x\n', { direction: 'rtl', width: 'normal', themeMode: 'auto' });
    assert.match(rtl, /<\/svg>\u0645\u0644\u0627\u062d\u0638\u0629<\/p>/);
    const auto = render('> [!NOTE]\n> x\n', { direction: 'auto', width: 'normal', themeMode: 'auto' });
    assert.match(auto, /<\/svg>Note<\/p>/);
});

test('blockquotes without an alert marker stay blockquotes', () => {
    assert.match(render('> plain\n'), /<blockquote>\s*<p>plain<\/p>\s*<\/blockquote>/);
});

test('emoji shortcodes expand and unknown shortcodes stay as written', () => {
    const html = render(':tada: :Rocket: :not_an_emoji:\n');
    assert.match(html, /<p>\u{1F389} \u{1F680} :not_an_emoji:<\/p>/u);
});

/**
 * Installs a stand-in for the inline rule of VS Code's built-in math
 * extension (`markdown-math`), written from its shipped code: the opening `$`
 * is checked on its previous character and the closing `$` on its next one,
 * never on the character inside the formula. The real extension cannot load
 * in plain Node, so this keeps the test faithful to the case it guards.
 */
function installMathStandIn(md: MarkdownIt): MarkdownIt {
    const isSpace = (char: string | undefined): boolean => char !== undefined && /^\s$/u.test(char);
    const isWord = (char: string | undefined): boolean => char !== undefined && /^[\w\d]$/u.test(char);
    const canOpen = (src: string, at: number): boolean => {
        const before = src[at - 1];
        return before !== '$' && before !== '\\' && (before === undefined || isSpace(before) || !isWord(before));
    };
    const canClose = (src: string, at: number): boolean => {
        const after = src[at + 1];
        return after !== '$' && (after === undefined || isSpace(after) || !isWord(after));
    };
    md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
        const { src } = state;
        if (src[state.pos] !== '$') {
            return false;
        }
        if (!canOpen(src, state.pos)) {
            if (!silent) {
                state.pending += '$';
            }
            state.pos += 1;
            return true;
        }
        const start = state.pos + 1;
        let end = start;
        for (;;) {
            end = src.indexOf('$', end);
            if (end === -1) {
                break;
            }
            let back = end - 1;
            while (src[back] === '\\') {
                back -= 1;
            }
            if ((end - back) % 2 === 1) {
                break;
            }
            end += 1;
        }
        if (end === -1 || end === start || !canClose(src, end)) {
            if (!silent) {
                state.pending += '$';
            }
            state.pos = start;
            return true;
        }
        if (!silent) {
            state.push('math_inline', 'math', 0).content = src.slice(start, end);
        }
        state.pos = end + 1;
        return true;
    });
    md.renderer.rules['math_inline'] = (tokens, idx) => `<math>${md.utils.escapeHtml(tokens[idx].content)}</math>`;
    return md;
}

function renderWithMath(source: string): string {
    const html = installMathStandIn(createRenderer().md)
        .render(source)
        .replace(/^[\s\S]*?<div class="mpgh-content"[^>]*>/, '')
        .replace(/<\/div>\s*<\/div>\s*$/, '');
    return html.trim();
}

test('a dollar sign followed by a brace stays text when no brace-dollar closes it', () => {
    assert.equal(renderWithMath('Add ${@name} syntax and the ${@time} variable\n'), '<p>Add ${@name} syntax and the ${@time} variable</p>');
    assert.equal(renderWithMath('Add ${name} syntax and the ${time} variable\n'), '<p>Add ${name} syntax and the ${time} variable</p>');
});

test('a dollar sign followed by a parenthesis or a letter still opens math', () => {
    assert.equal(renderWithMath('Add $(name) syntax and the $(time) variable\n'), '<p>Add <math>(name) syntax and the </math>(time) variable</p>');
    assert.equal(renderWithMath('Add $(@name) syntax and the $(@time) variable\n'), '<p>Add <math>(@name) syntax and the </math>(@time) variable</p>');
    assert.equal(renderWithMath('Add $@name syntax and the $@time variable\n'), '<p>Add <math>@name syntax and the </math>@time variable</p>');
});

test('a dollar-brace formula closed by brace-dollar is still math', () => {
    assert.equal(renderWithMath('${x}$\n'), '<p><math>{x}</math></p>');
});

test('an unclosed dollar-brace does not stop a later formula from rendering', () => {
    assert.equal(renderWithMath('${a} and $b$\n'), '<p>${a} and <math>b</math></p>');
    assert.equal(renderWithMath('${a} and ${b}$\n'), '<p>${a} and <math>{b}</math></p>');
});

test('ordinary formulas are left to the math rule', () => {
    assert.equal(renderWithMath('$x$ and $a+b$\n'), '<p><math>x</math> and <math>a+b</math></p>');
});

test('an escaped dollar sign before a brace stays a literal dollar sign', () => {
    assert.equal(renderWithMath('\\${a} and \\${b}\n'), '<p>${a} and ${b}</p>');
});

test('dollar-brace text inside a code span is untouched', () => {
    assert.equal(renderWithMath('`${a} and ${b}`\n'), '<p><code>${a} and ${b}</code></p>');
});

test('dollar-brace text inside a link label stays text', () => {
    assert.equal(renderWithMath('[${a} and ${b}](https://example.com) tail\n'), '<p><a href="https://example.com">${a} and ${b}</a> tail</p>');
});

test('dollar-brace handling does not change the output when no math rule is installed', () => {
    assert.equal(render('${x}$ and ${a} ${b}\n').trim(), '<p>${x}$ and ${a} ${b}</p>');
});

test('code blocks always render left to right without block dir attributes', () => {
    const md = createRenderer({ direction: 'rtl', width: 'normal', themeMode: 'auto' }).md;
    md.core.ruler.push('add-dir', (state) => {
        for (const token of state.tokens) {
            if (token.type === 'paragraph_open') {
                token.attrSet('dir', 'auto');
            }
        }
    });
    const html = md.render('para\n\n```js\nx\n```\n\n    indented\n');
    assert.match(html, /<p>para<\/p>/, 'block dir attributes are dropped');
    assert.equal(html.match(/<pre dir="ltr">/g)?.length, 2);
});

test('reclassifyMermaidPlaceholders renames the built-in diagram containers and keeps the source', () => {
    assert.equal(reclassifyMermaidPlaceholders('<pre class="mermaid" style="all: unset;">code</pre>'), '<pre class="mpgh-mermaid" data-mpgh-mermaid-source="code">code</pre>');
    assert.equal(
        reclassifyMermaidPlaceholders('<pre dir="ltr" class="mermaid" style="all: unset;">A --&gt; B</pre>'),
        '<pre dir="ltr" class="mpgh-mermaid" data-mpgh-mermaid-source="A --> B">A --&gt; B</pre>'
    );
    assert.equal(reclassifyMermaidPlaceholders('<div class="mermaid">code</div>'), '<div class="mpgh-mermaid" data-mpgh-mermaid-source="code">code</div>');
});

test('reclassifyMermaidPlaceholders leaves other code blocks untouched', () => {
    const html = '<pre class="language-js"><code>x</code></pre><div class="mermaid2">y</div>';
    assert.equal(reclassifyMermaidPlaceholders(html), html);
});

test('raw inline HTML such as <script> is passed through, so export must stay trust-gated', () => {
    // VS Code configures the Markdown engine with html: true, and this plugin
    // must not sanitize raw HTML. This documents the risk behind the
    // workspace-trust gate: an untrusted workspace's <script> would run in the
    // standalone exported page (which has no content security policy).
    const md = new MarkdownIt({ html: true }).use(createGfmPlugin(() => defaultOptions));
    const html = md.render('<script>alert("x")</script>\n');
    assert.match(html, /<script>alert\("x"\)<\/script>/);
});

test('a notice is written on the wrapper, escaped, and only when there is one', () => {
    const withNotice = createRenderer({ ...defaultOptions, notice: 'Width "Wide"' }).md.render('x');
    assert.match(withNotice, /^<div class="mpgh-body"[^>]* data-mpgh-notice="Width &quot;Wide&quot;">/);
    assert.doesNotMatch(createRenderer().md.render('x'), /data-mpgh-notice/);
});
