/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import MarkdownIt from 'markdown-it';
import { createBuildOptions } from '../build/bundle.mts';

/** A minimal file-URI stand-in: keeps the raw string and decodes its path. */
class FakeUri {
    private readonly raw: string;

    private constructor(raw: string) {
        this.raw = raw;
    }

    static parse(raw: string): FakeUri {
        return new FakeUri(raw);
    }

    static file(raw: string): FakeUri {
        return new FakeUri(raw);
    }

    toString(): string {
        return this.raw;
    }

    get scheme(): string {
        return 'file';
    }

    get path(): string {
        const schemeEnd = this.raw.indexOf('://');
        const rest = schemeEnd === -1 ? this.raw : this.raw.slice(schemeEnd + 3);
        const slash = rest.indexOf('/');
        const rawPath = slash === -1 ? rest : rest.slice(slash);
        try {
            return decodeURIComponent(rawPath);
        } catch {
            return rawPath;
        }
    }

    get fsPath(): string {
        return this.path;
    }
}

interface FakeChange {
    uri: FakeUri;
    status: number;
}

interface FakeRepo {
    rootUri: FakeUri;
    state: {
        HEAD?: { name?: string; commit?: string };
        remotes: Array<{ name: string; fetchUrl?: string; pushUrl?: string }>;
        indexChanges: FakeChange[];
        workingTreeChanges: FakeChange[];
        untrackedChanges: FakeChange[];
        onDidChange: (listener: () => void) => { dispose: () => void };
    };
    fireStatus: () => void;
    committedPaths: Set<string>;
    getObjectDetails(treeish: string, relPath: string): Promise<{ mode: string; object: string; size: number }>;
}

interface Harness {
    setContext: Map<string, unknown>;
    commands: Map<string, (args: unknown) => unknown>;
    opened: string[];
    errors: string[];
    fireActiveEditor: (editor: unknown) => void;
    fireDocOpen: (document: unknown) => void;
    fireRepositoryOpened: () => void;
    fireGitState: () => void;
    fireTabsChange: () => void;
    window: { activeTextEditor: unknown; activeTab: unknown };
    /** What the git extension reports: `getRepository` answers null while hidden, and the extension is absent while missing. */
    git: { repositoryHidden: boolean; missing: boolean };
    outputLines: string[];
    outputChannelCreated: boolean;
}

/** A stand-in for `vscode.TabInputCustom`. */
class FakeTabInputCustom {
    readonly uri: FakeUri;
    readonly viewType: string;

    constructor(uri: FakeUri, viewType: string) {
        this.uri = uri;
        this.viewType = viewType;
    }
}

const previewEditorViewType = 'vscode.markdown.preview.editor';

const githubContextKey = 'markdownPreviewGh.isGitHubRepo';
const openFileCommand = 'markdown-preview-gh.openFileOnGitHub';
const trackedUri = 'file:///c%3A/work/repo/docs/tracked.md';
const untrackedUri = 'file:///c%3A/work/repo/notes.md';

/** Builds a repository whose status the test can update and fire at will. */
function buildRepo(initial: { workingTree?: FakeChange[]; untracked?: FakeChange[] }, committed: string[] = []): FakeRepo {
    let statusListener: (() => void) | undefined;
    const repo: FakeRepo = {
        rootUri: FakeUri.parse('file:///c%3A/work/repo'),
        state: {
            HEAD: { name: 'main', commit: 'abc123' },
            remotes: [{ name: 'origin', fetchUrl: 'https://github.com/owner/repo.git' }],
            indexChanges: [],
            workingTreeChanges: initial.workingTree ?? [],
            untrackedChanges: initial.untracked ?? [],
            onDidChange: (listener: () => void) => {
                statusListener = listener;
                return { dispose: () => {} };
            },
        },
        fireStatus: () => statusListener?.(),
        committedPaths: new Set(committed),
        getObjectDetails: (treeish, relPath) =>
            treeish === 'HEAD' && repo.committedPaths.has(relPath)
                ? Promise.resolve({ mode: '100644', object: 'abc', size: 1 })
                : Promise.reject(new Error(`path ${relPath} not in ${treeish}`)),
    };
    return repo;
}

/** Builds the extension bundle in memory, once per test run. */
let extensionBundle: Promise<string> | undefined;

