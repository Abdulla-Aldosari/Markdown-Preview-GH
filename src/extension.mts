/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

/**
 * The extension entry point: wires the `vscode` API to the pure modules.
 * Registers the commands, refreshes the preview on setting changes, stores
 * per-file preferences, and returns the Markdown-it hook.
 */

import * as vscode from 'vscode';
import type MarkdownIt from 'markdown-it';
import { resolveColorMode } from './color-mode.mts';
import {
    createNoticeStore,
    rememberRendered,
    resetNotice,
    resolvePreviewResource,
    stepWidth,
    widthStepCommands,
    type PreviewTab,
    type WidthDirection,
} from './preference-shortcuts.mts';
import { preferenceOptions, type PreferenceKey, type PreferenceOption } from './preferences-menu.mts';
import { buildStandaloneHtml, exportFileName, hasMathHtml, prepareMermaidHtml, resolveExportThemeMode, toLocalFileUri, type ThemeMode } from './export-html.mts';
import { resolveDocumentUrls } from './url-resolution.mts';
import { isUriString, prepareExportBody } from './export-body.mts';
import type { ImageSource } from './image-embedding.mts';
import { buildGithubFileUrl, computeRelativePath, findGithubRemoteResolved, isIgnoredOrUntracked, type GithubFileLocation } from './github-url.mts';
import { createVerdictStore, type VerdictStore } from './github-verdicts.mts';
import { createGfmPlugin, type RenderOptions } from './markdown-plugin.mts';
import { createBusyGuard } from './busy-guard.mts';
import { createBlockImageController, type BlockImageController } from './block-image-command.mts';
import { availabilityContextKey, blockCommandIds, blockKinds } from './block-image-protocol.mts';
import type { BrowserLookup } from './headless/browser-locator.mts';
import { describeMachine } from './headless/machine-label.mts';
import { describePdfFailure, guideUrlFor } from './headless/browser-exit.mts';
import { describeMissingBrowser, followUpCommand } from './headless/missing-browser.mts';
import { printPageToPdf } from './headless/pdf-export.mts';
import { chooseOpenMode, type DesktopServices, type OpenMode } from './page-server-routes.mts';
import { BLOCK_IMAGE_SCALE_KEY, CONFIG_SECTION, isSettingExplicit, readImageSettings, readLayoutSettings, readThemeSettings } from './preview-settings.mts';
import { evaluateTrustGate } from './workspace-trust.mts';

type CommandArgs = { resource?: string } | undefined;

type FilePreferences = Partial<Record<PreferenceKey, string>>;

const filePreferencesKey = 'filePreferences';

let preferencesStore: vscode.Memento | undefined;

/** The documents rendered so far (the most recent last), used to match a preview tab to its file. */
const renderedDocuments: string[] = [];

/** The message the next render of a document shows as a toast after a preference changed. */
const previewNotices = createNoticeStore(() => Date.now());

let extensionContext: vscode.ExtensionContext | undefined;

/** Node-only services injected by the desktop entry point; `undefined` in the web bundle. */
let desktopServices: DesktopServices | undefined;

/**
 * Wraps a command handler so it refuses to run until the workspace is
 * trusted. The menu `when` clauses already hide the gated commands in
 * Restricted Mode; this guard is the last line of defense for invocations
 * that bypass menus (keybindings, other extensions).
 */
function trustGated(handler: (args: unknown) => unknown): (args: unknown) => unknown {
    return (args: unknown): unknown => {
        const gate = evaluateTrustGate(vscode.workspace.isTrusted);
        if (!gate.allowed) {
            vscode.window.showErrorMessage(gate.message);
            return undefined;
        }
        return handler(args);
    };
}

function readConfiguration(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(CONFIG_SECTION, null);
}

function getFilePreferencesMap(): Record<string, FilePreferences> {
    if (!preferencesStore) {
        return {};
    }
    return preferencesStore.get<Record<string, FilePreferences>>(filePreferencesKey, {});
}

/**
 * Returns the content direction to use for a document: its per-file
 * override when present, otherwise the global setting.
 * @param resource The document URI as a string.
 */
function getContentDirection(resource: string | undefined): string {
    if (resource) {
        const prefs = getFilePreferencesMap()[resource];
        if (prefs && prefs.contentDirection) {
            return prefs.contentDirection;
        }
    }
    return readLayoutSettings(readConfiguration()).direction;
}

/**
 * Returns the content width to use for a document: its per-file override
 * when present, otherwise the global setting.
 * @param resource The document URI as a string.
 */
function getContentWidth(resource: string | undefined): string {
    if (resource) {
        const prefs = getFilePreferencesMap()[resource];
        if (prefs && prefs.contentWidth) {
            return prefs.contentWidth;
        }
    }
    return readLayoutSettings(readConfiguration()).width;
}

/**
 * Returns the color mode override stored for a document, if any.
 * @param resource The document URI as a string.
 */
function getColorMode(resource: string | undefined): string | undefined {
    if (!resource) {
        return undefined;
    }
    const prefs = getFilePreferencesMap()[resource];
    return prefs ? prefs.colorMode : undefined;
}

/**
 * Resolves the attributes the preview render wrapper carries for a
 * document, combining the global settings with its per-file overrides.
 * @param resource The document URI as a string, or `''` when unknown.
 */
function getRenderOptions(resource: string): RenderOptions {
    return {
        direction: getContentDirection(resource),
        width: getContentWidth(resource),
        themeMode: resolveColorMode(readThemeSettings(readConfiguration()).mode, getColorMode(resource)),
    };
}

