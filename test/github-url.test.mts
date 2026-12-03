/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildGithubFileUrl,
    computeRelativePath,
    findGithubRemote,
    findGithubRemoteResolved,
    GIT_STATUS_IGNORED,
    GIT_STATUS_UNTRACKED,
    isIgnoredOrUntracked,
    parseGithubRemote,
    parseSshHostname,
    sshAliasOf,
    type GithubRemote,
} from '../src/github-url.mts';

test('parseGithubRemote reads HTTPS URLs', () => {
    assert.deepEqual(parseGithubRemote('https://github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('https://github.com/owner/repo'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('https://github.com/owner/repo/'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('https://github.com/owner/repo.git/'), { owner: 'owner', repo: 'repo' });
});

test('parseGithubRemote reads other URL schemes', () => {
    assert.deepEqual(parseGithubRemote('http://github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('ssh://git@github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('git://github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
});

test('parseGithubRemote reads the scp-like form', () => {
    assert.deepEqual(parseGithubRemote('git@github.com:owner/repo.git'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('github.com:owner/repo.git'), { owner: 'owner', repo: 'repo' });
});

test('parseGithubRemote supports sub-group owners', () => {
    assert.deepEqual(parseGithubRemote('https://github.com/org/team/repo.git'), { owner: 'org/team', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('git@github.com:org/team/repo.git'), { owner: 'org/team', repo: 'repo' });
});

test('parseGithubRemote rejects non-GitHub hosts', () => {
    assert.equal(parseGithubRemote('https://gitlab.com/owner/repo.git'), undefined);
    assert.equal(parseGithubRemote('git@github.enterprise.com:owner/repo.git'), undefined);
    assert.equal(parseGithubRemote('git@bitbucket.org:owner/repo.git'), undefined);
});

test('parseGithubRemote rejects unusable URLs', () => {
    assert.equal(parseGithubRemote(undefined), undefined);
    assert.equal(parseGithubRemote(''), undefined);
    assert.equal(parseGithubRemote('https://github.com'), undefined);
    assert.equal(parseGithubRemote('https://github.com/'), undefined);
    assert.equal(parseGithubRemote('https://github.com/owner'), undefined);
});

test('findGithubRemote prefers the remote named origin', () => {
    const remotes: GithubRemote[] = [
        { name: 'upstream', fetchUrl: 'https://github.com/upstream-owner/repo.git' },
        { name: 'origin', fetchUrl: 'https://github.com/origin-owner/repo.git' },
    ];
    assert.deepEqual(findGithubRemote(remotes), { owner: 'origin-owner', repo: 'repo' });
});

test('findGithubRemote uses the first GitHub remote without an origin', () => {
    const remotes: GithubRemote[] = [
        { name: 'gitlab', fetchUrl: 'https://gitlab.com/owner/repo.git' },
        { name: 'fork', fetchUrl: 'git@github.com:fork-owner/repo.git' },
        { name: 'upstream', fetchUrl: 'https://github.com/upstream-owner/repo.git' },
    ];
    assert.deepEqual(findGithubRemote(remotes), { owner: 'fork-owner', repo: 'repo' });
});

test('findGithubRemote skips an origin that is not on GitHub', () => {
    const remotes: GithubRemote[] = [
        { name: 'origin', fetchUrl: 'https://gitlab.com/owner/repo.git' },
        { name: 'backup', fetchUrl: 'https://github.com/backup-owner/repo.git' },
    ];
    assert.deepEqual(findGithubRemote(remotes), { owner: 'backup-owner', repo: 'repo' });
});

test('findGithubRemote falls back to the push URL', () => {
    const remotes: GithubRemote[] = [{ name: 'origin', pushUrl: 'git@github.com:owner/repo.git' }];
    assert.deepEqual(findGithubRemote(remotes), { owner: 'owner', repo: 'repo' });
});

test('findGithubRemote returns undefined without a GitHub remote', () => {
    assert.equal(findGithubRemote([]), undefined);
    assert.equal(findGithubRemote([{ name: 'origin', fetchUrl: 'https://gitlab.com/owner/repo.git' }]), undefined);
});

test('git status constants match the enum order of the built-in git API', () => {
    assert.equal(GIT_STATUS_UNTRACKED, 7);
    assert.equal(GIT_STATUS_IGNORED, 8);
});

test('isIgnoredOrUntracked flags only the document entries git does not track', () => {
    assert.equal(isIgnoredOrUntracked([], 'file:///repo/notes.md'), false);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///repo/notes.md', status: GIT_STATUS_UNTRACKED }], 'file:///repo/notes.md'), true);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///repo/notes.md', status: GIT_STATUS_IGNORED }], 'file:///repo/notes.md'), true);
});

test('isIgnoredOrUntracked keeps tracked documents openable', () => {
    // MODIFIED and DELETED paths exist in git history; INDEX_ADDED is
    // staged (tracked). None of them is untracked or ignored.
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///repo/notes.md', status: 5 }], 'file:///repo/notes.md'), false);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///repo/notes.md', status: 6 }], 'file:///repo/notes.md'), false);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///repo/notes.md', status: 1 }], 'file:///repo/notes.md'), false);
});

test('isIgnoredOrUntracked ignores entries of other documents', () => {
    const changes = [
        { uri: 'file:///repo/other.md', status: GIT_STATUS_IGNORED },
        { uri: 'file:///repo/third.md', status: GIT_STATUS_UNTRACKED },
    ];
    assert.equal(isIgnoredOrUntracked(changes, 'file:///repo/notes.md'), false);
});

test('isIgnoredOrUntracked matches drive-letter casing differences on Windows', () => {
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///C%3A/work/notes.md', status: GIT_STATUS_UNTRACKED }], 'file:///c%3A/work/notes.md'), true);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///C%3A/work/notes.md', status: GIT_STATUS_IGNORED }], 'file:///c%3A/work/notes.md'), true);
    assert.equal(isIgnoredOrUntracked([{ uri: 'file:///C%3A/work/notes.md', status: 5 }], 'file:///c%3A/work/notes.md'), false);
});

test('computeRelativePath resolves files inside the root', () => {
    assert.equal(computeRelativePath('/repo', '/repo/README.md'), 'README.md');
    assert.equal(computeRelativePath('/repo', '/repo/docs/guide.md'), 'docs/guide.md');
    assert.equal(computeRelativePath('/repo/', '/repo/docs/guide.md'), 'docs/guide.md');
    assert.equal(computeRelativePath('/repo', '/repo'), '');
});

test('computeRelativePath rejects files outside the root', () => {
    assert.equal(computeRelativePath('/repo', '/other/README.md'), undefined);
    assert.equal(computeRelativePath('/repo', '/repo2/README.md'), undefined);
});

test('computeRelativePath tolerates root casing mismatches and keeps the file casing', () => {
    assert.equal(computeRelativePath('/C:/work/repo', '/c:/work/repo/docs/guide.md'), 'docs/guide.md');
    assert.equal(computeRelativePath('/c:/work/repo', '/C:/work/repo/Docs/Guide.md'), 'Docs/Guide.md');
});

test('computeRelativePath works with Windows drive prefixes in URI paths', () => {
    assert.equal(computeRelativePath('/D:/work/repo', '/D:/work/repo/src/notes.md'), 'src/notes.md');
});

test('buildGithubFileUrl builds the blob URL without a line anchor', () => {
    assert.equal(buildGithubFileUrl({ owner: 'owner', repo: 'repo', branch: 'main', relativePath: 'docs/readme.md' }), 'https://github.com/owner/repo/blob/main/docs/readme.md');
});

test('buildGithubFileUrl percent-encodes path segments and the branch', () => {
    assert.equal(
        buildGithubFileUrl({ owner: 'owner', repo: 'repo', branch: 'main', relativePath: 'docs/my file.md' }),
        'https://github.com/owner/repo/blob/main/docs/my%20file.md'
    );
    assert.equal(buildGithubFileUrl({ owner: 'owner', repo: 'repo', branch: 'main', relativePath: 'docs/a#b.md' }), 'https://github.com/owner/repo/blob/main/docs/a%23b.md');
    assert.equal(
        buildGithubFileUrl({ owner: 'owner', repo: 'repo', branch: 'feature/x', relativePath: 'docs/guide.md' }),
        'https://github.com/owner/repo/blob/feature%2Fx/docs/guide.md'
    );
});

test('buildGithubFileUrl keeps sub-group owners and empty paths', () => {
    assert.equal(buildGithubFileUrl({ owner: 'org/team', repo: 'repo', branch: 'main', relativePath: 'readme.md' }), 'https://github.com/org/team/repo/blob/main/readme.md');
    assert.equal(buildGithubFileUrl({ owner: 'owner', repo: 'repo', branch: 'main', relativePath: '' }), 'https://github.com/owner/repo/blob/main/');
});

test('parseGithubRemote accepts the ssh.github.com host and a resolved alias host', () => {
    assert.deepEqual(parseGithubRemote('ssh://git@ssh.github.com:443/owner/repo.git'), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseGithubRemote('git@github-work:owner/repo.git', 'github.com'), { owner: 'owner', repo: 'repo' });
    assert.equal(parseGithubRemote('git@github-work:owner/repo.git', 'gitlab.com'), undefined);
    assert.equal(parseGithubRemote('git@github-work:owner/repo.git'), undefined, 'an alias alone proves nothing');
});

test('sshAliasOf returns the host of an SSH remote that is not github.com', () => {
    assert.equal(sshAliasOf('git@github-alwafi-go:Abdulla-Aldosari/runbox.git'), 'github-alwafi-go');
    assert.equal(sshAliasOf('ssh://git@work.example/owner/repo.git'), 'work.example');
    assert.equal(sshAliasOf('git+ssh://git@alias/owner/repo.git'), 'alias');
});

test('sshAliasOf ignores github.com, HTTPS, and unusable hosts', () => {
    assert.equal(sshAliasOf('git@github.com:owner/repo.git'), undefined);
    assert.equal(sshAliasOf('git@ssh.github.com:owner/repo.git'), undefined);
    assert.equal(sshAliasOf('https://gitlab.com/owner/repo.git'), undefined);
    assert.equal(sshAliasOf('github-work/owner/repo'), undefined);
    assert.equal(sshAliasOf('-oProxyCommand=calc:owner/repo.git'), undefined, 'a host that looks like an ssh option is never passed on');
    assert.equal(sshAliasOf(undefined), undefined);
    assert.equal(sshAliasOf(''), undefined);
});

test('parseSshHostname reads the hostname line of ssh -G output', () => {
    assert.equal(parseSshHostname('user git\nhostname github.com\nport 22\n'), 'github.com');
    assert.equal(parseSshHostname('user git\r\nHostName GitHub.com\r\nport 22\r\n'), 'GitHub.com');
    assert.equal(parseSshHostname('user git\nport 22\n'), undefined);
    assert.equal(parseSshHostname(''), undefined);
});

test('findGithubRemoteResolved resolves an SSH alias to github.com', async () => {
    const asked: string[] = [];
    const found = await findGithubRemoteResolved([{ name: 'origin', fetchUrl: 'git@github-work:owner/repo.git' }], async (alias) => {
        asked.push(alias);
        return 'github.com';
    });
    assert.deepEqual(found, { owner: 'owner', repo: 'repo' });
    assert.deepEqual(asked, ['github-work']);
});

test('findGithubRemoteResolved never asks for a remote that already names github.com', async () => {
    let calls = 0;
    const found = await findGithubRemoteResolved([{ name: 'origin', fetchUrl: 'git@github.com:owner/repo.git' }], async () => {
        calls += 1;
        return undefined;
    });
    assert.deepEqual(found, { owner: 'owner', repo: 'repo' });
    assert.equal(calls, 0);
});

test('findGithubRemoteResolved skips an alias that is not GitHub or cannot be resolved', async () => {
    const remotes: GithubRemote[] = [
        { name: 'origin', fetchUrl: 'git@gitlab-alias:team/app.git' },
        { name: 'mirror', fetchUrl: 'git@broken:team/app.git' },
        { name: 'upstream', fetchUrl: 'git@github-work:owner/repo.git' },
    ];
    const hosts: Record<string, string | undefined> = { 'gitlab-alias': 'gitlab.com', broken: undefined, 'github-work': 'github.com' };
    assert.deepEqual(await findGithubRemoteResolved(remotes, async (alias) => hosts[alias]), { owner: 'owner', repo: 'repo' });
    assert.equal(await findGithubRemoteResolved(remotes.slice(0, 2), async (alias) => hosts[alias]), undefined);
});

test('findGithubRemoteResolved prefers origin and falls back to the push URL', async () => {
    const resolve = async (): Promise<string | undefined> => 'github.com';
    const remotes: GithubRemote[] = [
        { name: 'fork', fetchUrl: 'git@github-work:fork/repo.git' },
        { name: 'origin', pushUrl: 'git@github-work:owner/repo.git' },
    ];
    assert.deepEqual(await findGithubRemoteResolved(remotes, resolve), { owner: 'owner', repo: 'repo' });
});

test('findGithubRemoteResolved gives the same answer as findGithubRemote when no alias is involved', async () => {
    const remotes: GithubRemote[] = [
        { name: 'a', fetchUrl: 'https://gitlab.com/x/y.git' },
        { name: 'origin', fetchUrl: 'https://github.com/owner/repo.git' },
    ];
    assert.deepEqual(await findGithubRemoteResolved(remotes, async () => undefined), findGithubRemote(remotes));
});
