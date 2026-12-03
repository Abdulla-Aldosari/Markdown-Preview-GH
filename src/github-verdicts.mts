/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/

/**
 * The verdicts of `Open File on GitHub`: one yes or no per document, kept for
 * the previews that render it. The answer needs git (and sometimes `ssh -G`),
 * so it arrives after the first render; the page carries the verdict of its
 * own document, and a preview that was drawn before the answer is rebuilt
 * once, and only when the answer says something its page did not.
 *
 * Pure: it imports nothing, and the check, the rebuild, and the log are
 * injected, so every rule below is tested without VS Code.
 */

/** What the verdict store needs from its host. */
export interface VerdictHost {
    /** Works out whether the document can be opened on github.com. May take long and may fail. */
    check(resource: string): Promise<boolean>;
    /** Rebuilds the previews so that their pages carry the current verdicts. */
    refresh(): void;
    /** Writes one line of the diagnostic log. */
    log(message: string): void;
    /** Runs `work` after a short pause; defaults to `rebuildDelayMs`. Injected by tests. */
    schedule?(work: () => void): void;
}

/**
 * How long the store waits after a verdict changed before it rebuilds the
 * previews. Previews that start together finish their checks at different
 * moments; one rebuild after the last of them replaces one rebuild per preview.
 */
export const rebuildDelayMs = 250;

export interface VerdictStore {
    /**
     * The verdict a render should carry: `true` or `false` once known, and
     * `undefined` while it is still being worked out (the render then writes
     * nothing and the entry stays hidden). The first call for a document starts
     * its check.
     */
    verdictFor(resource: string): boolean | undefined;
    /** Works out the verdict again for every document that has one, for example after git finished starting. */
    recheckAll(reason: string): void;
    /** Works out the verdict again for one document, for example after its `git status` changed. */
    recheck(resource: string, reason: string): void;
}

/**
 * Creates the store.
 *
 * A rebuild is asked for only when a verdict changes from what the last
 * render carried. A page is told nothing until it has rendered, so the first
 * answer of a document is compared with `undefined`, not with `false`: a
 * document that is not on GitHub needs no rebuild (the page without the
 * value already hides the entry), while a document that is needs one.
 */
export function createVerdictStore(host: VerdictHost): VerdictStore {
    /** The latest answer per document. */
    const known = new Map<string, boolean>();
    /** What the last render of each document carried (`undefined` = the value was not written). */
    const rendered = new Map<string, boolean | undefined>();
    /** The check in flight per document, and whether another was asked for meanwhile. */
    const running = new Set<string>();
    const again = new Set<string>();

    async function run(resource: string, reason: string): Promise<void> {
        if (running.has(resource)) {
            again.add(resource);
            return;
        }
        running.add(resource);
        try {
            do {
                again.delete(resource);
                let verdict: boolean;
                try {
                    verdict = await host.check(resource);
                } catch (error) {
                    host.log(`verdict: check failed for ${resource}: ${error instanceof Error ? error.message : String(error)}`);
                    continue;
                }
                known.set(resource, verdict);
                host.log(`verdict: ${resource} = ${verdict} (${reason})`);
                // The last render wrote the value only for a true verdict, so a
                // page that has none shows the same menu as a false one.
                const shown = rendered.get(resource) === true;
                if (rendered.has(resource) && shown !== verdict) {
                    pending();
                }
            } while (again.has(resource));
        } finally {
            running.delete(resource);
        }
    }

    /** One rebuild for every change that arrives while the pause runs. */
    let refreshScheduled = false;
    const schedule = host.schedule ?? ((work: () => void): void => void setTimeout(work, rebuildDelayMs));
    function pending(): void {
        if (refreshScheduled) {
            return;
        }
        refreshScheduled = true;
        schedule(() => {
            refreshScheduled = false;
            host.log('verdict: rebuilding the previews');
            host.refresh();
        });
    }

    return {
        verdictFor(resource: string): boolean | undefined {
            if (!resource) {
                return undefined;
            }
            const verdict = known.get(resource);
            rendered.set(resource, verdict);
            if (verdict === undefined && !running.has(resource)) {
                void run(resource, 'first render');
            }
            return verdict;
        },
        recheckAll(reason: string): void {
            for (const resource of rendered.keys()) {
                void run(resource, reason);
            }
        },
        recheck(resource: string, reason: string): void {
            if (rendered.has(resource)) {
                void run(resource, reason);
            }
        },
    };
}
