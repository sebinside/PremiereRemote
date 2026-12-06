/**
 * @fileoverview Common actions to query, select, and edit the clips (track items) of the active sequence.
 * Actions that modify clips work on all addressed clips at once and default to the current timeline selection.
 */

import type {
    Sequence,
    TickTime,
    TrackItemSelection,
} from "@adobe/premierepro";
import { findProjectItemByPath } from "./project.js";
import {
    type ClipTrackItem,
    getAllTracks,
    getTrack,
    getTrackClips,
} from "./tracks.js";
import {
    Constants,
    createTimeStampConverter,
    getAlignedPlayhead,
    ppro,
    requireActiveProject,
    requireActiveSequence,
    runTransaction,
    secondsOrPlayhead,
    type TimeStamp,
    type TrackType,
} from "./utils.js";

/** A timeline clip, serializable as JSON. The ref fields can be passed directly to other `common` actions. */
export type ClipInfo = {
    trackType: TrackType;
    trackIndex: number;
    clipIndex: number;
    name: string;
    isSelected: boolean;
    isDisabled: boolean;
    speed: number;
    start: TimeStamp;
    end: TimeStamp;
    duration: TimeStamp;
    inPoint: TimeStamp;
    outPoint: TimeStamp;
};

// A timeline clip together with its address. Internal counterpart of `ClipInfo`.
export type ResolvedClip = {
    item: ClipTrackItem;
    trackType: TrackType;
    trackIndex: number;
    clipIndex: number;
};

// Returns all clips of one track, all tracks of one type, or all tracks.
export async function getClipsOfTracks(
    sequence: Sequence,
    trackType?: TrackType,
    trackIndex?: number,
): Promise<ResolvedClip[]> {
    const result: ResolvedClip[] = [];
    for (const type of trackType
        ? [trackType]
        : (["video", "audio"] as const)) {
        const tracks =
            trackIndex !== undefined
                ? [await getTrack(sequence, type, trackIndex)]
                : await getAllTracks(sequence, type);
        for (const track of tracks) {
            const index = await track.getIndex();
            getTrackClips(track).forEach((item, clipIndex) =>
                result.push({
                    item,
                    trackType: type,
                    trackIndex: index,
                    clipIndex,
                }),
            );
        }
    }
    return result;
}

// Returns all selected timeline clips with their address.
// The track type is detected via `instanceof` (as in Adobe's samples), the clip index by matching start times, which are unique per track.
export async function getSelectedClipRefs(
    sequence: Sequence,
): Promise<ResolvedClip[]> {
    const selection = await sequence.getSelection();
    const items = await selection.getTrackItems();
    const result: ResolvedClip[] = [];
    for (const item of items) {
        const trackType: TrackType =
            item instanceof
            (ppro.VideoClipTrackItem as unknown as typeof Object)
                ? "video"
                : "audio";
        const trackIndex = await item.getTrackIndex();
        const startTicks = (await item.getStartTime()).ticks;
        const trackClips = getTrackClips(
            await getTrack(sequence, trackType, trackIndex),
        );
        let clipIndex = -1;
        for (let i = 0; i < trackClips.length; i++) {
            if ((await trackClips[i].getStartTime()).ticks === startTicks) {
                clipIndex = i;
                break;
            }
        }
        result.push({ item, trackType, trackIndex, clipIndex });
    }
    return result;
}

