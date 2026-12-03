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
    commands: Map<string, (args: unknown) => unknown>;
    opened: string[];
    errors: string[];
    /** How many times the built-in preview was asked to rebuild. */
    refreshes: number;
    fireRepositoryOpened: () => void;
    fireGitState: () => void;
    /** What the git extension reports: `getRepository` answers null while hidden, and the extension is absent while missing. */
    git: { repositoryHidden: boolean; missing: boolean };
    outputLines: string[];
    outputChannelCreated: boolean;
}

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
async function activateExtension(vscodeStub: Record<string, unknown>, sshHosts: Record<string, string> = {}): Promise<ExtensionApi> {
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

type ExtensionApi = { extendMarkdownIt(markdownIt: MarkdownIt): MarkdownIt };

/**
 * Renders a document through the extension's plugin, as the built-in preview
 * does, and returns the context values the page of that preview carries.
 */
function renderPreview(api: ExtensionApi, document: string): Record<string, unknown> {
    const html = api.extendMarkdownIt(new MarkdownIt()).render('# title\n', { currentDocument: FakeUri.parse(document) });
    const attribute = /data-vscode-context='([^']*)'/.exec(html)?.[1] ?? '';
    return JSON.parse(attribute.replaceAll('&quot;', '"')) as Record<string, unknown>;
}

/** The key the page carries when its document can be opened on GitHub. */
const pageKey = 'mpghGitHubFile';

/** Builds the vscode stand-in and returns the harness the test drives. */
function createHarness(repo: FakeRepo, options: { diagnosticLogging?: boolean } = {}): { harness: Harness; vscodeStub: Record<string, unknown> } {
    const harness: Harness = {
        commands: new Map(),
        opened: [],
        errors: [],
        refreshes: 0,
        fireRepositoryOpened: () => {},
        fireGitState: () => {},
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
            executeCommand: async (id: string) => {
                if (id === 'markdown.preview.refresh') {
                    harness.refreshes += 1;
                }
                return undefined;
            },
        },
        window: {
            onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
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

/** Lets the asynchronous checks and the pause before a rebuild settle (the pause is 250 ms). */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 330));

test('a committed document of a GitHub repository gets the page key after its check, and one rebuild', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);

    // The first render cannot wait for git: the page carries no key yet.
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);
    await settle();
    assert.equal(harness.refreshes, 1, 'the preview is rebuilt once when the answer arrives');

    // The rebuilt page carries the key.
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);
    await settle();
    assert.equal(harness.refreshes, 1, 'a page that already shows the answer is not rebuilt again');
});

test('a document outside git never gets the key and is never rebuilt', async () => {
    const repo = buildRepo({ untracked: [{ uri: FakeUri.parse(untrackedUri), status: 7 }] });
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);

    assert.equal(renderPreview(api, untrackedUri)[pageKey], undefined);
    await settle();
    assert.equal(renderPreview(api, untrackedUri)[pageKey], undefined);
    assert.equal(harness.refreshes, 0, 'a page without the key already hides the entry');
});

test('a verdict worked out before git found the repository is corrected when the repository opens', async () => {
    // The start-up case: git has not scanned yet, so getRepository answers null.
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.git.repositoryHidden = true;
    const api = await activateExtension(vscodeStub);

    renderPreview(api, trackedUri);
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);
    assert.equal(harness.refreshes, 0, 'a false verdict needs no rebuild');

    harness.git.repositoryHidden = false;
    harness.fireRepositoryOpened();
    await settle();
    assert.equal(harness.refreshes, 1, 'the corrected verdict rebuilds the preview once');
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);
});

test('the end of the first git scan also corrects the verdict', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    harness.git.repositoryHidden = true;
    const api = await activateExtension(vscodeStub);
    renderPreview(api, trackedUri);
    await settle();

    harness.git.repositoryHidden = false;
    harness.fireGitState();
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);
});

