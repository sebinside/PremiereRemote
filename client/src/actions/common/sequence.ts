/**
 * @fileoverview Common actions to query and modify sequences, the playhead, and sequence in/out points.
 * Most actions work on the active sequence, i.e., the sequence that is currently visible in the timeline panel.
 */

import type { Project, Sequence } from "@adobe/premierepro";
import { findProjectItemByPath } from "./project.js";
import {
    createTimeStampConverter,
    ppro,
    requireActiveProject,
    requireActiveSequence,
    runTransaction,
    type TimeStamp,
} from "./utils.js";

type SequenceSummary = {
    name: string;
    guid: string;
    isActive: boolean;
};

type SequenceInfo = {
    name: string;
    guid: string;
    frameWidth: number;
    frameHeight: number;
    frameRate: number;
    timebase: string;
    end: TimeStamp;
    inPoint: TimeStamp;
    outPoint: TimeStamp;
    playhead: TimeStamp;
    videoTrackCount: number;
    audioTrackCount: number;
};

// Finds a sequence by guid or by name. Throws if none or (for names) several sequences match, so that callers never act on the wrong one.
export async function findSequence(
    project: Project,
    nameOrGuid: string,
): Promise<Sequence> {
    const sequences = await project.getSequences();
    const byGuid = sequences.find((s) => s.guid.toString() === nameOrGuid);
    if (byGuid) return byGuid;
    const byName = sequences.filter((s) => s.name === nameOrGuid);
    if (byName.length === 0)
        throw new Error(`Sequence "${nameOrGuid}" not found`);
    if (byName.length > 1)
        throw new Error(
            `${byName.length} sequences are named "${nameOrGuid}", pass the guid instead (see getSequences)`,
        );
    return byName[0];
}

function toSequenceSummary(
    sequence: Sequence,
    isActive: boolean,
): SequenceSummary {
    return { name: sequence.name, guid: sequence.guid.toString(), isActive };
}

/**
 * Returns the name of the active sequence, i.e., the sequence that is currently visible in the timeline panel.
 * @returns The name of the active sequence or null if no sequence is active.
 */
export async function getActiveSequenceName(): Promise<string | null> {
    const project = await ppro.Project.getActiveProject();
    if (!project) return null;

    const sequence = await project.getActiveSequence();
    if (!sequence) return null;

    return sequence.name;
}

/**
 * Lists all sequences of the active project.
 * @returns An array of sequences with name, guid and whether the sequence is the active one.
 */
export async function getSequences(): Promise<SequenceSummary[]> {
    const project = await requireActiveProject();
    const activeGuid = (await project.getActiveSequence())?.guid.toString();
    return (await project.getSequences()).map((sequence) => ({
        name: sequence.name,
        guid: sequence.guid.toString(),
        isActive: sequence.guid.toString() === activeGuid,
    }));
}

/**
 * Returns the settings and current state of the active sequence.
 * @returns Name, guid, frame size, frame rate, timebase, end time, in/out points, playhead position and track counts of the active sequence.
 */
export async function getSequenceInfo(): Promise<SequenceInfo> {
    const sequence = await requireActiveSequence();
    const toTimeStamp = await createTimeStampConverter(sequence);
    const frameSize = await sequence.getFrameSize();
    return {
        name: sequence.name,
        guid: sequence.guid.toString(),
        frameWidth: frameSize.width,
        frameHeight: frameSize.height,
        frameRate: (await sequence.getSettings()).getVideoFrameRate().value,
        timebase: await sequence.getTimebase(),
        end: toTimeStamp(await sequence.getEndTime()),
        inPoint: toTimeStamp(await sequence.getInPoint()),
        outPoint: toTimeStamp(await sequence.getOutPoint()),
        playhead: toTimeStamp(await sequence.getPlayerPosition()),
        videoTrackCount: await sequence.getVideoTrackCount(),
        audioTrackCount: await sequence.getAudioTrackCount(),
    };
}

/**
 * Opens a sequence and makes it the active sequence in the timeline.
 * @param nameOrGuid The guid or the (unique) name of the sequence, see `getSequences`.
 * @returns True if Premiere reported success.
 */
export async function setActiveSequence(nameOrGuid: string): Promise<boolean> {
    const project = await requireActiveProject();
    const sequence = await findSequence(project, nameOrGuid);
    await project.openSequence(sequence);
    return project.setActiveSequence(sequence);
}