/**
 * Stores a per-file preference override for the given document.
 * @param resource The document URI as a string.
 * @param key The preference to set.
 * @param value The new value.
 */
function setFilePreference(resource: string, key: PreferenceKey, value: string): void {
    if (!preferencesStore) {
        return;
    }
    const all = preferencesStore.get<Record<string, FilePreferences>>(filePreferencesKey, {});
    const filePrefs = all[resource] || {};
    filePrefs[key] = value;
    all[resource] = filePrefs;
    preferencesStore.update(filePreferencesKey, all);
}

/**
 * Removes all per-file preference overrides stored for a document.
 * @param resource The document URI as a string.
 */
function resetFilePreferences(resource: string): void {
    if (!preferencesStore) {
        return;
    }
    const all = preferencesStore.get<Record<string, FilePreferences>>(filePreferencesKey, {});
    if (all[resource]) {
        delete all[resource];
        preferencesStore.update(filePreferencesKey, all);
    }
}

/**
 * Activates the extension: registers the commands, subscribes a
 * configuration listener that refreshes the preview when the watched
 * settings change, and returns the Markdown-it extension hook.
 * @param context The extension context of the active session.
 * @param services Node-only services; only the desktop entry point passes them.
 */
export function activate(context: vscode.ExtensionContext, services?: DesktopServices): { extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt } {
    preferencesStore = context.workspaceState;
    extensionContext = context;
    desktopServices = services;

    const watchedKeys = ['colorTheme', 'contentDirection', 'contentWidth'].map((key) => `${CONFIG_SECTION}.${key}`);
    /**
     * Refreshes the preview when one of the watched setting keys changes.
     */
    function refreshPreviewOnSettingChange(event: vscode.ConfigurationChangeEvent): void {
        if (watchedKeys.some((key) => event.affectsConfiguration(key))) {
            vscode.commands.executeCommand('markdown.preview.refresh');
        }
    }

    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(refreshPreviewOnSettingChange));

    for (const option of preferenceOptions) {
        const handler = (args: CommandArgs): Promise<void> => setPreferenceCommand(option, args);
        context.subscriptions.push(vscode.commands.registerCommand(option.command, handler), vscode.commands.registerCommand(option.checkedCommand, handler));
    }
    for (const direction of ['increase', 'decrease'] as const) {
        context.subscriptions.push(vscode.commands.registerCommand(widthStepCommands[direction], (args: CommandArgs) => stepWidthCommand(direction, args)));
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('markdown-preview-gh.resetPreferences', resetPreferencesCommand),
        vscode.commands.registerCommand('markdown-preview-gh.reloadPreview', () => vscode.commands.executeCommand('markdown.preview.refresh')),
        vscode.commands.registerCommand(
            'markdown-preview-gh.openInBrowser',
            trustGated((args: unknown) => exportDocumentCommand(args, false))
        ),
        vscode.commands.registerCommand(
            'markdown-preview-gh.print',
            trustGated((args: unknown) => exportDocumentCommand(args, true))
        ),
        vscode.commands.registerCommand(
            'markdown-preview-gh.exportHtmlLight',
            trustGated((args: unknown) => exportHtmlCommand(args, 'light'))
        ),
        vscode.commands.registerCommand(
            'markdown-preview-gh.exportHtmlDark',
            trustGated((args: unknown) => exportHtmlCommand(args, 'dark'))
        ),
        vscode.commands.registerCommand(
            'markdown-preview-gh.exportPdf',
            trustGated((args: unknown) => exportPdfCommand(args))
        ),
        vscode.commands.registerCommand('markdown-preview-gh.openFileOnGitHub', (args: unknown) => openFileOnGitHubCommand(args))
    );

    registerBlockImageCommands(context);

    // The verdict of `Open File on GitHub` travels in the page of each preview
    // (`githubFile`), so every preview carries the answer for its own document.
    // The export paths read `getRenderOptions` directly and never start a check.
    githubVerdicts = createVerdictStore({
        check: checkGithubFile,
        refresh: () => void vscode.commands.executeCommand('markdown.preview.refresh'),
        log: logDiagnostic,
    });
    const gfmPlugin = createGfmPlugin((resource) => {
        rememberRendered(renderedDocuments, resource);
        return { ...getRenderOptions(resource), githubFile: githubVerdicts?.verdictFor(resource), notice: previewNotices.take(resource) };
    });
    return {
        /**
         * Receives the preview's Markdown-it instance.
         */
        extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt {
            return markdownIt.use(gfmPlugin);
        },
    };
}

/** The delays, in milliseconds after activation, at which the built-in preview command is looked for again. */
const blockImageRecheckDelaysMs = [250, 1000, 3000, 8000];

/** The key (in the global state) that remembers the one-time notice about the image scale. */
const blockImageScaleNoticeKey = 'markdown-preview-gh.blockImageScaleNoticeShown';

/**
 * Registers the "Copy This ... As PNG" commands and keeps their menu key in
 * step with the built-in preview command they depend on. The built-in
 * Markdown extension may finish activating after this one, and it can be
 * disabled while the window is open, so the key is recomputed shortly after
 * activation and whenever the set of extensions changes; every copy checks
 * once more before it runs.
 */
