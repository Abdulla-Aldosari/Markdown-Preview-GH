/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNoticeStore, rememberRendered, resolvePreviewResource, stepWidth } from '../src/preference-shortcuts.mts';

test('the width steps through the presets and stops at both ends', () => {
    assert.equal(stepWidth('narrow', 'increase'), 'normal');
    assert.equal(stepWidth('normal', 'increase'), 'wide');
    assert.equal(stepWidth('wide', 'increase'), 'full');
    assert.equal(stepWidth('full', 'increase'), 'full');
    assert.equal(stepWidth('full', 'decrease'), 'wide');
    assert.equal(stepWidth('wide', 'decrease'), 'normal');
    assert.equal(stepWidth('normal', 'decrease'), 'narrow');
    assert.equal(stepWidth('narrow', 'decrease'), 'narrow');
});

test('an unknown width steps from normal', () => {
    assert.equal(stepWidth('bogus', 'increase'), 'wide');
    assert.equal(stepWidth('bogus', 'decrease'), 'narrow');
});

test('a custom editor tab names its document', () => {
    assert.equal(resolvePreviewResource({ kind: 'custom', uri: 'file:///a/x.md' }, []), 'file:///a/x.md');
});

test('a side preview tab is matched by the file name at the end of its title', () => {
    const rendered = ['file:///a/x.md', 'file:///b/notes%20one.md'];
    assert.equal(resolvePreviewResource({ kind: 'webview', label: 'Preview x.md' }, rendered), 'file:///a/x.md');
    assert.equal(resolvePreviewResource({ kind: 'webview', label: '[Preview] notes one.md' }, rendered), 'file:///b/notes%20one.md');
    assert.equal(resolvePreviewResource({ kind: 'webview', label: 'Preview other.md' }, rendered), undefined);
    assert.equal(resolvePreviewResource(undefined, rendered), undefined);
});

test('an unsaved document, whose URI has no slash, is matched by its name', () => {
    const rendered = ['untitled:Untitled-1', 'untitled:Untitled-10'];
    assert.equal(resolvePreviewResource({ kind: 'webview', label: 'Preview Untitled-1' }, rendered), undefined, 'the default name reader keeps the scheme');
    const pathName = (resource: string): string => resource.slice(resource.indexOf(':') + 1);
    assert.equal(resolvePreviewResource({ kind: 'webview', label: 'Preview Untitled-1' }, rendered, pathName), 'untitled:Untitled-1');
    assert.equal(resolvePreviewResource({ kind: 'webview', label: '[Preview] Untitled-10' }, rendered, pathName), 'untitled:Untitled-10');
});

test('files of the same name resolve to the most recently rendered one', () => {
    const rendered: string[] = [];
    rememberRendered(rendered, 'file:///a/x.md');
    rememberRendered(rendered, 'file:///b/x.md');
    rememberRendered(rendered, 'file:///a/x.md');
    rememberRendered(rendered, '');
    assert.deepEqual(rendered, ['file:///b/x.md', 'file:///a/x.md']);
    assert.equal(resolvePreviewResource({ kind: 'webview', label: 'Preview x.md' }, rendered), 'file:///a/x.md');
});

test('the rendered list is capped', () => {
    const rendered: string[] = [];
    for (let index = 0; index < 5; index++) {
        rememberRendered(rendered, `file:///${index}.md`, 3);
    }
    assert.deepEqual(rendered, ['file:///2.md', 'file:///3.md', 'file:///4.md']);
});

test('a notice is delivered once and expires', () => {
    let time = 0;
    const store = createNoticeStore(() => time, 1000);
    store.set('a', 'Width Wide');
    assert.equal(store.take('a'), 'Width Wide');
    assert.equal(store.take('a'), undefined);
    store.set('a', 'Width Full');
    time = 1001;
    assert.equal(store.take('a'), undefined);
});
