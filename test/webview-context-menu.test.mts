/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { githubFileContextKey, preferenceOptions, preferencesSubmenuId, preferencesSubmenuLabel } from '../src/preferences-menu.mts';

interface MenuEntry {
    command?: string;
    submenu?: string;
    when?: string;
    group?: string;
}

const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    contributes: {
        menus: Record<string, MenuEntry[]>;
        commands: { command: string; title?: string }[];
        submenus: { id: string; label: string }[];
        keybindings: { command: string }[];
    };
};
const entries = manifest.contributes.menus['webview/context'];
const exportEntries = manifest.contributes.menus['markdown-preview-gh.exportAs'];

const preferencesEntries = manifest.contributes.menus[preferencesSubmenuId];

test('the preview context menu lists every command outside the two submenus', () => {
    const inSubmenu = new Set([...exportEntries, ...preferencesEntries].map((item) => item.command));
    const commands = manifest.contributes.commands
        .map((item) => item.command)
        .filter((command) => !inSubmenu.has(command))
        .sort();
    const listed = entries
        .map((item) => item.command)
        .filter((command): command is string => command !== undefined)
        .sort();
    assert.deepEqual(listed, commands);
});

test('every preview context menu entry is hidden while the image viewer layer is under the pointer', () => {
    for (const entry of entries) {
        const name = entry.command ?? entry.submenu;
        assert.ok(entry.when, `${name} needs a when clause`);
        assert.match(
            entry.when,
            /^\(webviewId == 'markdown\.preview' \|\| webviewId == 'vscode\.markdown\.preview\.editor'\) && !mpghViewer( &&|$)/,
            `${name} must cover both previews and carry !mpghViewer`
        );
    }
});

test('Reload Preview is the first entry of the menu, has no shortcut, and stays out of the Command Palette', () => {
    const command = 'markdown-preview-gh.reloadPreview';
    assert.equal(manifest.contributes.commands.find((item) => item.command === command)?.title, 'Reload Preview');
    const groups = entries.map((item) => item.group ?? '').sort();
    assert.equal(entries.find((item) => item.command === command)?.group, groups[0]);
    assert.equal(manifest.contributes.menus['commandPalette'].find((item) => item.command === command)?.when, 'false');
    assert.ok(!manifest.contributes.keybindings.some((item) => item.command === command), 'no shortcut');
});

test('the Export As submenu is declared once and hangs off the preview context menu', () => {
    const submenus = manifest.contributes.submenus.filter((item) => item.id === 'markdown-preview-gh.exportAs');
    assert.deepEqual(submenus, [{ id: 'markdown-preview-gh.exportAs', label: 'Export As...' }]);
    assert.equal(entries.filter((item) => item.submenu === 'markdown-preview-gh.exportAs').length, 1);
});

test('the Export As submenu lists the three formats in order, PDF desktop only', () => {
    assert.deepEqual(
        exportEntries.map((item) => item.command),
        ['markdown-preview-gh.exportHtmlLight', 'markdown-preview-gh.exportHtmlDark', 'markdown-preview-gh.exportPdf']
    );
    const byCommand = new Map(exportEntries.map((item) => [item.command, item.when]));
    assert.equal(byCommand.get('markdown-preview-gh.exportPdf'), '!isWeb && isWorkspaceTrusted', 'PDF needs a desktop browser and a trusted workspace');
});

test('the Preferences submenu is declared once, hangs off the preview context menu, and sits before Reset', () => {
    const submenus = manifest.contributes.submenus.filter((item) => item.id === preferencesSubmenuId);
    assert.deepEqual(submenus, [{ id: preferencesSubmenuId, label: preferencesSubmenuLabel }]);
    const hanging = entries.filter((item) => item.submenu === preferencesSubmenuId);
    assert.equal(hanging.length, 1);
    assert.equal(hanging[0].group, 'z_gmpPrefs@1');
    assert.equal(entries.find((item) => item.command === 'markdown-preview-gh.resetPreferences')?.group, 'z_gmpPrefs@2');
});