function registerBlockImageCommands(context: vscode.ExtensionContext): void {
    const controller: BlockImageController = createBlockImageController({
        listCommands: () => Promise.resolve(vscode.commands.getCommands(false)),
        executeCommand: (id, argument) => Promise.resolve(vscode.commands.executeCommand(id, argument)),
        setAvailable: (available) => Promise.resolve(vscode.commands.executeCommand('setContext', availabilityContextKey, available)).then(() => undefined),
        showError: (message) => void vscode.window.showErrorMessage(message),
        readScale: () => readImageSettings(readConfiguration()).scale,
        readRadius: () => readImageSettings(readConfiguration()).radius,
        isScaleExplicit: () => isSettingExplicit(readConfiguration(), BLOCK_IMAGE_SCALE_KEY),
        scaleNoticeShown: () => context.globalState.get<boolean>(blockImageScaleNoticeKey, false),
        markScaleNoticeShown: () => Promise.resolve(context.globalState.update(blockImageScaleNoticeKey, true)),
        showScaleNotice: async (message, action) => (await vscode.window.showInformationMessage(message, action)) === action,
        openScaleSettings: () =>
            Promise.resolve(vscode.commands.executeCommand('workbench.action.openSettings', `${CONFIG_SECTION}.${BLOCK_IMAGE_SCALE_KEY}`)).then(() => undefined),
    });
    for (const kind of blockKinds) {
        context.subscriptions.push(vscode.commands.registerCommand(blockCommandIds[kind], (args: unknown) => controller.copy(kind, args)));
    }
    const refresh = (): void => void controller.refresh();
    refresh();
    for (const delay of blockImageRecheckDelaysMs) {
        const timer = setTimeout(refresh, delay);
        context.subscriptions.push({ dispose: () => clearTimeout(timer) });
    }
    context.subscriptions.push(vscode.extensions.onDidChange(refresh));
}

/**
 * Stores the option chosen in the `Preferences` submenu as a per-file
 * preference of the document the menu was opened for, then refreshes the
 * preview.
 * @param option The option the command stands for.
 * @param args The command arguments carrying the document URI.
 */
async function setPreferenceCommand(option: PreferenceOption, args: CommandArgs): Promise<void> {
    const resource = resolvePreviewTarget(args);
    if (!resource) {
        return;
    }
    setFilePreference(resource, option.key, option.value);
    previewNotices.set(resource, option.label);
    await vscode.commands.executeCommand('markdown.preview.refresh');
}

/**
 * Moves the content width of the previewed document one preset up or down
 * (the keyboard shortcuts and the two width entries of the submenu).
 * @param direction Whether the width grows or shrinks.
 * @param args The command arguments carrying the document URI, if any.
 */
async function stepWidthCommand(direction: WidthDirection, args: CommandArgs): Promise<void> {
    const resource = resolvePreviewTarget(args);
    if (!resource) {
        return;
    }
    const width = stepWidth(getContentWidth(resource), direction);
    const option = preferenceOptions.find((item) => item.key === 'contentWidth' && item.value === width);
    setFilePreference(resource, 'contentWidth', width);
    previewNotices.set(resource, option ? option.label : width);
    await vscode.commands.executeCommand('markdown.preview.refresh');
}

/**
 * Finds the document a preference command is for: the menu argument when
 * there is one, otherwise the preview that has the focus (a keyboard
 * shortcut carries no argument).
 */
function resolvePreviewTarget(args: CommandArgs): string | undefined {
    if (args && args.resource) {
        return String(args.resource);
    }
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const label = vscode.window.tabGroups.activeTabGroup.activeTab?.label ?? '';
    let tab: PreviewTab;
    if (input instanceof vscode.TabInputCustom) {
        tab = { kind: 'custom', uri: input.uri.toString() };
    } else if (input instanceof vscode.TabInputWebview) {
        tab = { kind: 'webview', label };
    }
    return resolvePreviewResource(tab, renderedDocuments, previewFileName);
}

/**
 * The file name the preview puts in its tab title: the last segment of the
 * parsed URI path, which also covers URIs without a slash such as
 * `untitled:Untitled-1`.
 */
function previewFileName(resource: string): string {
    const path = vscode.Uri.parse(resource).path;
    return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Removes the per-file preferences of the document the command was invoked
 * for, then refreshes the preview.
 * @param args The command arguments carrying the document URI.
 */
async function resetPreferencesCommand(args: CommandArgs): Promise<void> {
    const resource = resolvePreviewTarget(args);
    if (!resource) {
        return;
    }
    resetFilePreferences(resource);
    previewNotices.set(resource, resetNotice);
    await vscode.commands.executeCommand('markdown.preview.refresh');
}

/**
 * Resolves the Markdown document a command was invoked for. Commands can be
 * triggered from the preview context menu (`{ resource: string }`), from an
 * editor menu (a `vscode.Uri`), or from the Command Palette (no argument).
 */
function resolveTargetUri(args: unknown): vscode.Uri | undefined {
    if (args instanceof vscode.Uri) {
        return args;
    }
    if (args && typeof args === 'object' && 'resource' in args && typeof args.resource === 'string' && args.resource) {
        return vscode.Uri.parse(args.resource);
    }
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.languageId === 'markdown') {
        return editor.document.uri;
    }
    return undefined;
}

/** The minimal surface of the built-in git extension API this feature uses. */
interface GitRemoteLike {
    name: string;
    fetchUrl?: string;
    pushUrl?: string;
}

interface GitChangeLike {
    uri: vscode.Uri;
    status: number;
}

