/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

/**
 * Resolves an SSH host alias (a `Host` entry of the user's SSH configuration)
 * to the host name it connects to, by asking the `ssh` program itself, so
 * `Include`, `Match`, and every other configuration feature behave exactly as
 * they do for git. It imports a Node built-in, so only the desktop entry point
 * may load it.
 */

import { execFile } from 'node:child_process';
import { parseSshHostname } from './github-url.mts';

/** The part of `execFile` this module uses, so a test can replace it. */
export type ExecFileLike = (
    file: string,
    args: string[],
    options: { timeout: number; windowsHide: boolean; maxBuffer: number },
    callback: (error: Error | null, stdout: string) => void
) => unknown;

/** How long `ssh -G` may run; it only reads configuration files, so it answers at once. */
export const sshResolveTimeoutMs = 5000;

/**
 * Returns the host name an alias resolves to, or `undefined` when `ssh` is
 * missing, fails, or times out. It never throws.
 * @param alias A plain host name (validated by the caller); it is passed as one argument, never through a shell.
 * @param run The process runner; defaults to `execFile`.
 */
export function resolveSshHost(alias: string, run: ExecFileLike = execFile as ExecFileLike): Promise<string | undefined> {
    return new Promise((resolve) => {
        try {
            run('ssh', ['-G', alias], { timeout: sshResolveTimeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
                resolve(error ? undefined : parseSshHostname(String(stdout)));
            });
        } catch {
            resolve(undefined);
        }
    });
}