function getExtensionBundle(): Promise<string> {
    if (!extensionBundle) {
        extensionBundle = (async () => {
            const outDir = path.join(os.tmpdir(), 'mpgh-github-command-test');
            for (const config of createBuildOptions({ production: false, outDir })) {
                const result = await esbuild.build({ ...config, write: false, sourcemap: false, logLevel: 'silent' });
                for (const file of result.outputFiles) {
                    if (path.basename(file.path) === 'extension.js') {
                        return file.text;
                    }
                }
            }
            throw new Error('the extension bundle was not produced');
        })();
    }
    return extensionBundle;
}

/** Loads the real extension bundle with a vscode stand-in and activates it. */
async function activateExtension(vscodeStub: Record<string, unknown>, sshHosts: Record<string, string> = {}): Promise<{ extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt }> {
    const code = await getExtensionBundle();
    const module = { exports: {} as Record<string, unknown> };
    vm.runInNewContext(code, {
        module,
        exports: module.exports,
        require: (specifier: string) => {
            // The desktop bundle loads the page server's Node built-ins; this
            // test never serves a page, so empty stand-ins are enough. The
            // `ssh -G` lookup of an SSH alias goes through `execFile`, which
            // answers from the table the test passes in.
            if (specifier === 'node:child_process') {
                return {
                    execFile: (_file: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
                        const host = sshHosts[args[1]];
                        callback(host ? null : new Error('no such alias'), host ? `hostname ${host}\n` : '');
                    },
                };
            }
            if (specifier.startsWith('node:')) {
                return {};
            }
            assert.equal(specifier, 'vscode');
            return vscodeStub;
        },
        URL,
        console,
        setTimeout,
        clearTimeout,
    });
    const activate = module.exports.activate as (context: unknown) => { extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt };
    const context = {
        workspaceState: { get: () => ({}), update: () => undefined },
        subscriptions: [] as unknown[],
    };
    return activate(context);
}

/** Renders a document through the extension's plugin, as the built-in preview does. */
function renderPreview(api: { extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt }, document: string): void {
    api.extendMarkdownIt(new MarkdownIt()).render('# title\n', { currentDocument: FakeUri.parse(document) });
}

/** Builds the vscode stand-in and returns the harness the test drives. */
function createHarness(repo: FakeRepo, options: { diagnosticLogging?: boolean } = {}): { harness: Harness; vscodeStub: Record<string, unknown> } {
    const harness: Harness = {
        setContext: new Map(),
        commands: new Map(),
        opened: [],
        errors: [],
        fireActiveEditor: () => {},
        fireDocOpen: () => {},
        fireRepositoryOpened: () => {},
        fireGitState: () => {},
        fireTabsChange: () => {},
        window: { activeTextEditor: undefined, activeTab: undefined },
        git: { repositoryHidden: false, missing: false },
        outputLines: [],
        outputChannelCreated: false,
    };
    const gitApi = {
        getRepository: () => (harness.git.repositoryHidden ? null : repo),
        onDidOpenRepository: (listener: () => void) => {
            harness.fireRepositoryOpened = listener;
            return { dispose: () => {} };
        },
        onDidChangeState: (listener: () => void) => {
            harness.fireGitState = listener;
            return { dispose: () => {} };
        },
    };
    const vscodeStub = {
        Uri: FakeUri,
        TabInputCustom: FakeTabInputCustom,
        extensions: {
            getExtension: (id: string) =>
                id === 'vscode.git' && !harness.git.missing
                    ? {
                          isActive: true,
                          exports: { enabled: true, getAPI: () => gitApi },
                      }
                    : undefined,
            onDidChange: () => ({ dispose: () => {} }),
        },
        commands: {
            getCommands: async () => [...harness.commands.keys()],
            registerCommand: (id: string, handler: (args: unknown) => unknown) => {
                harness.commands.set(id, handler);
                return { dispose: () => {} };
            },
            executeCommand: async (id: string, ...args: unknown[]) => {
                if (id === 'setContext') {
                    harness.setContext.set(String(args[0]), args[1]);
                }
                return undefined;
            },
        },
        window: {
            get activeTextEditor() {
                return harness.window.activeTextEditor;
            },
            onDidChangeActiveTextEditor: (listener: (editor: unknown) => void) => {
                harness.fireActiveEditor = listener;
                return { dispose: () => {} };
            },
            onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
            tabGroups: {
                get activeTabGroup() {
                    return { activeTab: harness.window.activeTab === undefined ? undefined : { input: harness.window.activeTab } };
                },
                onDidChangeTabs: (listener: () => void) => {
                    harness.fireTabsChange = listener;
                    return { dispose: () => {} };
                },
            },
            showErrorMessage: (message: string) => {
                harness.errors.push(message);
                return Promise.resolve(undefined);
            },
            createOutputChannel: () => {
                harness.outputChannelCreated = true;
                return { appendLine: (line: string) => harness.outputLines.push(line) };
            },
        },
        workspace: {
            onDidChangeConfiguration: () => ({ dispose: () => {} }),
            onDidOpenTextDocument: (listener: (document: unknown) => void) => {
                harness.fireDocOpen = listener;
                return { dispose: () => {} };
            },
            getConfiguration: () => ({
                get: (key: string, fallback: unknown) => (key === 'diagnosticLogging' ? (options.diagnosticLogging ?? false) : fallback),
            }),
        },
        env: {
            openExternal: async (uri: unknown) => {
                harness.opened.push(String(uri));
                return true;
            },
        },
    };
    return { harness, vscodeStub };
}