interface GitRepositoryLike {
    rootUri: vscode.Uri;
    state: {
        HEAD?: { name?: string; commit?: string };
        remotes: GitRemoteLike[];
        indexChanges: GitChangeLike[];
        workingTreeChanges: GitChangeLike[];
        untrackedChanges: GitChangeLike[];
        onDidChange: (listener: () => void) => vscode.Disposable;
    };
    getObjectDetails(treeish: string, path: string): Promise<{ mode: string; object: string; size: number }>;
}

interface GitApiLike {
    getRepository(uri: vscode.Uri): GitRepositoryLike | null;
    /** Fires when git opens a repository, including the ones its first scan finds. */
    onDidOpenRepository: vscode.Event<unknown>;
    /** Fires when git moves from `uninitialized` to `initialized` (its first scan is over). */
    onDidChangeState: vscode.Event<unknown>;
}

interface GitExtensionLike {
    enabled: boolean;
    getAPI(version: 1): GitApiLike;
}

/** Diagnostic output channel, created only while diagnostic logging is on. */
let diagnosticLogChannel: vscode.OutputChannel | undefined;

/** Returns whether the `diagnosticLogging` setting is enabled. */
function isDiagnosticLoggingEnabled(): boolean {
    return readConfiguration().get<boolean>('diagnosticLogging', false);
}

/**
 * Returns the diagnostic output channel, creating it on first use. In the
 * web extension host, which has no output channels, returns `undefined`.
 */
function getDiagnosticLogChannel(): vscode.OutputChannel | undefined {
    if (!diagnosticLogChannel && typeof vscode.window.createOutputChannel === 'function') {
        diagnosticLogChannel = vscode.window.createOutputChannel('Markdown Preview GH');
    }
    return diagnosticLogChannel;
}

/**
 * Appends one line to the diagnostic output channel. A no-op unless the
 * `diagnosticLogging` setting is enabled, so the channel and its logging
 * stay dormant until they are needed for troubleshooting.
 */
function logDiagnostic(message: string): void {
    if (!isDiagnosticLoggingEnabled()) {
        return;
    }
    getDiagnosticLogChannel()?.appendLine(`${new Date().toISOString()} ${message}`);
}

/** Cached promise for the git API, so concurrent lookups activate it once. */
let gitApiPromise: Promise<GitApiLike | undefined> | undefined;

/**
 * The verdict of `Open File on GitHub` per document, carried by the page of
 * each preview. Created by `activate`; `undefined` before it and in the export paths.
 */
let githubVerdicts: VerdictStore | undefined;

/**
 * Resolves the API of the built-in git extension, activating it when needed.
 * Returns `undefined` when the extension is unavailable (web, disabled, or
 * not installed). Only a resolved API is kept: git can be disabled now and
 * enabled later, so a failure is tried again on the next check.
 */
function getGitApi(): Promise<GitApiLike | undefined> {
    if (!gitApiPromise) {
        const attempt = resolveGitApi();
        gitApiPromise = attempt;
        void attempt.then((api) => {
            if (!api && gitApiPromise === attempt) {
                gitApiPromise = undefined;
            }
        });
    }
    return gitApiPromise;
}

async function resolveGitApi(): Promise<GitApiLike | undefined> {
    const git = vscode.extensions.getExtension<GitExtensionLike>('vscode.git');
    if (!git) {
        logDiagnostic('git api: the vscode.git extension was not found');
        return undefined;
    }
    try {
        if (!git.isActive) {
            logDiagnostic('git api: activating vscode.git');
            await git.activate();
        }
        if (git.exports && git.exports.enabled) {
            logDiagnostic('git api: resolved');
            const api = git.exports.getAPI(1);
            watchGitStartup(api);
            return api;
        }
        logDiagnostic('git api: vscode.git exports are unavailable or disabled');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logDiagnostic(`git api: getAPI threw: ${message}`);
    }
    return undefined;
}

/**
 * Makes the verdicts follow the start of the git extension. This extension
 * can activate before git finishes its first scan (the first preview that
 * renders activates it), and until the scan reaches the document's
 * repository `getRepository` answers `null`, so an early verdict would stay
 * false. Every repository that opens, and the end of the first scan, work the
 * verdicts out again.
 */
function watchGitStartup(api: GitApiLike): void {
    extensionContext?.subscriptions.push(
        api.onDidOpenRepository(() => githubVerdicts?.recheckAll('repository opened')),
        api.onDidChangeState(() => githubVerdicts?.recheckAll('git state changed'))
    );
}

/** The repositories whose `git status` is already watched, by root. */
const watchedRepositories = new Set<string>();

/**
 * Works the verdicts out again whenever the repository's `git status`
 * finishes, so files created, committed, or deleted in the session change
 * their preview's menu as soon as git notices them. Watched once per repository.
 */
function watchRepositoryStatus(repository: GitRepositoryLike): void {
    const root = repository.rootUri.toString();
    if (watchedRepositories.has(root)) {
        return;
    }
    watchedRepositories.add(root);
    extensionContext?.subscriptions.push(repository.state.onDidChange(() => githubVerdicts?.recheckAll('git status')));
    logDiagnostic(`verdict: listening for git status updates of ${root}`);
}

/**
 * Works out whether a previewed document can be opened on github.com. It
 * throws when the git extension is not available, so the store keeps no
 * verdict and the next render tries again (git can be enabled later).
 */
async function checkGithubFile(resource: string): Promise<boolean> {
    const uri = vscode.Uri.parse(resource);
    const api = await getGitApi();
    if (!api) {
        throw new Error('the git extension is not available');
    }
    const repository = api.getRepository(uri);
    if (repository) {
        watchRepositoryStatus(repository);
    } else {
        logDiagnostic(`verdict: no repository found for ${resource} yet`);
    }
    return (await resolveGithubLocation(uri)) !== undefined;
}