// Resolves the clips an action should work on:
// - `trackType` + `trackIndex` + `clipIndex`: exactly this clip
// - `trackType` + `trackIndex`: all clips on this track
// - nothing (or only `trackType`): all selected clips (of that type)
// Throws if no clip matches, so that actions never silently do nothing.
export async function resolveClips(
    sequence: Sequence,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ResolvedClip[]> {
    let clips: ResolvedClip[];
    if (trackIndex === undefined && clipIndex === undefined) {
        clips = (await getSelectedClipRefs(sequence)).filter(
            (c) => !trackType || c.trackType === trackType,
        );
        if (clips.length === 0)
            throw new Error(
                `No ${trackType ? `${trackType} ` : ""}clips selected. Select clips in the timeline or pass trackIndex and clipIndex.`,
            );
        return clips;
    }
    if (trackType === undefined || trackIndex === undefined)
        throw new Error(
            "Pass trackType and trackIndex (and optionally clipIndex), or nothing to use the selection",
        );
    clips = await getClipsOfTracks(sequence, trackType, trackIndex);
    if (clipIndex === undefined) {
        if (clips.length === 0)
            throw new Error(`${trackType} track ${trackIndex} has no clips`);
        return clips;
    }
    const clip = clips[clipIndex];
    if (!clip)
        throw new Error(
            `Clip ${clipIndex} does not exist on ${trackType} track ${trackIndex} (it has ${clips.length} clips)`,
        );
    return [clip];
}

// Converts a resolved clip into its JSON representation.
export async function toClipInfo(
    clip: ResolvedClip,
    toTimeStamp: (time: TickTime) => TimeStamp,
): Promise<ClipInfo> {
    const { item } = clip;
    return {
        trackType: clip.trackType,
        trackIndex: clip.trackIndex,
        clipIndex: clip.clipIndex,
        name: await item.getName(),
        isSelected: await item.getIsSelected(),
        isDisabled: await item.isDisabled(),
        speed: await item.getSpeed(),
        start: toTimeStamp(await item.getStartTime()),
        end: toTimeStamp(await item.getEndTime()),
        duration: toTimeStamp(await item.getDuration()),
        inPoint: toTimeStamp(await item.getInPoint()),
        outPoint: toTimeStamp(await item.getOutPoint()),
    };
}

// Converts many resolved clips into their JSON representation.
export async function toClipInfos(
    sequence: Sequence,
    clips: ResolvedClip[],
): Promise<ClipInfo[]> {
    const toTimeStamp = await createTimeStampConverter(sequence);
    return Promise.all(clips.map((clip) => toClipInfo(clip, toTimeStamp)));
}

// Creates a TrackItemSelection containing the given clips, e.g., to pass it to `SequenceEditor.createRemoveItemsAction`.
export function createSelection(items: ClipTrackItem[]): TrackItemSelection {
    let selection: TrackItemSelection | undefined;
    ppro.TrackItemSelection.createEmptySelection((s) => (selection = s));
    if (!selection) throw new Error("Could not create a track item selection");
    for (const item of items) selection.addItem(item, true);
    return selection;
}

/**
 * Lists the clips of the active sequence, optionally limited to one track type or a single track.
 * @param trackType Limits the result to "video" or "audio" clips. Required if `trackIndex` is given.
 * @param trackIndex Limits the result to the track with this zero-based index.
 * @returns An array of `ClipInfo` objects (track type/index, clip index, name, selection/disabled state, speed, and start/end/duration/in/out as `TimeStamp`).
 */
export async function getClips(
    trackType?: TrackType,
    trackIndex?: number,
): Promise<ClipInfo[]> {
    if (trackIndex !== undefined && trackType === undefined)
        throw new Error("trackIndex requires trackType");
    const sequence = await requireActiveSequence();
    return toClipInfos(
        sequence,
        await getClipsOfTracks(sequence, trackType, trackIndex),
    );
}

/**
 * Lists the clips that are currently selected in the timeline.
 * @returns An array of `ClipInfo` objects, empty if nothing is selected.
 */
export async function getSelectedClips(): Promise<ClipInfo[]> {
    const sequence = await requireActiveSequence();
    return toClipInfos(sequence, await getSelectedClipRefs(sequence));
}

/**
 * Lists the clips on all tracks that are located at the given time, i.e., the clips under the playhead.
 * @param seconds The time in seconds. Defaults to the playhead position.
 * @returns An array of `ClipInfo` objects.
 */
export async function getClipsAtTime(seconds?: number): Promise<ClipInfo[]> {
    const sequence = await requireActiveSequence();
    const time = await secondsOrPlayhead(sequence, seconds);
    const matches: ResolvedClip[] = [];
    for (const clip of await getClipsOfTracks(sequence)) {
        const start = await clip.item.getStartTime();
        const end = await clip.item.getEndTime();
        if (start.seconds <= time.seconds && time.seconds < end.seconds)
            matches.push(clip);
    }
    return toClipInfos(sequence, matches);
}

/**
 * Selects a clip in the timeline.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the clip's track.
 * @param clipIndex The zero-based index of the clip on its track.
 * @param addToSelection Whether to keep the current selection. Defaults to false, i.e., the clip becomes the only selected clip.
 * @returns True if Premiere reported success.
 */
export async function selectClip(
    trackType: TrackType,
    trackIndex: number,
    clipIndex: number,
    addToSelection?: boolean,
): Promise<boolean> {
    const sequence = await requireActiveSequence();
    const [clip] = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    if (!addToSelection) await sequence.clearSelection();
    const selection = await sequence.getSelection();
    selection.addItem(clip.item);
    return sequence.setSelection(selection);
}

/**
 * Deselects all clips in the timeline.
 * @returns True if Premiere reported success.
 */
export async function clearSelection(): Promise<boolean> {
    const sequence = await requireActiveSequence();
    return sequence.clearSelection();
}

/**
 * Renames clips in the timeline. Renames all selected clips if no clip is addressed.
 * @param name The new clip name.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are renamed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The renamed clips as `ClipInfo` objects.
 */
export async function renameClips(
    name: string,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    runTransaction(project, "Rename clips", () =>
        clips.map((clip) => clip.item.createSetNameAction(name)),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Enables or disables clips in the timeline. Applies to all selected clips if no clip is addressed.
 * @param enabled True to enable, false to disable the clips.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function setClipsEnabled(
    enabled: boolean,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    runTransaction(project, enabled ? "Enable clips" : "Disable clips", () =>
        clips.map((clip) => clip.item.createSetDisabledAction(!enabled)),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Moves clips in time by an offset, keeping their duration. Applies to all selected clips if no clip is addressed.
 * @param offsetSeconds The offset in seconds; negative values move the clips to the left.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are moved.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The moved clips as `ClipInfo` objects.
 */
export async function moveClips(
    offsetSeconds: number,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    const offset = ppro.TickTime.createWithSeconds(offsetSeconds);
    runTransaction(project, "Move clips", () =>
        clips.map((clip) => clip.item.createMoveAction(offset)),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Sets the timeline start and/or end of clips, which trims (or extends) them. Applies to all selected clips if no clip is addressed.
 * Example: trimming the start of all selected clips to the playhead.
 * @param startSeconds The new start time in seconds. Unchanged if omitted.
 * @param endSeconds The new end time in seconds. Unchanged if omitted.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are trimmed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The trimmed clips as `ClipInfo` objects.
 */
export async function trimClips(
    startSeconds?: number,
    endSeconds?: number,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    if (startSeconds === undefined && endSeconds === undefined)
        throw new Error("Pass startSeconds and/or endSeconds");
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    runTransaction(project, "Trim clips", () =>
        clips.flatMap((clip) => [
            ...(startSeconds !== undefined
                ? [
                      clip.item.createSetStartAction(
                          ppro.TickTime.createWithSeconds(startSeconds),
                      ),
                  ]
                : []),
            ...(endSeconds !== undefined
                ? [
                      clip.item.createSetEndAction(
                          ppro.TickTime.createWithSeconds(endSeconds),
                      ),
                  ]
                : []),
        ]),
    );
    return toClipInfos(sequence, clips);
}

type TrimSide = "start" | "end";

/**
 * Trims clips at the playhead without closing the gap. Applies to all selected clips if no clip is addressed; clips not under the playhead are ignored.
 * @param side "start" removes the part before the playhead, "end" removes the part after the playhead.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are considered.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The trimmed clips as `ClipInfo` objects.
 */
export async function trimClipsToPlayhead(
    side: TrimSide,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const playhead = await getAlignedPlayhead(sequence);
    const clips: ResolvedClip[] = [];
    for (const clip of await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    )) {
        const start = BigInt((await clip.item.getStartTime()).ticks);
        const end = BigInt((await clip.item.getEndTime()).ticks);
        const p = BigInt(playhead.ticks);
        if (start < p && p < end) clips.push(clip);
    }
    if (clips.length === 0)
        throw new Error("None of the clips is under the playhead");
    runTransaction(project, `Trim clip ${side}s to playhead`, () =>
        clips.map((clip) =>
            side === "start"
                ? clip.item.createSetStartAction(playhead)
                : clip.item.createSetEndAction(playhead),
        ),
    );
    return toClipInfos(sequence, clips);
}

type RippleTrimResult = {
    trimmed: ClipInfo[];
    shiftedCount: number;
    removed: { start: TimeStamp; end: TimeStamp };
};

/**
 * Ripple trims clips at the playhead, like Premiere's Q ("start") and W ("end"): the part before/after the playhead is removed and
 * everything behind it on ALL tracks moves left to close the gap, in one undo step. Applies to the selected clips if no clip is addressed.
 * All addressed clips must lose the same time range. Clips on other tracks with exactly the same trimmed edge (e.g. linked audio) are trimmed, too.
 * Refuses if any other clip overlaps the removed range, as shifting would collide with it.
 * @param side "start" removes from the clip start to the playhead (Q), "end" removes from the playhead to the clip end (W).
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are considered.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The trimmed clips, the number of shifted clips and the removed time range.
 */
export async function rippleTrimClipsToPlayhead(
    side: TrimSide,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<RippleTrimResult> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const playhead = await getAlignedPlayhead(sequence);
    const p = BigInt(playhead.ticks);

    // Ticks are compared as BigInt, as they exceed the safe integer range of numbers.
    type Span = { clip: ResolvedClip; start: bigint; end: bigint };
    const spanOf = async (clip: ResolvedClip): Promise<Span> => ({
        clip,
        start: BigInt((await clip.item.getStartTime()).ticks),
        end: BigInt((await clip.item.getEndTime()).ticks),
    });
    const describe = async ({ clip }: Span) =>
        `${clip.trackType} ${clip.trackIndex}/${clip.clipIndex} "${await clip.item.getName()}"`;
    const sameClip = (a: Span, b: Span) =>
        a.clip.trackType === b.clip.trackType &&
        a.clip.trackIndex === b.clip.trackIndex &&
        a.clip.clipIndex === b.clip.clipIndex;

    // 1. Determine the removed range [a, b] from the addressed clips under the playhead.
    const targets: Span[] = [];
    for (const clip of await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    )) {
        const span = await spanOf(clip);
        if (span.start < p && p < span.end) targets.push(span);
    }
    if (targets.length === 0)
        throw new Error("None of the clips is under the playhead");
    const rangeOf = (span: Span): [bigint, bigint] =>
        side === "start" ? [span.start, p] : [p, span.end];
    const [a, b] = rangeOf(targets[0]);
    for (const target of targets) {
        const [ta, tb] = rangeOf(target);
        if (ta !== a || tb !== b)
            throw new Error(
                `The clips would lose different time ranges (${await describe(targets[0])} vs. ${await describe(target)}); ripple trim them separately`,
            );
    }

    // 2. Classify all clips of the sequence: linked partners are trimmed, clips behind the range are shifted, overlapping clips block.
    const shifted: Span[] = [];
    for (const clip of await getClipsOfTracks(sequence)) {
        const span = await spanOf(clip);
        if (targets.some((t) => sameClip(t, span))) continue;
        const isPartner =
            span.start < p &&
            p < span.end &&
            (side === "start" ? span.start === a : span.end === b);
        if (isPartner) targets.push(span);
        else if (span.start >= b) shifted.push(span);
        else if (span.end > a)
            throw new Error(
                `${await describe(span)} overlaps the removed range; trim or move it first`,
            );
    }
    shifted.sort((x, y) =>
        x.start < y.start ? -1 : x.start > y.start ? 1 : 0,
    );

    // 3. Trims first, then moves in timeline order, so that every clip moves into already freed space.
    // For "start", the trimmed clips also move back to their old start. As actions are computed against the state at their creation,
    // this move is validated against the UNtrimmed clip: if the removed length exceeds the clip's start time, the clip would end up
    // before 0 and Premiere rejects the transaction ("Invalid parameter"). In that case, the trim gets its own transaction first.
    const toTimeStamp = await createTimeStampConverter(sequence);
    const removedStart = ppro.TickTime.createWithTicks(a.toString());
    const removedEnd = ppro.TickTime.createWithTicks(b.toString());
    const removedLength = b - a;
    const backwards = ppro.TickTime.TIME_ZERO.subtract(
        removedEnd.subtract(removedStart),
    );
    const label = `Ripple trim clip ${side}s to playhead`;
    const trims = () =>
        targets.map(({ clip }) =>
            side === "start"
                ? clip.item.createSetStartAction(playhead)
                : clip.item.createSetEndAction(playhead),
        );
    const moves = (includeTargets: boolean) => [
        ...(includeTargets
            ? targets.map(({ clip }) => clip.item.createMoveAction(backwards))
            : []),
        ...shifted.map(({ clip }) => clip.item.createMoveAction(backwards)),
    ];
    if (side === "start" && targets.some((t) => t.start < removedLength)) {
        runTransaction(project, `${label} (1/2)`, trims);
        runTransaction(project, `${label} (2/2)`, () => moves(true));
    } else {
        runTransaction(project, label, () => [
            ...trims(),
            ...moves(side === "start"),
        ]);
    }

    return {
        trimmed: await toClipInfos(
            sequence,
            targets.map((t) => t.clip),
        ),
        shiftedCount: shifted.length,
        removed: {
            start: toTimeStamp(removedStart),
            end: toTimeStamp(removedEnd),
        },
    };
}

/**
 * Removes clips from the timeline. Removes all selected clips if no clip is addressed.
 * @param ripple Whether to close the resulting gaps (ripple delete). Defaults to false.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are removed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The number of removed clips.
 */
export async function removeClips(
    ripple?: boolean,
    trackType?: TrackType,
    trackIndex?: number,
    clipIndex?: number,
): Promise<number> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    const editor = ppro.SequenceEditor.getEditor(sequence);
    runTransaction(
        project,
        ripple ? "Ripple delete clips" : "Remove clips",
        () => [
            editor.createRemoveItemsAction(
                createSelection(clips.map((clip) => clip.item)),
                ripple ?? false,
                Constants.MediaType.ANY,
            ),
        ],
    );
    return clips.length;
}

/**
 * Places a project item (clip or sequence) on the timeline of the active sequence.
 * @param itemPath The path of the item in the project panel, e.g. "Footage/clip01.mp4", see `getProjectItems`.
 * @param seconds The time to place the item at. Defaults to the playhead position.
 * @param videoTrackIndex The zero-based video track to place the video on. Defaults to 0.
 * @param audioTrackIndex The zero-based audio track to place the audio on. Defaults to 0.
 * @param overwrite Whether to overwrite existing clips instead of inserting (shifting subsequent clips). Defaults to false.
 */
export async function insertProjectItem(
    itemPath: string,
    seconds?: number,
    videoTrackIndex?: number,
    audioTrackIndex?: number,
    overwrite?: boolean,
): Promise<void> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const item = await findProjectItemByPath(project, itemPath);
    const time = await secondsOrPlayhead(sequence, seconds);
    const editor = ppro.SequenceEditor.getEditor(sequence);
    runTransaction(project, `Place ${item.name}`, () => [
        overwrite
            ? editor.createOverwriteItemAction(
                  item,
                  time,
                  videoTrackIndex ?? 0,
                  audioTrackIndex ?? 0,
              )
            : editor.createInsertProjectItemAction(
                  item,
                  time,
                  videoTrackIndex ?? 0,
                  audioTrackIndex ?? 0,
                  false,
              ),
    ]);
}

type SplitResult = {
    splitCount: number;
    skipped: string[];
};

/**
 * EXPERIMENTAL: Splits all clips at the given time, emulating the razor tool, as Premiere 27.0 offers no razor API.
 * Each clip is duplicated and both parts are trimmed so that they meet at the split time. Clips with a speed other than 100%,
 * or with less than one frame on either side of the split time, are skipped. Note: This creates three undo steps.
 * @param seconds The time to split at, aligned to the nearest frame. Defaults to the playhead position.
 * @param trackType Limits the split to "video" or "audio" tracks. Defaults to both.
 * @param trackIndex Limits the split to the track with this zero-based index. Requires `trackType`.
 * @returns The number of split clips and a list of reasons for skipped clips.
 */
export async function splitClips(
    seconds?: number,
    trackType?: TrackType,
    trackIndex?: number,
): Promise<SplitResult> {
    if (trackIndex !== undefined && trackType === undefined)
        throw new Error("trackIndex requires trackType");
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const frameRate = (await sequence.getSettings()).getVideoFrameRate();
    const oneFrame = ppro.TickTime.createWithFrameAndFrameRate(1, frameRate);
    const t = (await secondsOrPlayhead(sequence, seconds)).alignToNearestFrame(
        frameRate,
    );

    type SplitTarget = {
        clip: ResolvedClip;
        start: TickTime;
        end: TickTime;
        inPoint: TickTime;
    };
    const targets: SplitTarget[] = [];
    const skipped: string[] = [];
    for (const clip of await getClipsOfTracks(
        sequence,
        trackType,
        trackIndex,
    )) {
        const start = await clip.item.getStartTime();
        const end = await clip.item.getEndTime();
        if (!(start.seconds < t.seconds && t.seconds < end.seconds)) continue;
        const label = `${clip.trackType} ${clip.trackIndex}/${clip.clipIndex} "${await clip.item.getName()}"`;
        if ((await clip.item.getSpeed()) !== 1) {
            skipped.push(`${label}: speed is not 100%`);
            continue;
        }
        if (
            t.subtract(start).seconds < oneFrame.seconds ||
            end.subtract(t).seconds <= oneFrame.seconds
        ) {
            skipped.push(
                `${label}: less than one frame next to the split time`,
            );
            continue;
        }
        targets.push({
            clip,
            start,
            end,
            inPoint: await clip.item.getInPoint(),
        });
    }
    if (targets.length === 0) return { splitCount: 0, skipped };

    // Important UXP detail: Changing the in point of a track item trims its head, i.e., it moves the start time along
    // (and changing the start moves the in point). Only a move changes the relation between start time and in point.
    // So the duplicate must end up at the same "offset" as the original: we clone it shifted by one frame and move it back at the end.
    const editor = ppro.SequenceEditor.getEditor(sequence);

    // 1. Shorten each clip to one frame, so that its duplicate cannot overwrite anything.
    runTransaction(project, "Split clips (1/3: make room)", () =>
        targets.map(({ clip, start }) =>
            clip.item.createSetEndAction(start.add(oneFrame)),
        ),
    );
    // 2. Duplicate each shortened clip directly behind itself.
    runTransaction(project, "Split clips (2/3: duplicate)", () =>
        targets.map(({ clip }) =>
            editor.createCloneTrackItemAction(
                clip.item,
                oneFrame,
                0,
                0,
                clip.trackType === "video",
                false,
            ),
        ),
    );
    // 3. Find the duplicates (they start one frame after the original) and turn them into the second parts, then restore the first parts.
    const duplicates: { item: ClipTrackItem; target: SplitTarget }[] = [];
    for (const target of targets) {
        const duplicateStart = target.start.add(oneFrame).ticks;
        const track = await getTrack(
            sequence,
            target.clip.trackType,
            target.clip.trackIndex,
        );
        let duplicate: ClipTrackItem | undefined;
        for (const item of getTrackClips(track)) {
            if ((await item.getStartTime()).ticks === duplicateStart)
                duplicate = item;
        }
        if (duplicate) duplicates.push({ item: duplicate, target });
        else
            skipped.push(
                `${target.clip.trackType} ${target.clip.trackIndex}/${target.clip.clipIndex}: duplicate not found after cloning`,
            );
    }
    // Second important UXP detail: Actions are computed against the state at their creation, i.e., before the transaction runs.
    // Two actions on the same clip in one transaction therefore behave like deltas that add up, e.g., two `createSetEndAction(E)` extend twice.
    // The actions below are ordered so that every intermediate state is valid and never touches a neighboring clip.
    // Duplicate is at [S+1f, S+2f], source from I; the original is at [S, S+1f].
    runTransaction(project, "Split clips (3/3: trim parts)", () =>
        duplicates.flatMap(({ item, target }) => {
            const duplicateEnd = target.start.add(oneFrame).add(oneFrame);
            return [
                // end delta E-(S+2f)  =>  [S+1f, E]
                item.createSetEndAction(target.end),
                // head trim by (t-S)  =>  [t+1f, E], source from I+(t-S)
                item.createSetInPointAction(
                    target.inPoint.add(t.subtract(target.start)),
                ),
                // move by -1f  =>  [t, E-1f]
                item.createMoveAction(
                    ppro.TickTime.TIME_ZERO.subtract(oneFrame),
                ),
                // end delta +1f (relative to the end at creation, S+2f)  =>  [t, E]
                item.createSetEndAction(duplicateEnd.add(oneFrame)),
                // first part  =>  [S, t]
                target.clip.item.createSetEndAction(t),
            ];
        }),
    );

    return { splitCount: duplicates.length, skipped };
}