/** Lets the asynchronous context-key updates settle. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

test('the context key hides an untracked document under the mixed setting', async () => {
    const repo = buildRepo({ workingTree: [{ uri: FakeUri.parse(untrackedUri), status: 7 }] });
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('the context key hides an untracked document under the separate setting', async () => {
    const repo = buildRepo({ untracked: [{ uri: FakeUri.parse(untrackedUri), status: 7 }] });
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('the context key hides an ignored document', async () => {
    const repo = buildRepo({ workingTree: [{ uri: FakeUri.parse(untrackedUri), status: 8 }] });
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('a tracked document sets the key and the command opens the GitHub URL', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), true);

    await harness.commands.get(openFileCommand)!({ resource: trackedUri });
    await flush();
    assert.deepEqual(harness.opened, ['https://github.com/owner/repo/blob/main/docs/tracked.md']);
    assert.equal(harness.errors.length, 0);
});

test('the untracked command refuses to open and reports an error', async () => {
    const repo = buildRepo({ untracked: [{ uri: FakeUri.parse(untrackedUri), status: 7 }] });
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    await harness.commands.get(openFileCommand)!({ resource: untrackedUri });
    await flush();
    assert.equal(harness.opened.length, 0);
    assert.equal(harness.errors.length, 1);
});

test('an untracked document in a remote workspace is hidden although its URI scheme differs', async () => {
    const repo = buildRepo({ workingTree: [{ uri: FakeUri.parse('file:///home/user/work/repo/notes.md'), status: 7 }] });
    repo.rootUri = FakeUri.parse('file:///home/user/work/repo');
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = {
        document: { languageId: 'markdown', uri: FakeUri.parse('vscode-remote://wsl+ubuntu/home/user/work/repo/notes.md') },
    };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('a new uncommitted file is hidden even before git status reports it', async () => {
    const repo = buildRepo({});
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    // Not in the change lists and not in HEAD: hidden immediately, with no
    // brief window where the item shows.
    assert.equal(harness.setContext.get(githubContextKey), false);

    // git status later reports the file as untracked: still hidden.
    repo.state.workingTreeChanges.push({ uri: FakeUri.parse(untrackedUri), status: 7 });
    repo.fireStatus();
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('a gitignored document is hidden although the change lists never report it', async () => {
    // The user's scenario: `.vsenv/` is ignored, git status omits ignored
    // files, so every change list stays empty and only the HEAD check can
    // tell the document is not on github.com.
    const repo = buildRepo({});
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('switching to a non-markdown editor keeps the key for the open previews', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);

    // The user clicks the Output panel: a non-markdown editor becomes
    // active. The previews are still on screen, so the key must stay.
    harness.window.activeTextEditor = { document: { languageId: 'log', uri: FakeUri.parse('output:extension-output') } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('diagnostic logging stays off by default', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.outputChannelCreated, false);
    assert.equal(harness.outputLines.length, 0);
});

test('enabling diagnostic logging writes the checks to the output channel', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    await activateExtension(vscodeStub);
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.outputChannelCreated, true);
    assert.ok(harness.outputLines.length > 0);
    assert.match(harness.outputLines.join('\n'), /check: resolved owner\/repo@main\/docs\/tracked\.md/);
});

test('a repository whose remote uses an SSH alias for github.com shows the entry and opens the GitHub URL', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@github-work:owner/repo.git', pushUrl: 'git@github-work:owner/repo.git' }];
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub, { 'github-work': 'github.com' });
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), true);
    await harness.commands.get(openFileCommand)!({ resource: trackedUri });
    await flush();
    assert.deepEqual(harness.opened, ['https://github.com/owner/repo/blob/main/docs/tracked.md']);
});

test('an SSH alias that points at another host keeps the entry hidden', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@gitlab-work:owner/repo.git' }];
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub, { 'gitlab-work': 'gitlab.com' });
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('an SSH alias that ssh cannot resolve keeps the entry hidden and is logged', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@unknown-alias:owner/repo.git' }];
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    await activateExtension(vscodeStub, {});
    await flush();

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
    assert.match(harness.outputLines.join('\n'), /ssh alias unknown-alias -> unresolved/);
});

test('a document shown only as a preview editor sets the key and the menu command opens it', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), previewEditorViewType);
    await activateExtension(vscodeStub);
    await flush();

    // No text editor exists: the preview editor is the only tab of the window.
    assert.equal(harness.window.activeTextEditor, undefined);
    assert.equal(harness.setContext.get(githubContextKey), true);

    await harness.commands.get(openFileCommand)!({ resource: trackedUri });
    await flush();
    assert.deepEqual(harness.opened, ['https://github.com/owner/repo/blob/main/docs/tracked.md']);
});

test('switching to another preview editor tab recomputes the key for its document', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), previewEditorViewType);
    await activateExtension(vscodeStub);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);

    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(untrackedUri), previewEditorViewType);
    harness.fireTabsChange();
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);

    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), previewEditorViewType);
    harness.fireTabsChange();
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('a key computed before git found the repository is corrected when the repository opens', async () => {
    // The reported case: VS Code opens a workspace and a preview is shown at
    // once; git has not scanned yet, so getRepository answers null.
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.git.repositoryHidden = true;
    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), previewEditorViewType);
    await activateExtension(vscodeStub);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);

    harness.git.repositoryHidden = false;
    harness.fireRepositoryOpened();
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('the end of the first git scan also corrects the key', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.git.repositoryHidden = true;
    await activateExtension(vscodeStub);
    await flush();
    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);

    harness.git.repositoryHidden = false;
    harness.fireGitState();
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('a burst of git events costs at most two checks', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), previewEditorViewType);
    await activateExtension(vscodeStub);
    await flush();
    const before = harness.outputLines.filter((line) => line.includes('key: recheck')).length;

    for (let index = 0; index < 20; index += 1) {
        harness.fireRepositoryOpened();
    }
    await flush();
    const rechecks = harness.outputLines.filter((line) => line.includes('key: recheck')).length - before;
    assert.ok(rechecks >= 1 && rechecks <= 2, `rechecks: ${rechecks}`);
});

test('a git extension that is missing at first and present later is found again', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.git.missing = true;
    await activateExtension(vscodeStub);
    await flush();
    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);

    harness.git.missing = false;
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('an older check that ends after a newer one cannot overwrite the key', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    await activateExtension(vscodeStub);
    await flush();

    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => {
        releaseSlow = resolve;
    });
    const original = repo.getObjectDetails;
    repo.getObjectDetails = async (treeish, relPath) => {
        if (relPath === 'docs/tracked.md') {
            await slowGate;
        }
        return original(treeish, relPath);
    };

    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    // The slow check for the tracked file is waiting; the user moves to an untracked file.
    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(untrackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);

    releaseSlow();
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false, 'the late answer for the old document must be dropped');
});

test('a side preview restored alone after a reload names its document through its rendering', async () => {
    // The reported case: no text editor and no preview editor tab (the side
    // preview is a webview panel), so only the rendering knows the document.
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false, 'nothing names a document yet');

    renderPreview(api, trackedUri);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('a rendering never replaces the document an editor already named', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);
    await flush();
    harness.window.activeTextEditor = { document: { languageId: 'markdown', uri: FakeUri.parse(trackedUri) } };
    harness.fireActiveEditor(harness.window.activeTextEditor);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);

    // Another preview (an untracked file) renders in the background.
    renderPreview(api, untrackedUri);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), true);
});

test('a rendering of a document outside git leaves the key false', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);
    await flush();

    renderPreview(api, untrackedUri);
    await flush();
    assert.equal(harness.setContext.get(githubContextKey), false);
});

test('a custom editor of another type does not set the key', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.window.activeTab = new FakeTabInputCustom(FakeUri.parse(trackedUri), 'someOther.customEditor');
    await activateExtension(vscodeStub);
    await flush();
    harness.fireTabsChange();
    await flush();

    assert.equal(harness.setContext.get(githubContextKey), false);
});