test('the Preferences submenu lists every option twice, a plain and a checked command that never show together', () => {
    assert.equal(preferencesEntries.length, preferenceOptions.length * 2 + 2, 'two more entries step the width');
    for (const option of preferenceOptions) {
        const plain = preferencesEntries.find((item) => item.command === option.command);
        const checked = preferencesEntries.find((item) => item.command === option.checkedCommand);
        assert.deepEqual(plain, { command: option.command, when: option.whenUnchecked, group: option.menuGroup });
        assert.deepEqual(checked, { command: option.checkedCommand, when: option.whenChecked, group: option.menuGroup });
        const titles = manifest.contributes.commands.filter((item) => item.command === option.command || item.command === option.checkedCommand).map((item) => item.title);
        assert.deepEqual(titles, [option.label, option.checkedLabel]);
    }
});

test('the width step commands sit under the four widths, hidden from the Command Palette', () => {
    const steps = [
        ['markdown-preview-gh.preferences.width.increase', 'Increase Width', '1_width@5'],
        ['markdown-preview-gh.preferences.width.decrease', 'Decrease Width', '1_width@6'],
    ];
    for (const [command, title, group] of steps) {
        assert.equal(manifest.contributes.commands.find((item) => item.command === command)?.title, title);
        assert.deepEqual(
            preferencesEntries.find((item) => item.command === command),
            { command, group }
        );
        assert.equal(manifest.contributes.menus['commandPalette'].find((item) => item.command === command)?.when, 'false');
    }
});

test('the shortcuts work only while a Markdown preview has the focus and reach both commands of an option', () => {
    const keybindings = (manifest.contributes as unknown as { keybindings: Array<{ command: string; key: string; when: string }> }).keybindings;
    const focus = "activeWebviewPanelId == 'markdown.preview' || activeCustomEditorId == 'vscode.markdown.preview.editor'";
    for (const item of keybindings) {
        assert.ok(item.when === focus || item.when.startsWith(`(${focus}) && `), `${item.command} must be limited to a focused preview`);
    }
    // The plain and the checked command share one key, so their conditions must
    // exclude each other, or the later one hides the key of the earlier one in the menu.
    for (const option of preferenceOptions) {
        const plain = keybindings.find((item) => item.command === option.command);
        const checked = keybindings.find((item) => item.command === option.checkedCommand);
        if (plain || checked) {
            assert.equal(plain?.when, `(${focus}) && ${option.whenUnchecked}`);
            assert.equal(checked?.when, `(${focus}) && ${option.whenChecked}`);
        }
    }
    const keyOf = (command: string): string | undefined => keybindings.find((item) => item.command === command)?.key;
    const bound: Array<[string, string]> = [
        ['direction.ltr', 'ctrl+shift+left'],
        ['direction.rtl', 'ctrl+shift+right'],
        ['theme.light', 'ctrl+shift+l'],
        ['theme.dark', 'ctrl+shift+d'],
    ];
    for (const [id, key] of bound) {
        assert.equal(keyOf(`markdown-preview-gh.preferences.${id}`), key);
        assert.equal(keyOf(`markdown-preview-gh.preferences.${id}.checked`), key, 'the menu shows the key for the checked entry too');
    }
    assert.equal(keyOf('markdown-preview-gh.preferences.width.increase'), 'ctrl+shift+up');
    assert.equal(keyOf('markdown-preview-gh.preferences.width.decrease'), 'ctrl+shift+down');
    assert.equal(keyOf('markdown-preview-gh.resetPreferences'), 'ctrl+shift+delete');
    assert.equal(
        keybindings.some((item) => /\.auto/.test(item.command)),
        false,
        'Auto has no shortcut: Reset returns to it'
    );
});

