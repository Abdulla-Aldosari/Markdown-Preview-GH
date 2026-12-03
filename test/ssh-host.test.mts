/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSshHost, sshResolveTimeoutMs, type ExecFileLike } from '../src/ssh-host.mts';

test('resolveSshHost runs ssh -G with the alias as one argument and no shell', async () => {
    const calls: Array<{ file: string; args: string[]; timeout: number }> = [];
    const run: ExecFileLike = (file, args, options, callback) => {
        calls.push({ file, args, timeout: options.timeout });
        callback(null, 'user git\nhostname github.com\nport 22\n');
    };
    assert.equal(await resolveSshHost('github-work', run), 'github.com');
    assert.deepEqual(calls, [{ file: 'ssh', args: ['-G', 'github-work'], timeout: sshResolveTimeoutMs }]);
});

test('resolveSshHost returns undefined when ssh fails or is missing', async () => {
    const failing: ExecFileLike = (_file, _args, _options, callback) => callback(new Error('spawn ssh ENOENT'), '');
    assert.equal(await resolveSshHost('github-work', failing), undefined);
});

test('resolveSshHost returns undefined when ssh prints no hostname', async () => {
    const silent: ExecFileLike = (_file, _args, _options, callback) => callback(null, 'user git\nport 22\n');
    assert.equal(await resolveSshHost('github-work', silent), undefined);
});

test('resolveSshHost never throws when the runner throws', async () => {
    const throwing: ExecFileLike = () => {
        throw new Error('boom');
    };
    assert.equal(await resolveSshHost('github-work', throwing), undefined);
});

test('resolveSshHost resolves a real alias through the installed ssh when it exists', async (t) => {
    // An unknown name resolves to itself: ssh echoes the host it was given.
    const host = await resolveSshHost('mpgh-no-such-alias.invalid');
    if (host === undefined) {
        t.skip('ssh is not installed on this machine');
        return;
    }
    assert.equal(host, 'mpgh-no-such-alias.invalid');
});
