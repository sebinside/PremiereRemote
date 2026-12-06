/**
 * @fileoverview Common actions to query and modify the active project and its project panel items (bins, clips, sequences).
 * Project items are addressed by their bin path, e.g. `"Footage/A-Cam/clip01.mp4"`.
 */

import type { FolderItem, Project, ProjectItem } from "@adobe/premierepro";
import { ppro, requireActiveProject, runTransaction } from "./utils.js";

/** A project panel item, serializable as JSON. `path` can be passed directly to other `common` actions. */
export type ProjectItemInfo = {
    name: string;
    path: string;
    id: string;
    kind: "bin" | "sequence" | "clip" | "other";
    mediaPath: string | null;
    colorLabelIndex: number | null;
};

// Returns true if the project item is a bin (folder) in the project panel.
export function isBin(item: ProjectItem): boolean {
    return (
        item.type === ppro.ProjectItem.TYPE_BIN ||
        item.type === ppro.ProjectItem.TYPE_ROOT
    );
}

// Finds a project item by its bin path (e.g. "Footage/A-Cam/clip01.mp4"). The empty string returns the root bin.
export async function findProjectItemByPath(
    project: Project,
    path: string,
): Promise<ProjectItem> {
    let current: ProjectItem = ppro.ProjectItem.cast(
        await project.getRootItem(),
    );
    for (const name of path.split("/").filter((part) => part !== "")) {
        if (!isBin(current))
            throw new Error(
                `Project item "${current.name}" is not a bin (path "${path}")`,
            );
        const children = await ppro.FolderItem.cast(current).getItems();
        const next = children.find((child) => child.name === name);
        if (!next)
            throw new Error(
                `Project item "${name}" not found (path "${path}")`,
            );
        current = next;
    }
    return current;
}

// Like `findProjectItemByPath`, but ensures the item is a bin.
export async function findBinByPath(
    project: Project,
    path: string,
): Promise<FolderItem> {
    const item = await findProjectItemByPath(project, path);
    if (!isBin(item)) throw new Error(`Project item "${path}" is not a bin`);
    return ppro.FolderItem.cast(item);
}

// Converts a project item into its JSON representation.
export async function toProjectItemInfo(
    item: ProjectItem,
    path: string,
): Promise<ProjectItemInfo> {
    let kind: ProjectItemInfo["kind"] = "other";
    let mediaPath: string | null = null;
    if (isBin(item)) {
        kind = "bin";
    } else if (item.type === ppro.ProjectItem.TYPE_CLIP) {
        const clip = ppro.ClipProjectItem.cast(item);
        if (await clip.isSequence()) {
            kind = "sequence";
        } else {
            kind = "clip";
            mediaPath = (await clip.getMediaFilePath()) || null;
        }
    }
    return {
        name: item.name,
        path,
        id: item.getId(),
        kind,
        mediaPath,
        // Throws for some items (observed in Premiere 27.0), so a missing label must not break listings.
        colorLabelIndex: await item.getColorLabelIndex().catch(() => null),
    };
}

type ProjectInfo = {
    name: string;
    path: string;
    guid: string;
    activeSequenceName: string | null;
    sequenceCount: number;
};

/**
 * Returns basic information about the active project.
 * @returns The project's name, file path, guid, the name of the active sequence (or null), and the number of sequences.
 */
export async function getProjectInfo(): Promise<ProjectInfo> {
    const project = await requireActiveProject();
    const activeSequence = await project.getActiveSequence();
    return {
        name: project.name,
        path: project.path,
        guid: project.guid.toString(),
        activeSequenceName: activeSequence ? activeSequence.name : null,
        sequenceCount: (await project.getSequences()).length,
    };
}

/**
 * Lists the items (bins, clips, sequences) of a bin in the project panel.
 * @param binPath The bin to list, e.g. "Footage/A-Cam", see `getProjectItems`. Defaults to the root bin.
 * @param recursive Whether to include the contents of nested bins. Defaults to false.
 * @returns An array of `ProjectItemInfo` objects with name, path, id, kind ("bin" | "sequence" | "clip" | "other"), media file path and color label index (null if Premiere cannot read it).
 */
