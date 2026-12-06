/**
 * @fileoverview Common actions to query and modify effects (components), effect parameters, and transitions of timeline clips.
 * Actions that modify clips work on all addressed clips at once and default to the current timeline selection.
 * Effects are addressed by name (match name or localized display name), so that the same call works on clips with different effect stacks.
 */

import type {
    AudioClipTrackItem,
    AudioComponentChain,
    Component,
    ComponentParam,
    VideoClipTrackItem,
    VideoComponentChain,
} from "@adobe/premierepro";
import {
    type ClipInfo,
    type ResolvedClip,
    resolveClips,
    toClipInfos,
} from "./clips.js";
import {
    Constants,
    ppro,
    requireActiveProject,
    requireActiveSequence,
    runTransaction,
    type TrackType,
} from "./utils.js";

type VideoEffectInfo = {
    matchName: string;
    displayName: string;
};

type EffectParamValue =
    | number
    | string
    | boolean
    | { x: number; y: number }
    | { red: number; green: number; blue: number; alpha: number }
    | null;

type EffectInfo = {
    effectIndex: number;
    matchName: string;
    displayName: string;
    params: {
        paramIndex: number;
        name: string;
        value: EffectParamValue;
        isTimeVarying: boolean;
    }[];
};

// The intrinsic Motion effect of every video clip and the indices of its parameters.
// Assumption based on the Effect Controls panel order (Position, Scale, Scale Width, Uniform Scale, Rotation, ...); verify when in doubt.
const MOTION_MATCH_NAME = "AE.ADBE Motion";
const MOTION_SCALE_PARAM_INDEX = 1;
const MOTION_ROTATION_PARAM_INDEX = 4;

// Returns the elements of `values` that contain `filter` (case-insensitive), or all if no filter is given.
function applyFilter<T>(
    values: T[],
    toText: (value: T) => string,
    filter?: string,
): T[] {
    if (!filter) return values;
    const needle = filter.toLowerCase();
    return values.filter((value) =>
        toText(value).toLowerCase().includes(needle),
    );
}

// Returns the effect chain of a timeline clip.
export async function getComponentChain(
    clip: ResolvedClip,
): Promise<VideoComponentChain | AudioComponentChain> {
    return clip.item.getComponentChain();
}

// Finds the first effect of a chain whose match name equals `name` or whose display name equals `name` (case-insensitive).
export async function findEffect(
    chain: VideoComponentChain | AudioComponentChain,
    name: string,
): Promise<Component | undefined> {
    for (let i = 0; i < chain.getComponentCount(); i++) {
        const component = chain.getComponentAtIndex(i);
        if (
            (await component.getMatchName()) === name ||
            (await component.getDisplayName()).toLowerCase() ===
                name.toLowerCase()
        )
            return component;
    }
    return undefined;
}

// Finds a parameter of an effect by its display name (case-insensitive).
export function findParam(
    component: Component,
    name: string,
): ComponentParam | undefined {
    for (let i = 0; i < component.getParamCount(); i++) {
        const param = component.getParam(i);
        if (param.displayName.toLowerCase() === name.toLowerCase())
            return param;
    }
    return undefined;
}

// Reads the static (non-keyframed) value of a parameter and converts it to JSON. Returns null for values that cannot be read.
export async function readParamValue(
    param: ComponentParam,
): Promise<EffectParamValue> {
    try {
        const start = await param.getStartValue();
        if ("red" in start)
            return {
                red: start.red,
                green: start.green,
                blue: start.blue,
                alpha: start.alpha,
            };
        if ("getText" in start) return start.getText(); // MOGRT text and comments
        const value = start.value.value;
        if (Array.isArray(value)) return { x: value[0], y: value[1] }; // PointKeyframe
        return value;
    } catch {
        return null;
    }
}

