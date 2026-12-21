/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

/**
 * The pure logic behind the keyboard shortcuts of the preview: stepping the
 * content width, finding the previewed document when a command runs from a
 * key (no menu argument), and the one-shot notice the rebuilt preview shows
 * after a change. No `vscode` dependency.
 */

import { CONTENT_WIDTHS } from './preview-settings.mts';

/** The commands that step the width one preset at a time. */
export const widthStepCommands = {
    increase: 'markdown-preview-gh.preferences.width.increase',
    decrease: 'markdown-preview-gh.preferences.width.decrease',
} as const;

/** The titles of the two width step commands (menu entries). */
export const widthStepTitles = {
    increase: 'Increase Width',
    decrease: 'Decrease Width',
} as const;

/** The notice shown after `Reset Preferences for this file`. */
export const resetNotice = 'Preferences reset';

export type WidthDirection = keyof typeof widthStepCommands;

/**
 * Moves to the next preset in the requested direction. The scale does not
 * wrap: at either end the current preset is returned.
 */
export function stepWidth(current: string, direction: WidthDirection): string {
    const index = CONTENT_WIDTHS.indexOf(current);
    const from = index === -1 ? CONTENT_WIDTHS.indexOf('normal') : index;
    const next = direction === 'increase' ? from + 1 : from - 1;
    return CONTENT_WIDTHS[Math.min(Math.max(next, 0), CONTENT_WIDTHS.length - 1)];
}

/** What the active editor tab says about the preview that has the focus. */
export type PreviewTab = { kind: 'custom'; uri: string } | { kind: 'webview'; label: string } | undefined;

function baseName(resource: string): string {
    const path = resource.split(/[?#]/)[0];
    const name = path.slice(path.lastIndexOf('/') + 1);
    try {
        return decodeURIComponent(name);
    } catch {
        return name;
    }
}

/**
 * Finds the document a preview shows. The custom editor names its document.
 * The side preview only has a title that ends with the file name (the prefix
 * is localized), so it is matched against the documents rendered so far; with
 * several files of the same name the most recently rendered one wins.
 * @param tab The active tab.
 * @param rendered The documents rendered so far, the most recent last.
 * @param nameOf Returns the file name the editor puts in the tab title for a
 * document. The default cuts the URI text after the last `/`, which does not
 * fit a URI without a slash such as `untitled:Untitled-1`; the extension
 * passes a reader that uses the parsed URI path, as the preview does.
 */
export function resolvePreviewResource(tab: PreviewTab, rendered: readonly string[], nameOf: (resource: string) => string = baseName): string | undefined {
    if (!tab) {
        return undefined;
    }
    if (tab.kind === 'custom') {
        return tab.uri;
    }
    const matches = rendered.filter((resource) => {
        const name = nameOf(resource);
        return name !== '' && (tab.label === name || tab.label.endsWith(` ${name}`));
    });
    return matches[matches.length - 1];
}

/** Keeps the order of the rendered documents, the most recent last. */
export function rememberRendered(rendered: string[], resource: string, limit = 50): void {
    if (resource === '') {
        return;
    }
    const existing = rendered.indexOf(resource);
    if (existing !== -1) {
        rendered.splice(existing, 1);
    }
    rendered.push(resource);
    if (rendered.length > limit) {
        rendered.splice(0, rendered.length - limit);
    }
}

/** The store of the notice that the next render of a document carries. */
export interface NoticeStore {
    /** Stores the notice for a document, replacing an earlier one. */
    set(resource: string, message: string): void;
    /** Returns the notice once and forgets it; expired notices are dropped. */
    take(resource: string): string | undefined;
}

/**
 * Creates the notice store. A notice that no render picked up within
 * `maxAgeMs` is dropped, so a preview that opens later does not show it.
 */
export function createNoticeStore(now: () => number, maxAgeMs = 5000): NoticeStore {
    const pending = new Map<string, { message: string; at: number }>();
    return {
        set(resource, message) {
            pending.set(resource, { message, at: now() });
        },
        take(resource) {
            const entry = pending.get(resource);
            pending.delete(resource);
            return entry && now() - entry.at <= maxAgeMs ? entry.message : undefined;
        },
    };
}