test('the option commands are hidden from the Command Palette and the old quick pick commands are gone', () => {
    const palette = manifest.contributes.menus['commandPalette'];
    for (const option of preferenceOptions) {
        for (const command of [option.command, option.checkedCommand]) {
            assert.equal(palette.find((item) => item.command === command)?.when, 'false', `${command} needs a clicked preview`);
        }
    }
    const declared = JSON.stringify(manifest.contributes);
    assert.doesNotMatch(declared, /setContentWidth|setContentDirection|setColorMode/);
});

test('no whole-document PNG export is declared anywhere in the manifest', () => {
    assert.equal(
        manifest.contributes.commands.some((item) => /exportPng/.test(item.command)),
        false
    );
    assert.doesNotMatch(JSON.stringify(manifest.contributes.menus), /exportPng/);
});

const blockCommands: Array<{ kind: string; command: string; title: string }> = [
    { kind: 'table', command: 'markdown-preview-gh.copyTableAsPng', title: 'Copy This Table As PNG' },
    { kind: 'code', command: 'markdown-preview-gh.copyCodeBlockAsPng', title: 'Copy This Code Block As PNG' },
    { kind: 'diagram', command: 'markdown-preview-gh.copyDiagramAsPng', title: 'Copy This Diagram As PNG' },
    { kind: 'section', command: 'markdown-preview-gh.copySectionAsPng', title: 'Copy This Section As PNG' },
];

test('each block command is titled for its block and appears only over that kind while the preview command exists', () => {
    for (const { kind, command, title } of blockCommands) {
        assert.equal(manifest.contributes.commands.find((item) => item.command === command)?.title, title);
        const matching = entries.filter((item) => item.command === command);
        assert.equal(matching.length, 1, `${command} must have one preview context menu entry`);
        assert.equal(
            matching[0].when,
            `(webviewId == 'markdown.preview' || webviewId == 'vscode.markdown.preview.editor') && !mpghViewer && mpghBlock == '${kind}' && markdownPreviewGh.canCopyBlockImage`,
            `${command} when clause`
        );
        const palette = manifest.contributes.menus['commandPalette'].find((item) => item.command === command);
        assert.equal(palette?.when, 'false', `${command} needs a clicked block, so the Command Palette must not list it`);
    }
});

test('the block commands, their keys, and the preview scripts agree with the source modules', async () => {
    const { blockCommandIds, blockContextKey, availabilityContextKey } = await import('../src/block-image-protocol.mts');
    assert.deepEqual(Object.values(blockCommandIds).sort(), blockCommands.map((item) => item.command).sort());
    assert.equal(blockContextKey, 'mpghBlock');
    assert.equal(availabilityContextKey, 'markdownPreviewGh.canCopyBlockImage');
    const contributes = manifest.contributes as unknown as Record<string, string[]>;
    assert.ok(contributes['markdown.previewScripts'].includes('./dist/block-image.js'));
    assert.ok(contributes['markdown.previewStyles'].includes('./dist/block-image.css'));
});

test('Open File on GitHub reads the verdict the page carries, never a window-wide key', () => {
    const entry = entries.filter((item) => item.command === 'markdown-preview-gh.openFileOnGitHub');
    assert.equal(entry.length, 1);
    assert.equal(entry[0].when, `(webviewId == 'markdown.preview' || webviewId == 'vscode.markdown.preview.editor') && !mpghViewer && !isWeb && ${githubFileContextKey}`);
    assert.doesNotMatch(JSON.stringify(manifest.contributes), /isGitHubRepo/, 'the old window-wide key is gone from the manifest');
});

test('the PDF command is listed in the Command Palette for Markdown files on desktop only', () => {
    const palette = manifest.contributes.menus['commandPalette'];
    assert.equal(palette.find((item) => item.command === 'markdown-preview-gh.exportPdf')?.when, 'editorLangId == markdown && !isWeb && isWorkspaceTrusted');
});
