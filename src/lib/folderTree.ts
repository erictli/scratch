import type {
  NoteMetadata,
  FolderNode,
  SidebarSortBy,
  SidebarSortDir,
} from "../types/note";

export function compareNotes(
  a: NoteMetadata,
  b: NoteMetadata,
  pinnedIds: Set<string>,
  sortBy: SidebarSortBy = "modified",
  sortDir: SidebarSortDir = "desc",
): number {
  const ap = pinnedIds.has(a.id);
  const bp = pinnedIds.has(b.id);
  if (ap !== bp) return ap ? -1 : 1;

  let cmp = 0;
  if (sortBy === "alpha") {
    cmp = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  } else if (sortBy === "created") {
    cmp = (a.created || a.modified) - (b.created || b.modified);
  } else {
    cmp = a.modified - b.modified;
  }

  return sortDir === "asc" ? cmp : -cmp;
}

export interface FolderTreeData {
  rootNotes: NoteMetadata[];
  folders: FolderNode[];
}

export function buildFolderTree(
  notes: NoteMetadata[],
  pinnedIds: Set<string>,
  knownFolders?: string[],
  folderPrefix = "",
  sortBy: SidebarSortBy = "modified",
  sortDir: SidebarSortDir = "desc",
): FolderTreeData {
  const rootNotes: NoteMetadata[] = [];
  const folderMap = new Map<string, FolderNode>();

  function ensureFolder(relPath: string): FolderNode {
    const fullPath = folderPrefix ? `${folderPrefix}${relPath}` : relPath;
    const existing = folderMap.get(fullPath);
    if (existing) return existing;

    const parts = relPath.split("/");
    const name = parts[parts.length - 1];
    const node: FolderNode = { name, path: fullPath, children: [], notes: [] };
    folderMap.set(fullPath, node);

    if (parts.length > 1) {
      const parentRel = parts.slice(0, -1).join("/");
      const parent = ensureFolder(parentRel);
      if (!parent.children.some((c) => c.path === fullPath)) {
        parent.children.push(node);
      }
    }

    return node;
  }

  // Ensure all known disk folders exist in the tree (even if empty)
  if (knownFolders) {
    for (const folderPath of knownFolders) {
      const rel = folderPrefix && folderPath.startsWith(folderPrefix)
        ? folderPath.slice(folderPrefix.length)
        : folderPath;
      if (rel) {
        ensureFolder(rel);
      }
    }
  }

  for (const note of notes) {
    const rel = note.relPath ?? note.id;
    const lastSlash = rel.lastIndexOf("/");
    if (lastSlash === -1) {
      rootNotes.push(note);
    } else {
      const folderPath = rel.substring(0, lastSlash);
      const folder = ensureFolder(folderPath);
      folder.notes.push(note);
    }
  }

  function sortNode(node: FolderNode) {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.notes.sort((a, b) => compareNotes(a, b, pinnedIds, sortBy, sortDir));
    node.children.forEach(sortNode);
  }

  const topLevelFolders = Array.from(folderMap.values()).filter((f) => {
    const rel = folderPrefix && f.path.startsWith(folderPrefix)
      ? f.path.slice(folderPrefix.length)
      : f.path;
    return !rel.includes("/");
  });
  topLevelFolders.sort((a, b) => a.name.localeCompare(b.name));
  topLevelFolders.forEach(sortNode);

  // Sort root notes
  rootNotes.sort((a, b) => compareNotes(a, b, pinnedIds, sortBy, sortDir));

  return { rootNotes, folders: topLevelFolders };
}

export type TreeItem =
  | { type: "note"; id: string }
  | { type: "folder"; path: string };

/** Build a flat list of visible tree items in DFS order (for keyboard navigation). */
export function getVisibleItems(
  tree: FolderTreeData,
  pinnedIds: Set<string>,
  collapsedFolders: Set<string>,
): TreeItem[] {
  const items: TreeItem[] = [];

  // Pinned root notes first
  for (const note of tree.rootNotes) {
    if (pinnedIds.has(note.id)) {
      items.push({ type: "note", id: note.id });
    }
  }

  // Folders (recursive DFS)
  function walkFolder(folder: FolderNode) {
    items.push({ type: "folder", path: folder.path });
    if (!collapsedFolders.has(folder.path)) {
      for (const child of folder.children) {
        walkFolder(child);
      }
      for (const note of folder.notes) {
        items.push({ type: "note", id: note.id });
      }
    }
  }
  for (const folder of tree.folders) {
    walkFolder(folder);
  }

  // Unpinned root notes
  for (const note of tree.rootNotes) {
    if (!pinnedIds.has(note.id)) {
      items.push({ type: "note", id: note.id });
    }
  }

  return items;
}

export function countNotesInFolder(folder: FolderNode): number {
  let count = folder.notes.length;
  for (const child of folder.children) {
    count += countNotesInFolder(child);
  }
  return count;
}