/**
 * Duplicates the active sequence. Useful as a sandbox: clone, activate the clone, experiment, then switch back and delete the clone.
 * @param name The name of the clone. Defaults to Premiere's naming of duplicated sequences.
 * @param activate Whether to make the clone the active sequence. Defaults to false.
 * @returns Name and guid of the clone.
 */
export async function cloneActiveSequence(
    name?: string,
    activate?: boolean,
): Promise<SequenceSummary> {
    const project = await requireActiveProject();
    const original = await requireActiveSequence(project);
    const existing = new Set(
        (await project.getSequences()).map((s) => s.guid.toString()),
    );
    runTransaction(project, `Duplicate ${original.name}`, () => [
        original.createCloneAction(),
    ]);
    // The clone action does not return the clone, so it is identified as the only new sequence.
    const clone = (await project.getSequences()).find(
        (s) => !existing.has(s.guid.toString()),
    );
    if (!clone) throw new Error("Could not find the cloned sequence");
    if (name) {
        const item = await clone.getProjectItem();
        runTransaction(project, `Rename ${clone.name}`, () => [
            item.createSetNameAction(name),
        ]);
    }
    if (activate) {
        await project.openSequence(clone);
        await project.setActiveSequence(clone);
    }
    return toSequenceSummary(clone, activate ?? false);
}

/**
 * Closes and deletes a sequence from the project. Careful: this cannot be guaranteed to be undoable.
 * @param nameOrGuid The guid or the (unique) name of the sequence, see `getSequences`.
 * @returns True if Premiere reported success.
 */
export async function deleteSequence(nameOrGuid: string): Promise<boolean> {
    const project = await requireActiveProject();
    const sequence = await findSequence(project, nameOrGuid);
    await project.closeSequence(sequence);
    return project.deleteSequence(sequence);
}

/**
 * Creates a new sequence, either empty (with default settings) or from a media clip (using the clip's settings).
 * @param name The name of the new sequence.
 * @param fromProjectItemPath The path of a media clip in the project panel to create the sequence from, e.g. "Footage/clip01.mp4", see `getProjectItems`.
 * @returns The name and guid of the new sequence.
 */
export async function createSequence(
    name: string,
    fromProjectItemPath?: string,
): Promise<SequenceSummary> {
    const project = await requireActiveProject();
    let sequence: Sequence;
    if (fromProjectItemPath) {
        const item = await findProjectItemByPath(project, fromProjectItemPath);
        sequence = await project.createSequenceFromMedia(name, [
            ppro.ClipProjectItem.cast(item),
        ]);
    } else {
        sequence = await project.createSequence(name);
    }
    if (!sequence) throw new Error(`Could not create sequence "${name}"`);
    return {
        name: sequence.name,
        guid: sequence.guid.toString(),
        isActive: false,
    };
}

/**
 * Returns the playhead position of the active sequence.
 * @returns The playhead position as `TimeStamp` (seconds, ticks, timecode).
 */
export async function getPlayheadPosition(): Promise<TimeStamp> {
    const sequence = await requireActiveSequence();
    const toTimeStamp = await createTimeStampConverter(sequence);
    return toTimeStamp(await sequence.getPlayerPosition());
}

/**
 * Moves the playhead of the active sequence.
 * @param seconds The new playhead position in seconds.
 * @returns True if Premiere reported success.
 */
export async function setPlayheadPosition(seconds: number): Promise<boolean> {
    const sequence = await requireActiveSequence();
    return sequence.setPlayerPosition(ppro.TickTime.createWithSeconds(seconds));
}

/**
 * Sets the in and/or out point of the active sequence.
 * @param inSeconds The new in point in seconds. Unchanged if omitted.
 * @param outSeconds The new out point in seconds. Unchanged if omitted.
 */
export async function setSequenceInOutPoints(
    inSeconds?: number,
    outSeconds?: number,
): Promise<void> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    runTransaction(project, "Set sequence in/out points", () => [
        ...(inSeconds !== undefined
            ? [
                  sequence.createSetInPointAction(
                      ppro.TickTime.createWithSeconds(inSeconds),
                  ),
              ]
            : []),
        ...(outSeconds !== undefined
            ? [
                  sequence.createSetOutPointAction(
                      ppro.TickTime.createWithSeconds(outSeconds),
                  ),
              ]
            : []),
    ]);
}