// Resolves a video effect name (match name or display name, case-insensitive) to its match name.
// Assumes that `getMatchNames()` and `getDisplayNames()` return the effects in the same order.
export async function resolveVideoEffectMatchName(
    name: string,
): Promise<string> {
    const matchNames = await ppro.VideoFilterFactory.getMatchNames();
    if (matchNames.includes(name)) return name;
    const displayNames = await ppro.VideoFilterFactory.getDisplayNames();
    const index = displayNames.findIndex(
        (d) => d.toLowerCase() === name.toLowerCase(),
    );
    if (index < 0 || !matchNames[index])
        throw new Error(
            `Video effect "${name}" not found. Use getAvailableVideoEffects to list effects.`,
        );
    return matchNames[index];
}

/**
 * Lists the video effects that can be applied with `addVideoEffect`.
 * @param filter Only returns effects whose match or display name contains this text (case-insensitive).
 * @returns An array of effects with locale-independent match name (e.g. "PR.ADBE Gamma Correction") and localized display name.
 */
export async function getAvailableVideoEffects(
    filter?: string,
): Promise<VideoEffectInfo[]> {
    const matchNames = await ppro.VideoFilterFactory.getMatchNames();
    const displayNames = await ppro.VideoFilterFactory.getDisplayNames();
    const effects = matchNames.map((matchName, i) => ({
        matchName,
        displayName: displayNames[i] ?? "",
    }));
    return applyFilter(
        effects,
        (e) => `${e.matchName} ${e.displayName}`,
        filter,
    );
}

/**
 * Lists the audio effects that can be applied with `addAudioEffect`.
 * @param filter Only returns effects whose display name contains this text (case-insensitive).
 * @returns An array of localized audio effect display names.
 */
export async function getAvailableAudioEffects(
    filter?: string,
): Promise<string[]> {
    return applyFilter(
        await ppro.AudioFilterFactory.getDisplayNames(),
        (n) => n,
        filter,
    );
}

/**
 * Lists the video transitions that can be applied with `addVideoTransition`.
 * @param filter Only returns transitions whose match name contains this text (case-insensitive).
 * @returns An array of video transition match names.
 */
export async function getAvailableVideoTransitions(
    filter?: string,
): Promise<string[]> {
    return applyFilter(
        await ppro.TransitionFactory.getVideoTransitionMatchNames(),
        (n) => n,
        filter,
    );
}

/**
 * Lists the effects of a timeline clip, including intrinsic ones like Motion and Opacity, with their parameters.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the clip's track.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns An array of effects with index, match name, display name, and parameters (index, name, static value, whether keyframed).
 */
export async function getClipEffects(
    trackType: TrackType,
    trackIndex: number,
    clipIndex: number,
): Promise<EffectInfo[]> {
    const sequence = await requireActiveSequence();
    const [clip] = await resolveClips(
        sequence,
        trackType,
        trackIndex,
        clipIndex,
    );
    const chain = await getComponentChain(clip);
    const effects: EffectInfo[] = [];
    for (
        let effectIndex = 0;
        effectIndex < chain.getComponentCount();
        effectIndex++
    ) {
        const component = chain.getComponentAtIndex(effectIndex);
        const params: EffectInfo["params"] = [];
        for (
            let paramIndex = 0;
            paramIndex < component.getParamCount();
            paramIndex++
        ) {
            const param = component.getParam(paramIndex);
            params.push({
                paramIndex,
                name: param.displayName,
                value: await readParamValue(param),
                isTimeVarying: param.isTimeVarying(),
            });
        }
        effects.push({
            effectIndex,
            matchName: await component.getMatchName(),
            displayName: await component.getDisplayName(),
            params,
        });
    }
    return effects;
}