export async function getProjectItems(
    binPath?: string,
    recursive?: boolean,
): Promise<ProjectItemInfo[]> {
    const project = await requireActiveProject();
    const result: ProjectItemInfo[] = [];

    const visit = async (binItem: ProjectItem, prefix: string) => {
        const children = await ppro.FolderItem.cast(binItem).getItems();
        for (const child of children) {
            const childPath = prefix ? `${prefix}/${child.name}` : child.name;
            result.push(await toProjectItemInfo(child, childPath));
            if (recursive && isBin(child)) await visit(child, childPath);
        }
    };

    const startPath = (binPath ?? "").replace(/^\/+|\/+$/g, "");
    await visit(
        ppro.ProjectItem.cast(await findBinByPath(project, startPath)),
        startPath,
    );
    return result;
}

/**
 * Returns the items currently selected in the project panel.
 * @returns An array of `ProjectItemInfo` objects. As the selection API does not provide paths, `path` only contains the item name.
 */
export async function getSelectedProjectItems(): Promise<ProjectItemInfo[]> {
    const project = await requireActiveProject();
    const selection = await ppro.ProjectUtils.getSelection(project);
    const items = await selection.getItems();
    return Promise.all(items.map((item) => toProjectItemInfo(item, item.name)));
}

/**
 * Creates a new bin. If a bin with the same name exists, Premiere makes the name unique.
 * @param name The name of the new bin.
 * @param parentBinPath The bin to create the new bin in, e.g. "Footage", see `getProjectItems`. Defaults to the root bin.
 */
export async function createBin(
    name: string,
    parentBinPath?: string,
): Promise<void> {
    const project = await requireActiveProject();
    const parent = await findBinByPath(project, parentBinPath ?? "");
    runTransaction(project, `Create bin ${name}`, () => [
        parent.createBinAction(name, true),
    ]);
}

/**
 * Imports a single media file into the project without showing any dialogs.
 * @param filePath The absolute path of the file on the machine running Premiere.
 * @param binPath The bin to import into, e.g. "Footage", see `getProjectItems`. Defaults to the root bin.
 * @returns True if Premiere reported a successful import.
 */
export async function importFile(
    filePath: string,
    binPath?: string,
): Promise<boolean> {
    const project = await requireActiveProject();
    const bin = await findProjectItemByPath(project, binPath ?? "");
    if (!isBin(bin)) throw new Error(`Project item "${binPath}" is not a bin`);
    return project.importFiles([filePath], true, bin, false);
}

/**
 * Renames a project item (bin, clip or sequence).
 * @param itemPath The path of the item, e.g. "Footage/clip01.mp4", see `getProjectItems`.
 * @param newName The new name.
 */
export async function renameProjectItem(
    itemPath: string,
    newName: string,
): Promise<void> {
    const project = await requireActiveProject();
    const item = await findProjectItemByPath(project, itemPath);
    runTransaction(project, `Rename ${item.name}`, () => [
        item.createSetNameAction(newName),
    ]);
}

/**
 * Sets the label color of a project item, as shown in the project panel and the timeline.
 * @param itemPath The path of the item, e.g. "Footage/clip01.mp4", see `getProjectItems`.
 * @param colorLabelIndex The index of the label color, as listed in Premiere's label preferences (0-15).
 */
export async function setProjectItemColorLabel(
    itemPath: string,
    colorLabelIndex: number,
): Promise<void> {
    const project = await requireActiveProject();
    const item = await findProjectItemByPath(project, itemPath);
    runTransaction(project, `Set label of ${item.name}`, () => [
        item.createSetColorLabelAction(colorLabelIndex),
    ]);
}

/**
 * Removes a project item (bin, clip or sequence) from the project. Removing a bin removes its contents, too.
 * @param itemPath The path of the item, e.g. "Footage/clip01.mp4", see `getProjectItems`.
 */
export async function removeProjectItem(itemPath: string): Promise<void> {
    const project = await requireActiveProject();
    const item = await findProjectItemByPath(project, itemPath);
    if (item.type === ppro.ProjectItem.TYPE_ROOT)
        throw new Error("The root bin cannot be removed");
    const parent = item.getParentBin();
    runTransaction(project, `Remove ${item.name}`, () => [
        parent.createRemoveItemAction(item),
    ]);
}

/**
 * Saves the active project.
 * @returns True if Premiere reported a successful save.
 */
export async function saveProject(): Promise<boolean> {
    const project = await requireActiveProject();
    return project.save();
}