/** Host names already resolved for SSH aliases; a lookup that found a host is kept for the session. */
const sshAliasLookups = new Map<string, Promise<string | undefined>>();

/**
 * Resolves the host name behind an SSH alias of a remote URL (for example
 * `git@github-work:owner/repo.git`) through the desktop `ssh -G` service.
 * Without that service (the web bundle) no alias can be resolved. A failed
 * lookup is not kept, so a later check tries again.
 */
function resolveSshAlias(alias: string): Promise<string | undefined> {
    let lookup = sshAliasLookups.get(alias);
    if (!lookup) {
        lookup = desktopServices ? desktopServices.resolveSshHost(alias) : Promise.resolve(undefined);
        sshAliasLookups.set(alias, lookup);
        const started = lookup;
        void started.then((host) => {
            logDiagnostic(`check: ssh alias ${alias} -> ${host ?? 'unresolved'}`);
            if (host === undefined && sshAliasLookups.get(alias) === started) {
                sshAliasLookups.delete(alias);
            }
        });
    }
    return lookup;
}

/**
 * Resolves the github.com location of a document: its repository's GitHub
 * remote, the current branch (or commit for a detached HEAD), and the
 * repository-relative path. Returns `undefined` when the document does not
 * belong to a repository with a GitHub remote, or when git does not track
 * it (ignored or untracked files cannot exist on github.com).
 */
async function resolveGithubLocation(uri: vscode.Uri): Promise<GithubFileLocation | undefined> {
    logDiagnostic(`check: ${uri.toString()}`);
    const api = await getGitApi();
    if (!api) {
        logDiagnostic('check: no git api available');
        return undefined;
    }
    const repository = api.getRepository(uri);
    if (!repository) {
        logDiagnostic(`check: no repository resolved for ${uri.toString()}`);
        return undefined;
    }
    const changes = [...repository.state.indexChanges, ...repository.state.workingTreeChanges, ...repository.state.untrackedChanges].map((change) => ({
        uri: change.uri.path,
        status: change.status,
    }));
    logDiagnostic(
        `check: repo ${repository.rootUri.path}; changes index=${repository.state.indexChanges.length} workingTree=${repository.state.workingTreeChanges.length} untracked=${repository.state.untrackedChanges.length}`
    );
    if (isIgnoredOrUntracked(changes, uri.path)) {
        logDiagnostic(`check: untracked or ignored -> hide (${uri.path})`);
        return undefined;
    }
    if (changes.length > 0) {
        const sample = changes
            .slice(0, 5)
            .map((change) => `${change.uri}:${change.status}`)
            .join(', ');
        logDiagnostic(`check: no match for ${uri.path}; sample changes: ${sample}`);
    }
    const repoRef = await findGithubRemoteResolved(repository.state.remotes, resolveSshAlias);
    if (!repoRef) {
        logDiagnostic('check: no github.com remote on this repository');
        return undefined;
    }
    const head = repository.state.HEAD;
    const branch = head ? (head.name ?? head.commit) : undefined;
    if (!branch) {
        logDiagnostic('check: no HEAD reference (empty repository)');
        return undefined;
    }
    const relativePath = computeRelativePath(repository.rootUri.path, uri.path);
    if (relativePath === undefined) {
        logDiagnostic(`check: ${uri.path} is outside the repository root ${repository.rootUri.path}`);
        return undefined;
    }
    // The authoritative check: the path must exist in the repository
    // history. The change lists above never report ignored files (git
    // status omits them), so this is what hides .gitignore'd documents,
    // new files before git status notices them, and staged-only files.
    try {
        await repository.getObjectDetails('HEAD', relativePath);
    } catch {
        logDiagnostic(`check: not in HEAD -> hide (${relativePath})`);
        return undefined;
    }
    logDiagnostic(`check: resolved ${repoRef.owner}/${repoRef.repo}@${branch}/${relativePath}`);
    return { ...repoRef, branch, relativePath };
}

/**
 * Opens the document on github.com. The preview context menu passes the
 * document URI; the menu entry is only visible while the preview's page
 * carries the verdict of its document, so a missing GitHub remote here is a
 * fallback error path (a stale page, or a keybinding).
 */
async function openFileOnGitHubCommand(args: unknown): Promise<void> {
    logDiagnostic(`command: invoked with ${JSON.stringify(args)}`);
    const uri = resolveTargetUri(args);
    if (!uri) {
        vscode.window.showErrorMessage('Open a Markdown file to use this command.');
        return;
    }
    const location = await resolveGithubLocation(uri);
    if (!location) {
        vscode.window.showErrorMessage('This file cannot be opened on GitHub. It is not tracked by git or its repository has no GitHub remote.');
        return;
    }
    const url = buildGithubFileUrl(location);
    logDiagnostic(`command: opening ${url}`);
    const opened = await vscode.env.openExternal(vscode.Uri.parse(url));
    if (!opened) {
        vscode.window.showErrorMessage(`Could not open the file on GitHub: ${url}`);
    }
}

/**
 * Reads and concatenates every stylesheet the extension contributes to the
 * Markdown preview, so the exported page is styled exactly like the preview.
 */