/**
 * Appends a video effect to video clips. Applies to all selected video clips if no clip is addressed.
 * @param effectName The match name (e.g. "PR.ADBE Gamma Correction") or display name of the effect, see `getAvailableVideoEffects`.
 * @param trackIndex The zero-based index of the video track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function addVideoEffect(
    effectName: string,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(sequence, "video", trackIndex, clipIndex);
    const matchName = await resolveVideoEffectMatchName(effectName);

    // Each clip needs its own component instance. Async preparations happen before the transaction.
    const prepared = await Promise.all(
        clips.map(async (clip) => ({
            chain: (await getComponentChain(clip)) as VideoComponentChain,
            component: await ppro.VideoFilterFactory.createComponent(matchName),
        })),
    );
    runTransaction(project, `Add ${effectName}`, () =>
        prepared.map(({ chain, component }) =>
            chain.createAppendComponentAction(component),
        ),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Appends an audio effect to audio clips. Applies to all selected audio clips if no clip is addressed.
 * @param effectName The display name of the effect (case-insensitive), see `getAvailableAudioEffects`.
 * @param trackIndex The zero-based index of the audio track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function addAudioEffect(
    effectName: string,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(sequence, "audio", trackIndex, clipIndex);
    const displayName = (await ppro.AudioFilterFactory.getDisplayNames()).find(
        (name) => name.toLowerCase() === effectName.toLowerCase(),
    );
    if (!displayName)
        throw new Error(
            `Audio effect "${effectName}" not found. Use getAvailableAudioEffects to list effects.`,
        );

    const prepared = await Promise.all(
        clips.map(async (clip) => ({
            chain: (await getComponentChain(clip)) as AudioComponentChain,
            component:
                await ppro.AudioFilterFactory.createComponentByDisplayName(
                    displayName,
                    clip.item as AudioClipTrackItem,
                ),
        })),
    );
    runTransaction(project, `Add ${displayName}`, () =>
        prepared.map(({ chain, component }) =>
            chain.createAppendComponentAction(component),
        ),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Removes an effect from clips. Applies to all selected clips if no clip is addressed. Clips without the effect are left unchanged.
 * @param effectName The match name or display name of the effect, see `getClipEffects`. Only the first matching effect per clip is removed.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function removeEffect(
    effectName: string,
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

    const prepared: {
        clip: ResolvedClip;
        chain: VideoComponentChain | AudioComponentChain;
        component: Component;
    }[] = [];
    for (const clip of clips) {
        const chain = await getComponentChain(clip);
        const component = await findEffect(chain, effectName);
        if (component) prepared.push({ clip, chain, component });
    }
    if (prepared.length === 0)
        throw new Error(`None of the clips has the effect "${effectName}"`);

    runTransaction(project, `Remove ${effectName}`, () =>
        prepared.map(({ chain, component }) =>
            chain.createRemoveComponentAction(component),
        ),
    );
    return toClipInfos(
        sequence,
        prepared.map((p) => p.clip),
    );
}

/**
 * Sets a static (non-keyframed) numeric value of an effect parameter on clips. Applies to all selected clips if no clip is addressed.
 * Clips without the effect are left unchanged. Checkbox parameters are set with 0 (off) or 1 (on).
 * @param effectName The match name or display name of the effect, see `getClipEffects`.
 * @param paramName The display name of the parameter (case-insensitive), see `getClipEffects`.
 * @param value The new value.
 * @param trackType The type of the clip's track, "video" or "audio".
 * @param trackIndex The zero-based index of the track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function setEffectParameter(
    effectName: string,
    paramName: string,
    value: number,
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

    const prepared: {
        clip: ResolvedClip;
        param: ComponentParam;
        value: number | boolean;
    }[] = [];
    for (const clip of clips) {
        const component = await findEffect(
            await getComponentChain(clip),
            effectName,
        );
        if (!component) continue;
        const param = findParam(component, paramName);
        if (!param)
            throw new Error(
                `Effect "${effectName}" has no parameter "${paramName}"`,
            );
        if (param.isTimeVarying())
            throw new Error(
                `Parameter "${paramName}" of "${effectName}" is keyframed; only static values can be set`,
            );
        const isBoolean = typeof (await readParamValue(param)) === "boolean";
        prepared.push({ clip, param, value: isBoolean ? value !== 0 : value });
    }
    if (prepared.length === 0)
        throw new Error(`None of the clips has the effect "${effectName}"`);

    runTransaction(project, `Set ${effectName} ${paramName}`, () =>
        prepared.map(({ param, value }) =>
            param.createSetValueAction(param.createKeyframe(value), true),
        ),
    );
    return toClipInfos(
        sequence,
        prepared.map((p) => p.clip),
    );
}

/**
 * Sets the scale and/or rotation of video clips via their intrinsic Motion effect. Applies to all selected video clips if no clip is addressed.
 * @param scale The new scale in percent, e.g. 120. Unchanged if omitted.
 * @param rotation The new rotation in degrees. Unchanged if omitted.
 * @param trackIndex The zero-based index of the video track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function setClipTransform(
    scale?: number,
    rotation?: number,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    if (scale === undefined && rotation === undefined)
        throw new Error("Pass scale and/or rotation");
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(sequence, "video", trackIndex, clipIndex);

    const updates: { param: ComponentParam; value: number }[] = [];
    for (const clip of clips) {
        const motion = await findEffect(
            await getComponentChain(clip),
            MOTION_MATCH_NAME,
        );
        if (!motion)
            throw new Error(
                `Clip "${await clip.item.getName()}" has no Motion effect`,
            );
        if (scale !== undefined)
            updates.push({
                param: motion.getParam(MOTION_SCALE_PARAM_INDEX),
                value: scale,
            });
        if (rotation !== undefined)
            updates.push({
                param: motion.getParam(MOTION_ROTATION_PARAM_INDEX),
                value: rotation,
            });
    }
    if (updates.some(({ param }) => param.isTimeVarying()))
        throw new Error(
            "Scale or rotation is keyframed on at least one clip; only static values can be set",
        );

    runTransaction(project, "Set clip transform", () =>
        updates.map(({ param, value }) =>
            param.createSetValueAction(param.createKeyframe(value), true),
        ),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Adds a video transition at the start or end of video clips. Applies to all selected video clips if no clip is addressed.
 * @param transitionName The match name of the transition (case-insensitive), see `getAvailableVideoTransitions`.
 * @param atStart Whether to add the transition at the start of the clips. Defaults to false (end).
 * @param durationSeconds The duration of the transition in seconds. Defaults to Premiere's default transition duration.
 * @param trackIndex The zero-based index of the video track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function addVideoTransition(
    transitionName: string,
    atStart?: boolean,
    durationSeconds?: number,
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(sequence, "video", trackIndex, clipIndex);
    const matchName = (
        await ppro.TransitionFactory.getVideoTransitionMatchNames()
    ).find((name) => name.toLowerCase() === transitionName.toLowerCase());
    if (!matchName)
        throw new Error(
            `Video transition "${transitionName}" not found. Use getAvailableVideoTransitions to list transitions.`,
        );

    const options = new ppro.AddTransitionOptions().setApplyToStart(
        atStart ?? false,
    );
    if (durationSeconds !== undefined)
        options.setDuration(ppro.TickTime.createWithSeconds(durationSeconds));

    runTransaction(project, `Add ${matchName}`, () =>
        clips.map((clip) =>
            (clip.item as VideoClipTrackItem).createAddVideoTransitionAction(
                ppro.TransitionFactory.createVideoTransition(matchName),
                options,
            ),
        ),
    );
    return toClipInfos(sequence, clips);
}

/**
 * Removes the video transitions of video clips. Applies to all selected video clips if no clip is addressed.
 * @param position Only removes the transition at the "start" or "end" of the clips. Defaults to both.
 * @param trackIndex The zero-based index of the video track. If `clipIndex` is omitted, all clips of the track are changed.
 * @param clipIndex The zero-based index of the clip on its track.
 * @returns The changed clips as `ClipInfo` objects.
 */
export async function removeVideoTransitions(
    position?: "start" | "end",
    trackIndex?: number,
    clipIndex?: number,
): Promise<ClipInfo[]> {
    const project = await requireActiveProject();
    const sequence = await requireActiveSequence(project);
    const clips = await resolveClips(sequence, "video", trackIndex, clipIndex);
    const transitionPosition =
        position === undefined
            ? undefined
            : position === "start"
              ? Constants.TransitionPosition.START
              : Constants.TransitionPosition.END;

    runTransaction(project, "Remove transitions", () =>
        clips.map((clip) => {
            const item = clip.item as VideoClipTrackItem;
            // Passing `undefined` explicitly fails with "Illegal Parameter type", so the argument must be omitted.
            return transitionPosition === undefined
                ? item.createRemoveVideoTransitionAction()
                : item.createRemoveVideoTransitionAction(transitionPosition);
        }),
    );
    return toClipInfos(sequence, clips);
}
