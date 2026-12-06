/**
 * @fileoverview Cross-cutting building blocks used by all `common` actions (active project/sequence, transactions, time conversion).
 * Domain-specific building blocks live at the top of their action file, e.g. `resolveClips` in `clips.ts` or `findProjectItemByPath` in `project.ts`.
 *
 * Building blocks take or return Premiere UXP objects (Project, Sequence, TrackItems, ...), which cannot be passed over the API.
 * Therefore, they intentionally have no JSDoc description: `scripts/generate-api.js` only exposes exported functions
 * WITH a JSDoc description as API endpoints.
 */

import type {
    Action,
    premierepro,
    Project,
    Sequence,
    TickTime,
} from "@adobe/premierepro";

// eslint-disable-next-line @typescript-eslint/no-require-imports
export const ppro = require("premierepro") as premierepro;
export const { Constants } = ppro;

export type TrackType = "video" | "audio";

/** A point in time, serializable as JSON. `ticks` is a string as it can exceed the safe integer range. */
export type TimeStamp = {
    seconds: number;
    ticks: string;
    timecode: string;
};

// Returns the active project or throws if no project is open.
export async function requireActiveProject(): Promise<Project> {
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error("No active project");
    return project;
}

// Returns the active sequence (the one shown in the timeline) or throws if there is none.
export async function requireActiveSequence(
    project?: Project,
): Promise<Sequence> {
    const sequence = await (
        project ?? (await requireActiveProject())
    ).getActiveSequence();
    if (!sequence) throw new Error("No active sequence");
    return sequence;
}

// Prefix of all undo step labels, so that automated changes are recognizable in Premiere's history panel.
const UNDO_LABEL_PREFIX = "[PR] ";

// Executes all actions as a single, named undo step. This is THE pattern for every modification in UXP:
// Actions are created inside `lockedAccess` (the project must not change in between) and committed by `executeTransaction`.
// All transactions should go through this function, so that every undo step carries the `[PR]` prefix.
export function runTransaction(
    project: Project,
    undoLabel: string,
    createActions: () => Action[],
): void {
    let success = false;
    project.lockedAccess(() => {
        const actions = createActions();
        if (actions.length === 0) {
            success = true;
            return;
        }
        success = project.executeTransaction((compoundAction) => {
            for (const action of actions) compoundAction.addAction(action);
        }, UNDO_LABEL_PREFIX + undoLabel);
    });
    if (!success)
        throw new Error(`Premiere rejected the transaction "${undoLabel}"`);
}

// Creates a converter from TickTime to TimeStamp. The timecode uses the frame rate and display format of the given sequence.
// It is a factory, so that the sequence settings are fetched only once when converting many times.
export async function createTimeStampConverter(
    sequence: Sequence,
): Promise<(time: TickTime) => TimeStamp> {
    const frameRate = (await sequence.getSettings()).getVideoFrameRate();
    const displayFormat = await sequence.getSequenceVideoTimeDisplayFormat();
    return (time) => ({
        seconds: time.seconds,
        ticks: time.ticks,
        timecode: ppro.TickTime.timeToTimecode(time, frameRate, displayFormat),
    });
}

// Returns the playhead position, aligned to the nearest frame of the sequence. Use it for edits at the playhead, as the raw position can be between frames.
export async function getAlignedPlayhead(
    sequence: Sequence,
): Promise<TickTime> {
    const frameRate = (await sequence.getSettings()).getVideoFrameRate();
    return (await sequence.getPlayerPosition()).alignToNearestFrame(frameRate);
}

// Converts seconds to a TickTime, falling back to the playhead position if no seconds are given.
export async function secondsOrPlayhead(
    sequence: Sequence,
    seconds?: number,
): Promise<TickTime> {
    if (seconds === undefined) return sequence.getPlayerPosition();
    return ppro.TickTime.createWithSeconds(seconds);
}