test('a burst of git events costs at most two checks and one rebuild', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    harness.git.repositoryHidden = true;
    const api = await activateExtension(vscodeStub);
    renderPreview(api, trackedUri);
    await settle();
    const before = harness.outputLines.filter((line) => line.includes('verdict: ') && line.includes(' = ')).length;

    harness.git.repositoryHidden = false;
    for (let index = 0; index < 20; index += 1) {
        harness.fireRepositoryOpened();
    }
    await settle();
    const checks = harness.outputLines.filter((line) => line.includes('verdict: ') && line.includes(' = ')).length - before;
    assert.ok(checks >= 1 && checks <= 2, `checks: ${checks}`);
    assert.equal(harness.refreshes, 1);
});

test('a file that git commits or stops tracking changes its page when git status finishes', async () => {
    const repo = buildRepo({}, []);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);
    renderPreview(api, trackedUri);
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);
    assert.equal(harness.refreshes, 0);

    // The file is committed: the next git status reports a repository that holds it.
    repo.committedPaths.add('docs/tracked.md');
    repo.fireStatus();
    await settle();
    assert.equal(harness.refreshes, 1);
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);

    // And removed from the history again.
    repo.committedPaths.delete('docs/tracked.md');
    repo.fireStatus();
    await settle();
    assert.equal(harness.refreshes, 2, 'losing the key also rebuilds, so the entry disappears');
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);
});

test('a repository whose remote uses an SSH alias for github.com gets the page key and opens the GitHub URL', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@github-work:owner/repo.git', pushUrl: 'git@github-work:owner/repo.git' }];
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub, { 'github-work': 'github.com' });

    renderPreview(api, trackedUri);
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);

    await harness.commands.get(openFileCommand)!({ resource: trackedUri });
    await flush();
    assert.deepEqual(harness.opened, ['https://github.com/owner/repo/blob/main/docs/tracked.md']);
});

test('an SSH alias that points at another host or cannot be resolved keeps the page without the key', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@gitlab-work:owner/repo.git' }];
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    const api = await activateExtension(vscodeStub, { 'gitlab-work': 'gitlab.com' });
    renderPreview(api, trackedUri);
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);

    repo.state.remotes = [{ name: 'origin', fetchUrl: 'git@unknown-alias:owner/repo.git' }];
    harness.fireGitState();
    await settle();
    assert.equal(renderPreview(api, trackedUri)[pageKey], undefined);
    assert.match(harness.outputLines.join('\n'), /ssh alias unknown-alias -> unresolved/);
    assert.equal(harness.refreshes, 0);
});

test('a git extension that is missing at first and present later is found again', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    harness.git.missing = true;
    const api = await activateExtension(vscodeStub);
    renderPreview(api, trackedUri);
    await settle();
    assert.match(harness.outputLines.join('\n'), /check failed for .*the git extension is not available/);
    assert.equal(harness.refreshes, 0, 'a failed check rebuilds nothing');

    // The failure was not kept: the next render of the page asks again, and
    // the answer that follows rebuilds the preview once. (Reading the page
    // for the assertion above would already have asked, so git is made
    // available before the page is read again.)
    harness.git.missing = false;
    renderPreview(api, trackedUri);
    await settle();
    assert.equal(harness.refreshes, 1);
    assert.equal(renderPreview(api, trackedUri)[pageKey], true);
});

test('the export paths never start a check', async () => {
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo, { diagnosticLogging: true });
    await activateExtension(vscodeStub);
    await settle();

    // Nothing rendered a preview, so git was never asked about any document.
    assert.equal(harness.outputLines.filter((line) => line.includes('verdict: ')).length, 0);
    assert.equal(harness.refreshes, 0);
});

test('two previews carry the verdict of their own document', async () => {
    // The reported case: one window, a committed file and a file git does not track.
    const repo = buildRepo({}, ['docs/tracked.md']);
    const { harness, vscodeStub } = createHarness(repo);
    const api = await activateExtension(vscodeStub);

    renderPreview(api, trackedUri);
    renderPreview(api, untrackedUri);
    await settle();
    assert.equal(harness.refreshes, 1, 'one rebuild serves both previews');

    assert.equal(renderPreview(api, trackedUri)[pageKey], true);
    assert.equal(renderPreview(api, untrackedUri)[pageKey], undefined);
});