async function readPreviewStyles(ctx: vscode.ExtensionContext): Promise<string> {
    const decoder = new TextDecoder('utf-8');
    const manifestUri = vscode.Uri.joinPath(ctx.extensionUri, 'package.json');
    const manifest = JSON.parse(decoder.decode(await vscode.workspace.fs.readFile(manifestUri)));
    const stylePaths: string[] = (manifest.contributes && manifest.contributes['markdown.previewStyles']) || [];
    const contents = await Promise.all(
        stylePaths.map(async (stylePath) => {
            const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ctx.extensionUri, stylePath));
            return decoder.decode(bytes);
        })
    );
    return contents.join('\n');
}

/**
 * Reads the math stylesheet an exported page needs to show its formulas, or
 * returns `undefined` for a document without formulas. The preview gets these
 * rules from VS Code's own math extension, which a standalone page cannot
 * reach, so the page carries its own copy with the fonts inlined.
 */
async function readKatexCss(ctx: vscode.ExtensionContext, bodyHtml: string): Promise<string | undefined> {
    if (!hasMathHtml(bodyHtml)) {
        return undefined;
    }
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'katex-export.css'));
    return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Reads the inline scripts the exported page needs to render its diagrams in
 * the browser, so the export command never opens a temporary webview in VS
 * Code: the small bootstrap plus the official minified UMD library builds
 * (the zenuml library only for documents that contain zenuml).
 */
async function readExportScripts(ctx: vscode.ExtensionContext, hasZenuml: boolean): Promise<{ mermaidScript: string; mermaidLibrary: string; zenumlLibrary?: string } | undefined> {
    const decoder = new TextDecoder('utf-8');
    const read = async (name: string): Promise<string> => decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ctx.extensionUri, 'dist', name)));
    const mermaidScript = await read('mermaid-export.js');
    const mermaidLibrary = await read('mermaid.min.js');
    const zenumlLibrary = hasZenuml ? await read('zenuml.min.js') : undefined;
    return { mermaidScript, mermaidLibrary, zenumlLibrary };
}

/**
 * Resolves the theme the exported page must carry: the preview's active
 * theme mode, with `auto` following the editor's light/dark color theme.
 */
function exportTheme(resource: string): ThemeMode {
    const mode = getRenderOptions(resource).themeMode;
    const hostIsDark = vscode.window.activeColorTheme.kind !== vscode.ColorThemeKind.Light;
    return resolveExportThemeMode(mode, hostIsDark);
}

/**
 * Renders the target document with VS Code's Markdown engine (which applies
 * this extension's plugin), writes it as a standalone HTML page into the
 * extension's global storage, and opens it in the default browser.
 * @param autoPrint Open the browser's print dialog once loaded.
 */
async function exportDocumentCommand(args: unknown, autoPrint: boolean): Promise<void> {
    const ctx = extensionContext;
    if (!ctx) {
        return;
    }
    const uri = resolveTargetUri(args);
    if (!uri) {
        vscode.window.showErrorMessage('Open a Markdown file to use this command.');
        return;
    }
    const mode = chooseOpenMode(vscode.env.remoteName, desktopServices !== undefined);
    if (mode === 'unsupported') {
        vscode.window.showErrorMessage('Open in Browser and Print are not available in this window.');
        return;
    }
    const release = exportGuard.tryEnter(uri.toString());
    if (!release) {
        vscode.window.showInformationMessage('This page is already being prepared.');
        return;
    }
    try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Markdown Preview GH: preparing the page...' }, () =>
            prepareAndOpenPage(ctx, uri, mode, autoPrint)
        );
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to export Markdown preview: ${message}`);
    } finally {
        release();
    }
}

/** Guards `Open in Browser` and `Print...` so a repeated click does not queue a second export. */
const exportGuard = createBusyGuard();

/**
 * Renders the document, builds the standalone page, and opens it in the
 * browser: as a local file in a local window, through the page server in a
 * remote window.
 * @throws When the page cannot be built or opened.
 */
async function prepareAndOpenPage(ctx: vscode.ExtensionContext, uri: vscode.Uri, mode: OpenMode, autoPrint: boolean): Promise<void> {
    const document = await vscode.workspace.openTextDocument(uri);
    const bodyHtml = await vscode.commands.executeCommand<unknown>('markdown.api.render', document);
    if (typeof bodyHtml !== 'string') {
        throw new Error('The Markdown renderer did not return any HTML.');
    }
    const theme = exportTheme(uri.toString());
    const prepared = prepareMermaidHtml(bodyHtml);
    const scripts = prepared.hasMermaid ? await readExportScripts(ctx, prepared.hasZenuml) : undefined;
    const css = await readPreviewStyles(ctx);
    const katexCss = await readKatexCss(ctx, prepared.html);
    const displayName = uri.path.split('/').pop() || 'document';
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);

    if (mode === 'served') {
        // The page cannot be a local file here, so it is served and the
        // port is forwarded. Links stay as written and local images are
        // embedded: a `file:///` link would point at the wrong machine.
        // Images that stay links are not reported: the page is temporary.
        const body = await prepareExportBody(prepared.html, {
            bases:
                uri.scheme === 'untitled'
                    ? undefined
                    : {
                          documentDirUrl: `${vscode.Uri.joinPath(uri, '..').toString()}/`,
                          workspaceFolderUrl: workspaceFolder ? `${workspaceFolder.uri.toString()}/` : undefined,
                      },
            source: workspaceImageSource,
        });
        const servedHtml = buildStandaloneHtml({ title: displayName, bodyHtml: body.html, css, autoPrint, theme, katexCss, ...scripts });
        await openServedPage(ctx, servedHtml);
        return;
    }

    const bases =
        uri.scheme === 'file'
            ? {
                  documentDirUrl: `${vscode.Uri.joinPath(uri, '..').toString()}/`,
                  workspaceFolderUrl: workspaceFolder?.uri.scheme === 'file' ? `${workspaceFolder.uri.toString()}/` : undefined,
              }
            : undefined;
    const bodyWithUrls = resolveDocumentUrls(prepared.html, bases);
    const html = buildStandaloneHtml({ title: displayName, bodyHtml: bodyWithUrls, css, autoPrint, theme, katexCss, ...scripts });

    await vscode.workspace.fs.createDirectory(ctx.globalStorageUri);
    const outputUri = vscode.Uri.joinPath(ctx.globalStorageUri, exportFileName(uri.toString(), displayName));
    await vscode.workspace.fs.writeFile(outputUri, new TextEncoder().encode(html));

    const fileUri = toLocalFileUri(outputUri);
    if (!fileUri) {
        throw new Error(`The exported page is not stored on the local disk and cannot be opened in the browser: ${outputUri.toString()}`);
    }
    await openLocalFile(fileUri);
}

