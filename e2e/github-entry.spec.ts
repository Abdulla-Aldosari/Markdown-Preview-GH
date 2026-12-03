/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findPreviewFrame, launchVscode } from './helpers.mts';
import { closeMenu, openMenuAt } from './block-image-helpers.mts';

test.setTimeout(240000);

const entryTitle = 'Open File on GitHub';

/** How long a preview may take to carry the verdict once its first render is over. */
const verdictWaitMs = 20000;

/** Runs git in a folder and fails the test when it fails. */
function git(directory: string, ...args: string[]): void {
    execFileSync('git', ['-c', 'user.name=mpgh', '-c', 'user.email=mpgh@example.invalid', ...args], { cwd: directory, stdio: 'pipe' });
}

/** Creates a folder holding one committed Markdown file in a repository with the given remote, or with none. */
function createRepository(root: string, name: string, remote: string | undefined): string {
    const directory = path.join(root, name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'doc.md'), `# ${name}\n\nA paragraph of ${name}.\n`);
    git(directory, 'init', '-q', '-b', 'main');
    if (remote) {
        git(directory, 'remote', 'add', 'origin', remote);
    }
    git(directory, 'add', 'doc.md');
    git(directory, 'commit', '-q', '-m', 'add the document');
    return directory;
}

/**
 * Opens the preview to the side. The shared helper waits for diagrams inside
 * one frame, but the preview is rebuilt once when the verdict arrives and the
 * frame it was waiting in is replaced; these documents have no diagrams, so
 * the frame is simply looked up again.
 */
async function openPreview(page: Page): Promise<void> {
    const button = page.locator('a[aria-label^="Open Preview to the Side"]').first();
    try {
        await button.click({ timeout: 5000 });
    } catch {
        await page.keyboard.press('Control+K');
        await page.waitForTimeout(100);
        await page.keyboard.press('v');
    }
    await findPreviewFrame(page);
}

/** The titles of the context menu over the preview heading. */
async function menuTitles(page: Page): Promise<string[]> {
    const frame = await findPreviewFrame(page);
    const labels = await openMenuAt(page, frame, 'h1');
    await closeMenu(page, frame);
    return labels;
}

/** Waits until the page of the preview carries the key, or fails with what it did carry. */
async function pageCarries(page: Page, expected: boolean): Promise<void> {
    const deadline = Date.now() + verdictWaitMs;
    let seen = '';
    while (Date.now() < deadline) {
        try {
            const frame = await findPreviewFrame(page);
            seen = (await frame.evaluate(() => document.querySelector('.mpgh-body')?.getAttribute('data-vscode-context'))) ?? '';
            if (seen !== '' && ((JSON.parse(seen) as Record<string, unknown>)['mpghGitHubFile'] === true) === expected) {
                return;
            }
        } catch {
            // The preview was rebuilt while it was read: look again.
        }
        await page.waitForTimeout(200);
    }
    throw new Error(`the preview page never carried mpghGitHubFile=${String(expected)}; last context: ${seen}`);
}

/** Opens a file of the workspace through Quick Open. */
async function openFile(page: Page, name: string): Promise<void> {
    await page.keyboard.press('Control+P');
    await page.keyboard.type(name);
    await page.waitForTimeout(600);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
}

/** Runs a command through the Command Palette by its title. */
async function runCommand(page: Page, title: string): Promise<void> {
    await page.keyboard.press('Control+Shift+P');
    await page.keyboard.type(title);
    await page.waitForTimeout(600);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
}

/** The context values of every preview page that is open, by the first heading it shows. */
async function pagesByHeading(page: Page): Promise<Record<string, boolean>> {
    const result: Record<string, boolean> = {};
    for (const frame of page.frames()) {
        if (!frame.url().includes('fake.html')) {
            continue;
        }
        try {
            const state = await frame.evaluate(() => ({
                heading: document.querySelector('h1')?.textContent ?? '',
                context: document.querySelector('.mpgh-body')?.getAttribute('data-vscode-context') ?? '',
            }));
            if (state.heading && state.context) {
                result[state.heading] = (JSON.parse(state.context) as Record<string, unknown>)['mpghGitHubFile'] === true;
            }
        } catch {
            // A frame that is being replaced is skipped; the next look sees the new one.
        }
    }
    return result;
}

test('two previews open together carry the verdict of their own file', async () => {
    // One repository on GitHub holds a committed file and an untracked one.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mpgh-github-two-'));
    const directory = createRepository(root, 'mixed', 'https://github.com/example/mixed.git');
    fs.writeFileSync(path.join(directory, 'untracked.md'), '# untracked-file\n\nGit does not track this file.\n');
    fs.writeFileSync(path.join(directory, 'extra.md'), '# committed-extra\n');
    git(directory, 'add', 'extra.md');
    git(directory, 'commit', '-q', '-m', 'add a second document');

    const { app, page } = await launchVscode('Default Dark Modern', 'doc.md', { workspaceDir: directory });
    try {
        // A locked preview stays on its own file, so each file keeps one
        // preview. The source tab of the second file would hide the first
        // preview in its group (a hidden webview is destroyed), so it is closed.
        await runCommand(page, 'Markdown: Open Locked Preview to the Side');
        await openFile(page, 'untracked.md');
        await runCommand(page, 'Markdown: Open Locked Preview to the Side');
        await page.keyboard.press('Control+2');
        await page.keyboard.press('Control+W');
        await page.waitForTimeout(800);

        // Every page that is read keeps its last reading, because a page that
        // is rebuilt while it is read is skipped and read again.
        const deadline = Date.now() + verdictWaitMs;
        const seen: Record<string, boolean> = {};
        while (Date.now() < deadline) {
            Object.assign(seen, await pagesByHeading(page));
            if (seen['mixed'] === true && seen['untracked-file'] === false) {
                break;
            }
            await page.waitForTimeout(300);
        }
        expect(seen['untracked-file']).toBe(false);
        expect(seen['mixed']).toBe(true);
    } finally {
        await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('the entry follows the file of the preview: shown for a GitHub repository, hidden for one without a remote', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mpgh-github-entry-'));
    const onGithub = createRepository(root, 'on-github', 'https://github.com/example/on-github.git');
    const local = createRepository(root, 'local-only', undefined);

    // The first window shows the GitHub repository.
    let launched = await launchVscode('Default Dark Modern', 'doc.md', { workspaceDir: onGithub });
    try {
        await openPreview(launched.page);
        await pageCarries(launched.page, true);
        expect(await menuTitles(launched.page)).toContain(entryTitle);
    } finally {
        await launched.app.close();
    }

    // The second window shows the repository that has no remote.
    launched = await launchVscode('Default Dark Modern', 'doc.md', { workspaceDir: local });
    try {
        await openPreview(launched.page);
        await launched.page.waitForTimeout(3000);
        await pageCarries(launched.page, false);
        expect(await menuTitles(launched.page)).not.toContain(entryTitle);
    } finally {
        await launched.app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
});
