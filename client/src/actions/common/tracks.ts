/**
 * @fileoverview Common actions to query and modify the tracks of the active sequence.
 * Note: UXP (Premiere 27.0) offers no API for track locking and targeting yet.
 */

import type {
    Action,
    AudioClipTrackItem,
    AudioTrack,
    Sequence,
    VideoClipTrackItem,
    VideoTrack,
} from "@adobe/premierepro";
import {
    Constants,
    requireActiveProject,
    requireActiveSequence,
    runTransaction,
    type TrackType,
} from "./utils.js";

export type ClipTrackItem = VideoClipTrackItem | AudioClipTrackItem;
export type Track = VideoTrack | AudioTrack;

// Returns all tracks of the given type in index order.
export async function getAllTracks(
    sequence: Sequence,
    trackType: TrackType,
): Promise<Track[]> {
    const count =
        trackType === "video"
            ? await sequence.getVideoTrackCount()
            : await sequence.getAudioTrackCount();
    const tracks: Track[] = [];
    for (let i = 0; i < count; i++) {
        tracks.push(await getTrack(sequence, trackType, i));
    }
    return tracks;
}

// Returns a single track or throws if the index is out of range.
export async function getTrack(
    sequence: Sequence,
    trackType: TrackType,
    trackIndex: number,
): Promise<Track> {
    const count =
        trackType === "video"
            ? await sequence.getVideoTrackCount()
            : await sequence.getAudioTrackCount();
    if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= count)
        throw new Error(
            `${trackType} track ${trackIndex} does not exist (the sequence has ${count} ${trackType} tracks)`,
        );
    return trackType === "video"
        ? sequence.getVideoTrack(trackIndex)
        : sequence.getAudioTrack(trackIndex);
}

// Returns the clips of a track (no empty items, no transitions) in timeline order. The array position is the `clipIndex`.
export function getTrackClips(track: Track): ClipTrackItem[] {
    return track.getTrackItems(Constants.TrackItemType.CLIP, false);
}

type TrackInfo = {
    trackType: TrackType;
    trackIndex: number;
    name: string;
    isMuted: boolean;
    clipCount: number;
};

/**
 * Lists the tracks of the active sequence.
 * @param trackType Limits the result to "video" or "audio" tracks. Defaults to both.
 * @returns An array of tracks with type, index, name, mute state and number of clips.
 */
export async function getTracks(trackType?: TrackType): Promise<TrackInfo[]> {
    const sequence = await requireActiveSequence();
    const result: TrackInfo[] = [];
    for (const type of trackType
        ? [trackType]
        : (["video", "audio"] as const)) {
        for (const track of await getAllTracks(sequence, type)) {
            result.push({
                trackType: type,
                trackIndex: await track.getIndex(),
                name: track.name,
                isMuted: await track.isMuted(),
                clipCount: getTrackClips(track).length,
            });
        }
    }
    return result;
}

/**
 * Mutes or unmutes a track. For video tracks, this toggles the track output (eye icon).
 * @param trackType The type of the track, "video" or "audio".
 * @param trackIndex The zero-based index of the track.
 * @param muted True to mute, false to unmute.
 * @returns True if Premiere reported success.
 */
export async function setTrackMuted(
    trackType: TrackType,
    trackIndex: number,
    muted: boolean,
): Promise<boolean> {
    const sequence = await requireActiveSequence();
    const track = await getTrack(sequence, trackType, trackIndex);
    return track.setMute(muted);
}

/**
 * Renames a track.
 * @param trackType The type of the track, "video" or "audio".
 * @param trackIndex The zero-based index of the track.
 * @param name The new track name.
 */
export async function renameTrack(
    trackType: TrackType,
    trackIndex: number,
    name: string,
): Promise<void> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const track = await getTrack(sequence, trackType, trackIndex);
    runTransaction(project, `Rename track ${track.name}`, () => [
        track.createSetNameAction(name) as Action,
    ]);
}