/** Opens a local page in the default browser. */
async function openLocalFile(fileUri: vscode.Uri): Promise<void> {
    const opened = await vscode.env.openExternal(fileUri);
    if (!opened) {
        throw new Error(`Could not open the exported page in the browser: ${fileUri.fsPath}`);
    }
}

/**
 * Serves the page from the extension host, maps its address for the local
 * machine (which sets up port forwarding in a remote window), and opens it in
 * the browser. The server is stopped with the extension.
 */
async function openServedPage(ctx: vscode.ExtensionContext, html: string): Promise<void> {
    const services = desktopServices;
    if (!services) {
        throw new Error('The page server is not available in this window.');
    }
    const page = await services.servePage(html);
    ctx.subscriptions.push({ dispose: page.dispose });
    try {
        const external = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${page.port}${page.path}`));
        const opened = await vscode.env.openExternal(external);
        if (!opened) {
            throw new Error(`Could not open the page in the browser: ${external.toString()}`);
        }
    } catch (error) {
        page.dispose();
        throw error;
    }
}

/** Reads local images through the workspace file system, on desktop and on the web. */
const workspaceImageSource: ImageSource = {
    async size(url: string): Promise<number> {
        return (await vscode.workspace.fs.stat(vscode.Uri.parse(url))).size;
    },
    async read(url: string): Promise<Uint8Array> {
        return vscode.workspace.fs.readFile(vscode.Uri.parse(url));
    },
};

/**
 * Resolves where an HTML export is written. An explicit `target` (a URI
 * string or a file system path) skips the save dialog, which allows
 * keybindings, tasks, and tests to export without interaction.
 * @returns `undefined` when the user cancels the dialog.
 */
async function resolveExportTarget(
    args: unknown,
    source: vscode.Uri,
    format: { label: string; extension: string } = { label: 'HTML', extension: 'html' }
): Promise<vscode.Uri | undefined> {
    if (args && typeof args === 'object' && 'target' in args && typeof args.target === 'string' && args.target) {
        return isUriString(args.target) ? vscode.Uri.parse(args.target) : vscode.Uri.file(args.target);
    }
    const stem = (source.path.split('/').pop() || 'document').replace(/\.[^.]*$/, '');
    return vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(source, '..', `${stem}.${format.extension}`),
        filters: { [format.label]: [format.extension] },
        saveLabel: 'Export',
    });
}

/**
 * Renders the document and builds a standalone page pinned to a theme, with
 * its local images embedded and its links left as written.
 */
async function buildEmbeddedPage(ctx: vscode.ExtensionContext, uri: vscode.Uri, theme: ThemeMode): Promise<{ html: string; hasMermaid: boolean }> {
    const document = await vscode.workspace.openTextDocument(uri);
    const bodyHtml = await vscode.commands.executeCommand<unknown>('markdown.api.render', document);
    if (typeof bodyHtml !== 'string') {
        throw new Error('The Markdown renderer did not return any HTML.');
    }
    const prepared = prepareMermaidHtml(bodyHtml);
    const scripts = prepared.hasMermaid ? await readExportScripts(ctx, prepared.hasZenuml) : undefined;
    const css = await readPreviewStyles(ctx);
    const katexCss = await readKatexCss(ctx, prepared.html);
    const displayName = uri.path.split('/').pop() || 'document';
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    const body = await prepareExportBody(prepared.html, {
        bases:
            uri.scheme === 'untitled'
                ? undefined
                : {
                      documentDirUrl: `${vscode.Uri.joinPath(uri, '..').toString()}/`,
                      workspaceFolderUrl: workspaceFolder ? `${workspaceFolder.uri.toString()}/` : undefined,
                  },
        source: workspaceImageSource,
    });
    return { html: buildStandaloneHtml({ title: displayName, bodyHtml: body.html, css, theme, katexCss, ...scripts }), hasMermaid: prepared.hasMermaid };
}

/** Guards the PDF export so a repeated click does not start a second browser. */
const pdfGuard = createBusyGuard();

/**
 * Shows the notification for a missing browser and runs the action the user
 * picks.
 */
async function reportMissingBrowser(lookup: Exclude<BrowserLookup, { kind: 'found' }>, format: 'PDF' | 'PNG', resource: vscode.Uri, services: DesktopServices): Promise<void> {
    const machine = describeMachine(vscode.env.remoteName, services.readHostInfo());
    const notice = describeMissingBrowser(lookup, format, machine);
    const choice = await vscode.window.showErrorMessage(notice.message, ...notice.actions);
    const followUp = followUpCommand(choice, resource.toString());
    if (followUp) {
        await vscode.commands.executeCommand(followUp.command, ...followUp.args);
    }
}

/** Shows why the PDF export failed and opens the guide when the user picks that button. */
async function reportPdfFailure(error: unknown): Promise<void> {
    const notice = describePdfFailure(error);
    const choice = await vscode.window.showErrorMessage(notice.message, ...notice.actions);
    const guide = guideUrlFor(choice);
    if (guide) {
        await vscode.env.openExternal(vscode.Uri.parse(guide));
    }
}

/**
 * Exports the target document as a PDF through an installed Chromium-based
 * browser. The page is always light, like `Print...`. The progress
 * notification has a Cancel button that stops the browser.
 */
async function exportPdfCommand(args: unknown): Promise<void> {
    const ctx = extensionContext;
    const services = desktopServices;
    if (!ctx) {
        return;
    }
    if (!services) {
        vscode.window.showErrorMessage('Export as PDF is not available in this window.');
        return;
    }
    const uri = resolveTargetUri(args);
    if (!uri) {
        vscode.window.showErrorMessage('Open a Markdown file to use this command.');
        return;
    }
    const lookup = services.detectBrowser(readConfiguration().get<string>('export.browserPath', ''));
    if (lookup.kind !== 'found') {
        await reportMissingBrowser(lookup, 'PDF', uri, services);
        return;
    }
    const release = pdfGuard.tryEnter(uri.toString());
    if (!release) {
        vscode.window.showInformationMessage('This PDF is already being exported.');
        return;
    }
    try {
        const outputUri = await resolveExportTarget(args, uri, { label: 'PDF', extension: 'pdf' });
        if (!outputUri) {
            return;
        }
        const cancelled = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Markdown Preview GH: exporting PDF...', cancellable: true },
            (_progress, token) => renderPdfFile(ctx, services, lookup.path, uri, outputUri, token)
        );
        if (!cancelled) {
            void announceExportedFile(outputUri);
        }
    } catch (error) {
        // Not awaited: an open notification must not keep the repeat guard held.
        void reportPdfFailure(error);
    } finally {
        release();
    }
}

/**
 * Builds the light page, prints it in the browser, and writes the PDF.
 * @returns `true` when the user cancelled; nothing is written then.
 */
async function renderPdfFile(
    ctx: vscode.ExtensionContext,
    services: DesktopServices,
    browserPath: string,
    uri: vscode.Uri,
    outputUri: vscode.Uri,
    token: vscode.CancellationToken
): Promise<boolean> {
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() => controller.abort());
    const pageUri = vscode.Uri.joinPath(ctx.globalStorageUri, `pdf-${exportFileName(uri.toString(), 'document')}`);
    try {
        const page = await buildEmbeddedPage(ctx, uri, 'light');
        await vscode.workspace.fs.createDirectory(ctx.globalStorageUri);
        await vscode.workspace.fs.writeFile(pageUri, new TextEncoder().encode(page.html));
        const fileUri = toLocalFileUri(pageUri);
        if (!fileUri) {
            throw new Error(`The temporary page is not stored on the local disk: ${pageUri.toString()}`);
        }
        const headless = await services.openHeadlessPage({ executablePath: browserPath, url: fileUri.toString(), waitForMarker: page.hasMermaid, signal: controller.signal });
        try {
            await vscode.workspace.fs.writeFile(outputUri, await printPageToPdf(headless));
        } finally {
            await headless.dispose();
        }
        return false;
    } catch (error) {
        if (controller.signal.aborted) {
            return true;
        }
        throw error;
    } finally {
        subscription.dispose();
        try {
            await vscode.workspace.fs.delete(pageUri);
        } catch {
            // The temporary page may not exist when the export failed early.
        }
    }
}

/**
 * Tells the user where the exported file was written and offers a button
 * that opens it in the default browser. Only the location is reported:
 * images that stayed links are not. The notification never blocks the
 * command.
 */
async function announceExportedFile(outputUri: vscode.Uri): Promise<void> {
    const openLabel = 'Open File';
    const location = outputUri.scheme === 'file' ? outputUri.fsPath : outputUri.toString();
    // A remote window writes to the remote disk, which the local browser cannot open.
    const localUri = vscode.env.remoteName ? undefined : toLocalFileUri(outputUri);
    try {
        const message = `Exported to ${location}`;
        const choice = localUri ? await vscode.window.showInformationMessage(message, openLabel) : await vscode.window.showInformationMessage(message);
        if (choice === openLabel && localUri) {
            await openLocalFile(localUri);
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to open the exported file: ${message}`);
    }
}

/**
 * Exports the target document as a self-contained HTML file pinned to the
 * given theme: local images are embedded, internet images stay links, and
 * relative links are rewritten to work from the output folder.
 */
async function exportHtmlCommand(args: unknown, theme: ThemeMode): Promise<void> {
    const ctx = extensionContext;
    if (!ctx) {
        return;
    }
    const uri = resolveTargetUri(args);
    if (!uri) {
        vscode.window.showErrorMessage('Open a Markdown file to use this command.');
        return;
    }
    try {
        const outputUri = await resolveExportTarget(args, uri);
        if (!outputUri) {
            return;
        }
        const page = await buildEmbeddedPage(ctx, uri, theme);
        await vscode.workspace.fs.writeFile(outputUri, new TextEncoder().encode(page.html));
        void announceExportedFile(outputUri);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to export Markdown as HTML: ${message}`);
    }
}
