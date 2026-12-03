/*-------------------------------------------------
 * Markdown Preview GH — VS Code Extension
 * Copyright (c) 2026 Abdulla Aldosari
 * Licensed under MIT
 * See LICENSE in the project root for details.
 *-------------------------------------------------*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerdictStore, rebuildDelayMs, type VerdictHost } from '../src/github-verdicts.mts';

/** Lets the checks that were started settle. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

interface Rig {
    host: VerdictHost;
    answers: Map<string, boolean | Error>;
    checks: string[];
    refreshes: number;
    logs: string[];
    /** Runs the pause scheduled before the rebuild; false when none was scheduled. */
    firePause(): boolean;
}

/** A host whose answers the test sets, whose pause the test fires, and whose calls it counts. */
function createRig(): Rig {
    let pause: (() => void) | undefined;
    const rig: Rig = {
        answers: new Map(),
        checks: [],
        refreshes: 0,
        logs: [],
        firePause: () => {
            const work = pause;
            pause = undefined;
            work?.();
            return work !== undefined;
        },
        host: {
            check: async (resource) => {
                rig.checks.push(resource);
                const answer = rig.answers.get(resource) ?? false;
                if (answer instanceof Error) {
                    throw answer;
                }
                return answer;
            },
            refresh: () => {
                rig.refreshes += 1;
            },
            log: (message) => rig.logs.push(message),
            schedule: (work) => {
                pause = work;
            },
        },
    };
    return rig;
}

test('the first render gets no verdict and starts one check', async () => {
    const rig = createRig();
    const store = createVerdictStore(rig.host);
    assert.equal(store.verdictFor('a.md'), undefined);
    assert.equal(store.verdictFor('a.md'), undefined, 'a second render while the check runs starts no second check');
    await tick();
    assert.deepEqual(rig.checks, ['a.md']);
});

test('a document that is on GitHub is rebuilt once after its first answer', async () => {
    const rig = createRig();
    rig.answers.set('a.md', true);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    await tick();
    assert.equal(rig.refreshes, 0, 'the rebuild waits for the pause');
    assert.equal(rig.firePause(), true);
    assert.equal(rig.refreshes, 1);
    assert.equal(store.verdictFor('a.md'), true);
});

test('a document that is not on GitHub needs no rebuild', async () => {
    const rig = createRig();
    rig.answers.set('a.md', false);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    await tick();
    assert.equal(rig.firePause(), false, 'a page without the value already hides the entry');
    assert.equal(rig.refreshes, 0);
    assert.equal(store.verdictFor('a.md'), false);
});

test('every document rebuilds the previews once, whichever finishes last', async () => {
    const rig = createRig();
    rig.answers.set('a.md', true);
    rig.answers.set('b.md', true);
    rig.answers.set('c.md', false);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    store.verdictFor('b.md');
    store.verdictFor('c.md');
    await tick();
    assert.equal(rig.firePause(), true);
    assert.equal(rig.firePause(), false, 'one pause covers all of them');
    assert.equal(rig.refreshes, 1);
});

test('a verdict that changes after the page was drawn rebuilds again, in both directions', async () => {
    const rig = createRig();
    rig.answers.set('a.md', false);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    await tick();
    assert.equal(rig.firePause(), false);

    rig.answers.set('a.md', true);
    store.recheck('a.md', 'git status');
    await tick();
    assert.equal(rig.firePause(), true);
    assert.equal(store.verdictFor('a.md'), true, 'the rebuilt page carries it');

    rig.answers.set('a.md', false);
    store.recheck('a.md', 'git status');
    await tick();
    assert.equal(rig.firePause(), true, 'losing the value also rebuilds, so the entry disappears');
    assert.equal(rig.refreshes, 2);
});

test('a recheck that confirms what the page shows rebuilds nothing', async () => {
    const rig = createRig();
    rig.answers.set('a.md', true);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    await tick();
    rig.firePause();
    store.verdictFor('a.md');
    for (let index = 0; index < 5; index += 1) {
        store.recheckAll('git status');
        await tick();
    }
    assert.equal(rig.firePause(), false);
    assert.equal(rig.refreshes, 1);
});

test('rechecks that arrive while a check runs cost one more check', async () => {
    const rig = createRig();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const original = rig.host.check;
    rig.host.check = async (resource) => {
        const answer = await original(resource);
        await gate;
        return answer;
    };
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    for (let index = 0; index < 20; index += 1) {
        store.recheckAll('repository opened');
    }
    release();
    await tick();
    await tick();
    assert.equal(rig.checks.length, 2, 'the first check and one that covers the twenty requests');
});

test('a failed check keeps no verdict, rebuilds nothing, and is asked again by the next render', async () => {
    const rig = createRig();
    rig.answers.set('a.md', new Error('git is not available'));
    const store = createVerdictStore(rig.host);
    assert.equal(store.verdictFor('a.md'), undefined);
    await tick();
    assert.equal(rig.firePause(), false);
    assert.match(rig.logs.join('\n'), /check failed for a\.md: git is not available/);

    rig.answers.set('a.md', true);
    assert.equal(store.verdictFor('a.md'), undefined, 'still unknown, and a new check starts');
    await tick();
    assert.equal(rig.firePause(), true);
    assert.equal(store.verdictFor('a.md'), true);
});

test('a document that was never rendered is never checked or rebuilt', async () => {
    const rig = createRig();
    const store = createVerdictStore(rig.host);
    store.recheckAll('repository opened');
    store.recheck('never.md', 'git status');
    await tick();
    assert.deepEqual(rig.checks, []);
    assert.equal(rig.refreshes, 0);
});

test('a render without a document asks for nothing', async () => {
    const rig = createRig();
    const store = createVerdictStore(rig.host);
    assert.equal(store.verdictFor(''), undefined);
    await tick();
    assert.deepEqual(rig.checks, []);
});

test('the default pause is 250 ms and the rebuild runs through the host without an injected pause', async () => {
    assert.equal(rebuildDelayMs, 250);
    const rig = createRig();
    delete rig.host.schedule;
    rig.answers.set('a.md', true);
    const store = createVerdictStore(rig.host);
    store.verdictFor('a.md');
    await tick();
    assert.equal(rig.refreshes, 0);
    await new Promise((resolve) => setTimeout(resolve, rebuildDelayMs + 80));
    assert.equal(rig.refreshes, 1);
});
