import { useCallback, useMemo, useState, useEffect, useRef, memo } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { useDroppable, useDraggable } from "@dnd-kit/core";
import { useNotes } from "../../context/NotesContext";
import {
  buildFolderTree,
  countNotesInFolder,
  getVisibleItems,
  type TreeItem,
} from "../../lib/folderTree";
import { FolderNameDialog } from "./FolderNameDialog";
import { AssignProjectSubmenu } from "./AssignProjectSubmenu";
import { cleanTitle } from "../../lib/utils";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronRightIcon,
  ChevronDownIcon,
  AddNoteIcon,
  FolderPlusIcon,
  PencilIcon,
  TrashIcon,
  NoteIcon,
  PinIcon,
  CopyIcon,
  ArrowUpIcon,
} from "../icons";
import * as notesService from "../../services/notes";
import type {
  FolderNode,
  LinkedFolder,
  NoteMetadata,
  Project,
  Settings,
} from "../../types/note";

const STORAGE_KEY = "scratch:collapsedFolders";

const menuItemClass =
  "px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2 rounded-sm";

const menuSeparatorClass = "h-px bg-border my-1";

function loadCollapsedFolders(): Set<string> {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
}

function saveCollapsedFolders(folders: Set<string>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...folders]));
  } catch {
    // Ignore localStorage errors
  }
}

// Compact file item for folder tree (VS Code / Obsidian style)
interface FileItemProps {
  note: NoteMetadata;
  depth: number;
  isSelected: boolean;
  isMultiSelected: boolean;
  isPinned: boolean;
  onNoteClick: (id: string, event: React.MouseEvent) => void;
  onPin: (id: string) => Promise<void>;
  onUnpin: (id: string) => Promise<void>;
  onDuplicate: (id: string) => Promise<void>;
  onDelete: (id: string) => void;
  onMoveToParent?: (id: string, targetFolder: string) => void;
  focusedItemKey?: string | null;
  projects: Project[];
  currentProjectId: string | null;
  currentGroupId: string | null;
  multiSelectedKeys: Set<string>;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
}

const FileItem = memo(function FileItem({
  note,
  depth,
  isSelected,
  isMultiSelected,
  isPinned,
  onNoteClick,
  onPin,
  onUnpin,
  onDuplicate,
  onDelete,
  onMoveToParent,
  focusedItemKey,
  projects,
  currentProjectId,
  currentGroupId,
  multiSelectedKeys,
  onAssignSelection,
}: FileItemProps) {
  const itemRef = useRef<HTMLDivElement>(null);
  const itemKey = `note:${note.id}`;
  const handleClick = useCallback(
    (e: React.MouseEvent) => onNoteClick(note.id, e),
    [onNoteClick, note.id],
  );

  // The parent folder for this note (preserves folderId:: prefix for secondary linked folders)
  const noteParentFolder = useMemo(() => {
    const colonIdx = note.id.indexOf("::");
    const prefix = colonIdx >= 0 ? note.id.substring(0, colonIdx + 2) : "";
    const rel = colonIdx >= 0 ? note.id.substring(colonIdx + 2) : note.id;
    const lastSlash = rel.lastIndexOf("/");
    return lastSlash > 0 ? `${prefix}${rel.substring(0, lastSlash)}` : prefix;
  }, [note.id]);

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: itemKey,
    data: { type: "note", id: note.id, key: itemKey },
  });

  const targetKeys =
    isMultiSelected && multiSelectedKeys.size > 1
      ? Array.from(multiSelectedKeys)
      : [itemKey];
  const assignLabel =
    targetKeys.length > 1
      ? `Asignar ${targetKeys.length} elementos`
      : "Asignar a proyecto";

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop-note:${note.id}`,
    data: { type: "folder", path: noteParentFolder },
  });

  useEffect(() => {
    if (isSelected) {
      itemRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [isSelected]);

  const handlePin = useCallback(async () => {
    try {
      await (isPinned ? onUnpin(note.id) : onPin(note.id));
    } catch (error) {
      console.error("Failed to pin/unpin note:", error);
    }
  }, [note.id, isPinned, onPin, onUnpin]);

  const handleCopyFilepath = useCallback(async () => {
    try {
      const sep = note.folderPath.includes("\\") ? "\\" : "/";
      const rel = note.relPath.replace(/\//g, sep);
      await invoke("copy_to_clipboard", {
        text: `${note.folderPath}${sep}${rel}.md`,
      });
    } catch (error) {
      console.error("Failed to copy filepath:", error);
    }
  }, [note.folderPath, note.relPath]);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={(el) => {
            setDragRef(el);
            setDropRef(el);
            (itemRef as React.MutableRefObject<HTMLDivElement | null>).current =
              el;
          }}
          {...attributes}
          {...listeners}
          className={`flex items-center gap-1.5 py-1.5 cursor-pointer rounded-md select-none transition-colors ${
            isDragging
              ? "opacity-40"
              : isOver
                ? "bg-accent/10 ring-1 ring-accent"
                : isMultiSelected && multiSelectedKeys.size > 1
                  ? "bg-accent/15 ring-1 ring-accent/40"
                  : isSelected &&
                      (!focusedItemKey || focusedItemKey === `note:${note.id}`)
                    ? "bg-bg-muted group-focus/notelist:ring-1 group-focus/notelist:ring-text-muted"
                    : isMultiSelected
                      ? "bg-bg-muted"
                      : "hover:bg-bg-muted"
          }`}
          style={{ paddingLeft: `${depth * 12 + 8}px`, paddingRight: "8px" }}
          onClick={handleClick}
          role="button"
          tabIndex={-1}
        >
          {isPinned ? (
            <PinIcon className="w-4 h-4 stroke-[1.6] fill-current text-text-muted shrink-0" />
          ) : (
            <NoteIcon className="w-4 h-4 stroke-[1.6] opacity-50 shrink-0" />
          )}
          <span className="text-sm text-text truncate">
            {cleanTitle(note.title)}
          </span>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
          {projects.length > 0 && (
            <>
              <AssignProjectSubmenu
                label={assignLabel}
                projects={projects}
                currentProjectId={currentProjectId}
                currentGroupId={currentGroupId}
                onAssign={(pid, gid) => void onAssignSelection(targetKeys, pid, gid)}
              />
              <ContextMenu.Separator className={menuSeparatorClass} />
            </>
          )}
          <ContextMenu.Item className={menuItemClass} onSelect={handlePin}>
            <PinIcon className="w-4 h-4 stroke-[1.6]" />
            {isPinned ? "Unpin" : "Pin"}
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() =>
              void onDuplicate(note.id).catch((err) =>
                toast.error(`Failed to duplicate: ${err?.message || err}`),
              )
            }
          >
            <CopyIcon className="w-4 h-4 stroke-[1.6]" />
            Duplicate
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={handleCopyFilepath}
          >
            <CopyIcon className="w-4 h-4 stroke-[1.6]" />
            Copy Filepath
          </ContextMenu.Item>
          {noteParentFolder && onMoveToParent && (
            <>
              <ContextMenu.Separator className={menuSeparatorClass} />
              <ContextMenu.Item
                className={menuItemClass}
                onSelect={() => {
                  const parentOfParent = noteParentFolder.includes("/")
                    ? noteParentFolder.substring(
                        0,
                        noteParentFolder.lastIndexOf("/"),
                      )
                    : "";
                  void Promise.resolve(
                    onMoveToParent(note.id, parentOfParent),
                  ).catch((err) =>
                    toast.error(`Failed to move: ${err?.message || err}`),
                  );
                }}
              >
                <ArrowUpIcon className="w-4 h-4 stroke-[1.6]" />
                Move to Parent Folder
              </ContextMenu.Item>
            </>
          )}
          <ContextMenu.Separator className={menuSeparatorClass} />
          <ContextMenu.Item
            className={
              menuItemClass +
              " text-red-500 hover:text-red-500 focus:text-red-500"
            }
            onSelect={() => onDelete(note.id)}
          >
            <TrashIcon className="w-4 h-4 stroke-[1.6]" />
            Delete
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});

interface FolderItemProps {
  folder: FolderNode;
  depth: number;
  collapsedFolders: Set<string>;
  onToggleCollapse: (path: string) => void;
  selectedNoteId: string | null;
  pinnedIds: Set<string>;
  multiSelectedKeys: Set<string>;
  onToggleSelectKey: (key: string) => void;
  onNoteClick: (id: string, event: React.MouseEvent) => void;
  focusedItemKey: string | null;
  onCreateNoteHere: (path: string) => void;
  onNewSubfolder: (parentPath: string) => void;
  onRenameFolder: (path: string, currentName: string) => void;
  onDeleteFolder: (path: string) => void;
  onPinNote: (id: string) => Promise<void>;
  onUnpinNote: (id: string) => Promise<void>;
  onDuplicateNote: (id: string) => Promise<void>;
  onDeleteNote: (id: string) => void;
  onMoveNoteToParent: (id: string, targetFolder: string) => void;
  onMoveFolderToParent: (path: string, targetParent: string) => void;
  projects: Project[];
  noteProjectMap: Map<string, { projectId: string; groupId: string | null }>;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
}

const FolderItemComponent = memo(function FolderItem({
  folder,
  depth,
  collapsedFolders,
  onToggleCollapse,
  selectedNoteId,
  pinnedIds,
  multiSelectedKeys,
  onToggleSelectKey,
  onNoteClick,
  focusedItemKey,
  onCreateNoteHere,
  onNewSubfolder,
  onRenameFolder,
  onDeleteFolder,
  onPinNote,
  onUnpinNote,
  onDuplicateNote,
  onDeleteNote,
  onMoveNoteToParent,
  onMoveFolderToParent,
  projects,
  noteProjectMap,
  onAssignSelection,
}: FolderItemProps) {
  const isCollapsed = collapsedFolders.has(folder.path);
  const noteCount = countNotesInFolder(folder);
  const isEmpty = noteCount === 0 && folder.children.length === 0;
  const folderKey = `folder:${folder.path}`;
  const isFocused = focusedItemKey === folderKey;
  const isMultiSelected = multiSelectedKeys.has(folderKey);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        onToggleSelectKey(folderKey);
      } else {
        onToggleCollapse(folder.path);
      }
    },
    [onToggleCollapse, onToggleSelectKey, folder.path, folderKey],
  );

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: folderKey,
    data: { type: "folder", path: folder.path, key: folderKey },
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop-folder:${folder.path}`,
    data: { type: "folder", path: folder.path },
  });

  const targetKeys =
    isMultiSelected && multiSelectedKeys.size > 1
      ? Array.from(multiSelectedKeys)
      : [folderKey];
  const assignLabel =
    targetKeys.length > 1
      ? `Asignar ${targetKeys.length} elementos`
      : "Asociar carpeta a proyecto";

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={setDragRef}
          {...attributes}
          {...listeners}
          className={isDragging ? "opacity-40" : ""}
        >
          <div
            ref={setDropRef}
            className={`flex items-center gap-1.5 py-1.5 cursor-pointer rounded-md select-none transition-colors ${
              isOver
                ? "bg-accent/10 ring-1 ring-accent"
                : isMultiSelected
                  ? "bg-accent/15 ring-1 ring-accent/40"
                  : isFocused
                    ? "bg-bg-muted/50 ring-1 ring-text-muted/30"
                    : "hover:bg-bg-muted"
            }`}
            style={{ paddingLeft: `${depth * 12 + 8}px`, paddingRight: "8px" }}
            onClick={handleClick}
            role="button"
            tabIndex={-1}
          >
            {isCollapsed ? (
              <ChevronRightIcon className="w-4 h-4 stroke-[1.6] text-text-muted/60 shrink-0" />
            ) : (
              <ChevronDownIcon className="w-4 h-4 stroke-[1.6] text-text-muted/60 shrink-0" />
            )}
            <span className="text-sm text-text-muted truncate">
              {folder.name}
            </span>
          </div>

          {!isCollapsed && (
            <div className="flex flex-col gap-0.5">
              {folder.children.map((child) => (
                <FolderItemComponent
                  key={child.path}
                  folder={child}
                  depth={depth + 1}
                  collapsedFolders={collapsedFolders}
                  onToggleCollapse={onToggleCollapse}
                  selectedNoteId={selectedNoteId}
                  focusedItemKey={focusedItemKey}
                  pinnedIds={pinnedIds}
                  multiSelectedKeys={multiSelectedKeys}
                  onToggleSelectKey={onToggleSelectKey}
                  onNoteClick={onNoteClick}
                  onCreateNoteHere={onCreateNoteHere}
                  onNewSubfolder={onNewSubfolder}
                  onRenameFolder={onRenameFolder}
                  onDeleteFolder={onDeleteFolder}
                  onPinNote={onPinNote}
                  onUnpinNote={onUnpinNote}
                  onDuplicateNote={onDuplicateNote}
                  onDeleteNote={onDeleteNote}
                  onMoveNoteToParent={onMoveNoteToParent}
                  onMoveFolderToParent={onMoveFolderToParent}
                  projects={projects}
                  noteProjectMap={noteProjectMap}
                  onAssignSelection={onAssignSelection}
                />
              ))}
              {folder.notes.map((note) => {
                const projInfo = noteProjectMap.get(note.id);
                return (
                  <FileItem
                    key={note.id}
                    note={note}
                    depth={depth + 1}
                    isSelected={selectedNoteId === note.id}
                    isMultiSelected={multiSelectedKeys.has(`note:${note.id}`)}
                    isPinned={pinnedIds.has(note.id)}
                    onNoteClick={onNoteClick}
                    onPin={onPinNote}
                    onUnpin={onUnpinNote}
                    onDuplicate={onDuplicateNote}
                    onDelete={onDeleteNote}
                    onMoveToParent={onMoveNoteToParent}
                    focusedItemKey={focusedItemKey}
                    projects={projects}
                    currentProjectId={projInfo?.projectId ?? null}
                    currentGroupId={projInfo?.groupId ?? null}
                    multiSelectedKeys={multiSelectedKeys}
                    onAssignSelection={onAssignSelection}
                  />
                );
              })}
              {isEmpty && (
                <div
                  className="text-sm text-text-muted/50 py-1 select-none"
                  style={{ paddingLeft: `${(depth + 1) * 12 + 24}px` }}
                >
                  Empty
                </div>
              )}
            </div>
          )}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
          {projects.length > 0 && (
            <>
              <AssignProjectSubmenu
                label={assignLabel}
                projects={projects}
                onAssign={(pid, gid) => void onAssignSelection(targetKeys, pid, gid)}
              />
              <ContextMenu.Separator className={menuSeparatorClass} />
            </>
          )}
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => onCreateNoteHere(folder.path)}
          >
            <AddNoteIcon className="w-4 h-4 stroke-[1.6]" />
            New Note
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => onNewSubfolder(folder.path)}
          >
            <FolderPlusIcon className="w-4 h-4 stroke-[1.6]" />
            New Subfolder
          </ContextMenu.Item>
          <ContextMenu.Separator className={menuSeparatorClass} />
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => {
              const parts = folder.path.split("/");
              onRenameFolder(folder.path, parts[parts.length - 1]);
            }}
          >
            <PencilIcon className="w-4 h-4 stroke-[1.6]" />
            Rename
          </ContextMenu.Item>
          {folder.path.includes("/") && (
            <>
              <ContextMenu.Separator className={menuSeparatorClass} />
              <ContextMenu.Item
                className={menuItemClass}
                onSelect={() => {
                  const parentOfParent = folder.path.includes("/")
                    ? folder.path.substring(0, folder.path.lastIndexOf("/"))
                    : "";
                  const grandparent = parentOfParent.includes("/")
                    ? parentOfParent.substring(
                        0,
                        parentOfParent.lastIndexOf("/"),
                      )
                    : "";
                  void Promise.resolve(
                    onMoveFolderToParent(folder.path, grandparent),
                  ).catch((err) =>
                    toast.error(`Failed to move: ${err?.message || err}`),
                  );
                }}
              >
                <ArrowUpIcon className="w-4 h-4 stroke-[1.6]" />
                Move to Parent Folder
              </ContextMenu.Item>
            </>
          )}
          <ContextMenu.Separator className={menuSeparatorClass} />
          <ContextMenu.Item
            className={
              menuItemClass +
              " text-red-500 hover:text-red-500 focus:text-red-500"
            }
            onSelect={() => onDeleteFolder(folder.path)}
          >
            <TrashIcon className="w-4 h-4 stroke-[1.6]" />
            Delete Folder
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});

interface LinkedFolderHeaderProps {
  linkedFolder: LinkedFolder;
  rootTarget: string;
  noteCount: number;
  collapsed: boolean;
  canUnlink: boolean;
  projects: Project[];
  multiSelectedKeys: Set<string>;
  onToggleSelectKey: (key: string) => void;
  onToggle: () => void;
  onCreateNoteHere: (target: string) => void;
  onNewSubfolder: (parent: string) => void;
  onUnlink: (folderId: string) => void;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
}

function LinkedFolderHeader({
  linkedFolder,
  rootTarget,
  noteCount,
  collapsed,
  canUnlink,
  projects,
  multiSelectedKeys,
  onToggleSelectKey,
  onToggle,
  onCreateNoteHere,
  onNewSubfolder,
  onUnlink,
  onAssignSelection,
}: LinkedFolderHeaderProps) {
  const linkedKey = `linked:${linkedFolder.id}`;
  const isMultiSelected = multiSelectedKeys.has(linkedKey);

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: linkedKey,
    data: {
      type: "linked",
      folderId: linkedFolder.id,
      path: linkedFolder.path,
      key: linkedKey,
    },
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop-linked:${linkedFolder.id}`,
    data: { type: "folder", path: rootTarget },
  });

  const targetKeys =
    isMultiSelected && multiSelectedKeys.size > 1
      ? Array.from(multiSelectedKeys)
      : [linkedKey];
  const assignLabel =
    targetKeys.length > 1
      ? `Asignar ${targetKeys.length} elementos`
      : "Asociar carpeta a proyecto";

  const handleOpenInExplorer = useCallback(() => {
    invoke("open_in_file_manager", { path: linkedFolder.path }).catch((err) =>
      toast.error(`No se pudo abrir la carpeta: ${err}`),
    );
  }, [linkedFolder.path]);

  const handleClick = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      onToggleSelectKey(linkedKey);
    } else {
      onToggle();
    }
  };

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={(el) => {
            setDragRef(el);
            setDropRef(el);
          }}
          {...attributes}
          {...listeners}
          onClick={handleClick}
          title={linkedFolder.path}
          role="button"
          tabIndex={-1}
          className={`flex items-center gap-1.5 py-1.5 px-2 mt-1 first:mt-0 cursor-pointer rounded-md select-none transition-colors ${
            isDragging
              ? "opacity-40"
              : isOver
                ? "bg-accent/15 ring-1 ring-accent"
                : isMultiSelected
                  ? "bg-accent/15 ring-1 ring-accent/40"
                  : "hover:bg-bg-muted"
          }`}
        >
          {collapsed ? (
            <ChevronRightIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted/60 shrink-0" />
          ) : (
            <ChevronDownIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted/60 shrink-0" />
          )}
          <span className="text-xs font-medium text-text-muted truncate flex-1">
            {linkedFolder.path}
          </span>
          <span className="text-[10px] text-text-muted/70 px-1.5 py-0.5 rounded bg-bg-muted shrink-0">
            {noteCount}
          </span>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
          {projects.length > 0 && (
            <>
              <AssignProjectSubmenu
                label={assignLabel}
                projects={projects}
                onAssign={(pid, gid) => void onAssignSelection(targetKeys, pid, gid)}
              />
              <ContextMenu.Separator className={menuSeparatorClass} />
            </>
          )}
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => onCreateNoteHere(rootTarget)}
          >
            <AddNoteIcon className="w-4 h-4 stroke-[1.6]" />
            Nueva nota aquí
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => onNewSubfolder(rootTarget)}
          >
            <FolderPlusIcon className="w-4 h-4 stroke-[1.6]" />
            Nueva subcarpeta
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={handleOpenInExplorer}
          >
            <CopyIcon className="w-4 h-4 stroke-[1.6]" />
            Abrir en Explorador
          </ContextMenu.Item>
          {canUnlink && (
            <>
              <ContextMenu.Separator className={menuSeparatorClass} />
              <ContextMenu.Item
                className={
                  menuItemClass +
                  " text-red-500 hover:text-red-500 focus:text-red-500"
                }
                onSelect={() => onUnlink(linkedFolder.id)}
              >
                <TrashIcon className="w-4 h-4 stroke-[1.6]" />
                Desenlazar carpeta
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

interface FolderTreeViewProps {
  pinnedIds: Set<string>;
  settings: Settings | null;
  multiSelectedKeys: Set<string>;
  setMultiSelectedKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
  lastClickedNoteId: string | null;
  setLastClickedNoteId: React.Dispatch<React.SetStateAction<string | null>>;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
}

export function FolderTreeView({
  pinnedIds,
  settings: _settings,
  multiSelectedKeys,
  setMultiSelectedKeys,
  lastClickedNoteId,
  setLastClickedNoteId,
  onAssignSelection,
}: FolderTreeViewProps) {
  const {
    notes,
    notesFolder,
    linkedFolders,
    projects,
    sidebarSortBy,
    sidebarSortDir,
    selectedNoteId,
    selectNote,
    createNoteInFolder,
    createFolder,
    deleteFolder,
    renameFolder,
    pinNote,
    unpinNote,
    duplicateNote,
    deleteNote,
    moveNote,
    moveFolder,
    unlinkFolder,
  } = useNotes();

  const noteProjectMap = useMemo(() => {
    const map = new Map<string, { projectId: string; groupId: string | null }>();
    for (const p of projects) {
      for (const nid of p.noteIds || []) {
        map.set(nid, { projectId: p.id, groupId: null });
      }
      for (const g of p.groups || []) {
        for (const nid of g.noteIds || []) {
          map.set(nid, { projectId: p.id, groupId: g.id });
        }
      }
    }
    return map;
  }, [projects]);

  const handleToggleSelectKey = useCallback(
    (key: string) => {
      setMultiSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [setMultiSelectedKeys],
  );

  const [collapsedFolders, setCollapsedFolders] =
    useState<Set<string>>(loadCollapsedFolders);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [folderToDelete, setFolderToDelete] = useState<string | null>(null);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [folderToRename, setFolderToRename] = useState<string | null>(null);
  const [renameDefaultValue, setRenameDefaultValue] = useState("");
  const [subfolderDialogOpen, setSubfolderDialogOpen] = useState(false);
  const [subfolderParent, setSubfolderParent] = useState("");
  const [noteDeleteDialogOpen, setNoteDeleteDialogOpen] = useState(false);
  const [noteToDelete, setNoteToDelete] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [knownFolders, setKnownFolders] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  // Load known folders from disk (includes empty folders)
  useEffect(() => {
    notesService
      .listFolders()
      .then(setKnownFolders)
      .catch(() => setKnownFolders([]));
  }, [notes]);

  // Persist collapsed state
  useEffect(() => {
    saveCollapsedFolders(collapsedFolders);
  }, [collapsedFolders]);

  // Build a separate tree for each linked folder
  const linkedFolderTrees = useMemo(() => {
    const foldersList: LinkedFolder[] =
      linkedFolders.length > 0
        ? linkedFolders
        : notesFolder
          ? [{ id: "__primary__", name: notesFolder.split(/[\\/]/).pop() || "Notes", path: notesFolder }]
          : [];

    const primaryPathLower = (notesFolder || "").toLowerCase();

    return foldersList.map((lf) => {
      const isPrimary =
        lf.id === "__primary__" ||
        (primaryPathLower !== "" && lf.path.toLowerCase() === primaryPathLower);
      const prefix = isPrimary ? "" : `${lf.id}::`;
      const folderNotes = notes.filter((n) =>
        isPrimary ? !n.id.includes("::") : n.folderId === lf.id,
      );
      const folderKnown = knownFolders.filter((kf) =>
        isPrimary ? !kf.includes("::") : kf.startsWith(prefix),
      );
      const subTree = buildFolderTree(
        folderNotes,
        pinnedIds,
        folderKnown,
        prefix,
        sidebarSortBy,
        sidebarSortDir,
      );
      return {
        linkedFolder: lf,
        isPrimary,
        rootTarget: prefix,
        noteCount: folderNotes.length,
        tree: subTree,
      };
    });
  }, [
    linkedFolders,
    notesFolder,
    notes,
    pinnedIds,
    knownFolders,
    sidebarSortBy,
    sidebarSortDir,
  ]);

  // Combined tree for keyboard navigation
  const tree = useMemo(
    () =>
      buildFolderTree(
        notes,
        pinnedIds,
        knownFolders,
        "",
        sidebarSortBy,
        sidebarSortDir,
      ),
    [notes, pinnedIds, knownFolders, sidebarSortBy, sidebarSortDir],
  );

  const handleUnlinkFolder = useCallback(
    async (folderId: string) => {
      try {
        await unlinkFolder(folderId);
        toast.success("Carpeta desenlazada");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "No se pudo desenlazar");
      }
    },
    [unlinkFolder],
  );

  const handleToggleCollapse = useCallback((path: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  // Expand a folder and all its ancestors
  const expandFolder = useCallback((folderPath: string) => {
    if (!folderPath) return;
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      // Expand this folder and every ancestor
      const parts = folderPath.split("/");
      for (let i = 1; i <= parts.length; i++) {
        next.delete(parts.slice(0, i).join("/"));
      }
      return next;
    });
  }, []);

  // Listen for expand-folder events (from drag-drop in Sidebar, or search navigation)
  useEffect(() => {
    const handler = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      if (path) expandFolder(path);
    };
    window.addEventListener("expand-folder", handler);
    return () => window.removeEventListener("expand-folder", handler);
  }, [expandFolder]);

  const handleNewSubfolder = useCallback((parentPath: string) => {
    setSubfolderParent(parentPath);
    setSubfolderDialogOpen(true);
  }, []);

  const handleRenameFolder = useCallback(
    (path: string, currentName: string) => {
      setFolderToRename(path);
      setRenameDefaultValue(currentName);
      setRenameDialogOpen(true);
    },
    [],
  );

  const handleDeleteFolder = useCallback((path: string) => {
    setFolderToDelete(path);
    setDeleteDialogOpen(true);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (folderToDelete && !isDeleting) {
      setIsDeleting(true);
      try {
        await deleteFolder(folderToDelete);
        setFolderToDelete(null);
        setDeleteDialogOpen(false);
      } catch (error) {
        console.error("Failed to delete folder:", error);
        toast.error("Failed to delete folder");
      } finally {
        setIsDeleting(false);
      }
    }
  }, [folderToDelete, deleteFolder, isDeleting]);

  const openDeleteNoteDialog = useCallback((noteId: string) => {
    setNoteToDelete(noteId);
    setNoteDeleteDialogOpen(true);
  }, []);

  const handleNoteDeleteConfirm = useCallback(async () => {
    if (noteToDelete && !isDeleting) {
      setIsDeleting(true);
      try {
        await deleteNote(noteToDelete);
        setNoteToDelete(null);
        setNoteDeleteDialogOpen(false);
      } catch (error) {
        console.error("Failed to delete note:", error);
        toast.error("Failed to delete note");
      } finally {
        setIsDeleting(false);
      }
    }
  }, [noteToDelete, deleteNote, isDeleting]);

  const handleRenameConfirm = useCallback(
    async (newName: string) => {
      if (folderToRename) {
        try {
          await renameFolder(folderToRename, newName);
          setFolderToRename(null);
          setRenameDialogOpen(false);
        } catch (error) {
          console.error("Failed to rename folder:", error);
          toast.error("Failed to rename folder");
        }
      }
    },
    [folderToRename, renameFolder],
  );

  const handleSubfolderConfirm = useCallback(
    async (name: string) => {
      try {
        await createFolder(subfolderParent, name);
        expandFolder(subfolderParent);
        setSubfolderDialogOpen(false);
      } catch (error) {
        console.error("Failed to create subfolder:", error);
        toast.error("Failed to create subfolder");
      }
    },
    [subfolderParent, createFolder, expandFolder],
  );

  // Flat list of visible items for keyboard navigation
  const visibleItems = useMemo(
    () => getVisibleItems(tree, pinnedIds, collapsedFolders),
    [tree, pinnedIds, collapsedFolders],
  );

  // Visible note IDs in order (for Shift+Click range computation)
  const visibleNoteIds = useMemo(
    () =>
      visibleItems
        .filter(
          (item): item is { type: "note"; id: string } => item.type === "note",
        )
        .map((item) => item.id),
    [visibleItems],
  );

  const handleNoteClick = useCallback(
    (noteId: string, event: React.MouseEvent) => {
      const isMeta = event.metaKey || event.ctrlKey;
      const isShift = event.shiftKey;
      const key = `note:${noteId}`;

      if (isShift) {
        // Range select from anchor to target
        const anchor = lastClickedNoteId ?? selectedNoteId;
        if (anchor) {
          let anchorIdx = visibleNoteIds.indexOf(anchor);
          if (anchorIdx === -1 && selectedNoteId) {
            anchorIdx = visibleNoteIds.indexOf(selectedNoteId);
          }
          const targetIdx = visibleNoteIds.indexOf(noteId);
          if (anchorIdx !== -1 && targetIdx !== -1) {
            const start = Math.min(anchorIdx, targetIdx);
            const end = Math.max(anchorIdx, targetIdx);
            const range = new Set(
              visibleNoteIds.slice(start, end + 1).map((id) => `note:${id}`),
            );
            if (selectedNoteId) range.add(`note:${selectedNoteId}`);
            setMultiSelectedKeys(range);
          }
        }
      } else if (isMeta) {
        setMultiSelectedKeys((prev) => {
          const next = new Set(prev);
          if (selectedNoteId && next.size === 0) {
            next.add(`note:${selectedNoteId}`);
          }
          if (next.has(key)) {
            next.delete(key);
          } else {
            next.add(key);
          }
          return next;
        });
        setLastClickedNoteId(noteId);
      } else {
        setMultiSelectedKeys(new Set([key]));
        setLastClickedNoteId(noteId);
        selectNote(noteId);
      }
    },
    [
      lastClickedNoteId,
      visibleNoteIds,
      selectedNoteId,
      setMultiSelectedKeys,
      setLastClickedNoteId,
      selectNote,
    ],
  );

  // Track which item is focused for keyboard nav (separate from note selection)
  const [focusedItemKey, setFocusedItemKey] = useState<string | null>(null);

  // Sync focused item when note selection changes
  useEffect(() => {
    if (selectedNoteId) {
      setFocusedItemKey(`note:${selectedNoteId}`);
    }
  }, [selectedNoteId]);

  const itemKey = (item: TreeItem) =>
    item.type === "note" ? `note:${item.id}` : `folder:${item.path}`;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (
        e.key !== "ArrowDown" &&
        e.key !== "ArrowUp" &&
        e.key !== "Enter" &&
        e.key !== "Escape"
      ) {
        return;
      }

      if (e.key === "Escape") {
        if (multiSelectedKeys.size > 1) {
          setMultiSelectedKeys(new Set());
          setLastClickedNoteId(null);
        } else {
          containerRef.current?.blur();
        }
        return;
      }

      if (visibleItems.length === 0) return;
      e.preventDefault();
      e.stopPropagation();

      const currentIndex = visibleItems.findIndex(
        (item) => itemKey(item) === focusedItemKey,
      );

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        let newIndex: number;
        if (e.key === "ArrowDown") {
          newIndex =
            currentIndex < visibleItems.length - 1 ? currentIndex + 1 : 0;
        } else {
          newIndex =
            currentIndex > 0 ? currentIndex - 1 : visibleItems.length - 1;
        }
        const item = visibleItems[newIndex];
        setFocusedItemKey(itemKey(item));
        if (item.type === "note") {
          selectNote(item.id);
        }
      } else if (e.key === "Enter") {
        if (currentIndex < 0) return;
        const item = visibleItems[currentIndex];
        if (item.type === "folder") {
          handleToggleCollapse(item.path);
        } else {
          // Focus the editor
          const editor = document.querySelector(".ProseMirror") as HTMLElement;
          if (editor) editor.focus();
        }
      }
    },
    [
      visibleItems,
      focusedItemKey,
      selectNote,
      handleToggleCollapse,
      multiSelectedKeys,
      setMultiSelectedKeys,
      setLastClickedNoteId,
    ],
  );

  // Listen for focus requests
  useEffect(() => {
    const handleFocus = () => {
      containerRef.current?.focus();
      // If nothing focused yet, focus the selected note or first item
      if (!focusedItemKey && visibleItems.length > 0) {
        const selected = visibleItems.find(
          (item) => item.type === "note" && item.id === selectedNoteId,
        );
        setFocusedItemKey(
          selected ? itemKey(selected) : itemKey(visibleItems[0]),
        );
      }
    };
    window.addEventListener("focus-note-list", handleFocus);
    return () => window.removeEventListener("focus-note-list", handleFocus);
  }, [focusedItemKey, visibleItems, selectedNoteId]);

  // Always show root linked folder headers with full path
  const showRootHeaders = linkedFolderTrees.length > 0;

  return (
    <>
      <div
        ref={containerRef}
        tabIndex={0}
        data-note-list
        data-folder-tree
        className="group/notelist flex flex-col gap-0.5 p-1.5 outline-none"
        onKeyDown={handleKeyDown}
      >
        {linkedFolderTrees.map(({ linkedFolder, rootTarget, noteCount, tree: subTree }) => {
          const sectionKey = `__root__:${linkedFolder.id}`;
          const isSectionCollapsed = collapsedFolders.has(sectionKey);
          const pinnedRoot = subTree.rootNotes.filter((n) => pinnedIds.has(n.id));
          const unpinnedRoot = subTree.rootNotes.filter((n) => !pinnedIds.has(n.id));
          const baseDepth = showRootHeaders ? 1 : 0;

          return (
            <div key={linkedFolder.id} className="flex flex-col gap-0.5">
              {showRootHeaders && (
                <LinkedFolderHeader
                  linkedFolder={linkedFolder}
                  rootTarget={rootTarget}
                  noteCount={noteCount}
                  collapsed={isSectionCollapsed}
                  canUnlink={linkedFolderTrees.length > 1}
                  projects={projects}
                  multiSelectedKeys={multiSelectedKeys}
                  onToggleSelectKey={handleToggleSelectKey}
                  onToggle={() => handleToggleCollapse(sectionKey)}
                  onCreateNoteHere={createNoteInFolder}
                  onNewSubfolder={handleNewSubfolder}
                  onUnlink={handleUnlinkFolder}
                  onAssignSelection={onAssignSelection}
                />
              )}

              {(!showRootHeaders || !isSectionCollapsed) && (
                <>
                  {pinnedRoot.map((note) => {
                    const projInfo = noteProjectMap.get(note.id);
                    return (
                      <FileItem
                        key={note.id}
                        note={note}
                        depth={baseDepth}
                        isSelected={selectedNoteId === note.id}
                        isMultiSelected={multiSelectedKeys.has(`note:${note.id}`)}
                        isPinned={true}
                        onNoteClick={handleNoteClick}
                        onPin={pinNote}
                        onUnpin={unpinNote}
                        onDuplicate={duplicateNote}
                        onDelete={openDeleteNoteDialog}
                        focusedItemKey={focusedItemKey}
                        projects={projects}
                        currentProjectId={projInfo?.projectId ?? null}
                        currentGroupId={projInfo?.groupId ?? null}
                        multiSelectedKeys={multiSelectedKeys}
                        onAssignSelection={onAssignSelection}
                      />
                    );
                  })}

                  {subTree.folders.map((folder) => (
                    <FolderItemComponent
                      key={folder.path}
                      folder={folder}
                      depth={baseDepth}
                      collapsedFolders={collapsedFolders}
                      onToggleCollapse={handleToggleCollapse}
                      selectedNoteId={selectedNoteId}
                      focusedItemKey={focusedItemKey}
                      pinnedIds={pinnedIds}
                      multiSelectedKeys={multiSelectedKeys}
                      onToggleSelectKey={handleToggleSelectKey}
                      onNoteClick={handleNoteClick}
                      onCreateNoteHere={createNoteInFolder}
                      onNewSubfolder={handleNewSubfolder}
                      onRenameFolder={handleRenameFolder}
                      onDeleteFolder={handleDeleteFolder}
                      onPinNote={pinNote}
                      onUnpinNote={unpinNote}
                      onDuplicateNote={duplicateNote}
                      onDeleteNote={openDeleteNoteDialog}
                      onMoveNoteToParent={moveNote}
                      onMoveFolderToParent={moveFolder}
                      projects={projects}
                      noteProjectMap={noteProjectMap}
                      onAssignSelection={onAssignSelection}
                    />
                  ))}

                  {unpinnedRoot.map((note) => {
                    const projInfo = noteProjectMap.get(note.id);
                    return (
                      <FileItem
                        key={note.id}
                        note={note}
                        depth={baseDepth}
                        isSelected={selectedNoteId === note.id}
                        isMultiSelected={multiSelectedKeys.has(`note:${note.id}`)}
                        isPinned={false}
                        onNoteClick={handleNoteClick}
                        onPin={pinNote}
                        onUnpin={unpinNote}
                        onDuplicate={duplicateNote}
                        onDelete={openDeleteNoteDialog}
                        focusedItemKey={focusedItemKey}
                        projects={projects}
                        currentProjectId={projInfo?.projectId ?? null}
                        currentGroupId={projInfo?.groupId ?? null}
                        multiSelectedKeys={multiSelectedKeys}
                        onAssignSelection={onAssignSelection}
                      />
                    );
                  })}

                  {showRootHeaders && noteCount === 0 && subTree.folders.length === 0 && (
                    <div className="text-xs text-text-muted/50 py-1 pl-6 select-none">
                      Carpeta vacía
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Delete folder confirmation dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete folder?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the folder and all notes inside it.
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isDeleting}
              onClick={(e) => {
                e.preventDefault();
                handleDeleteConfirm();
              }}
            >
              {isDeleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rename folder dialog */}
      <FolderNameDialog
        open={renameDialogOpen}
        onOpenChange={setRenameDialogOpen}
        onConfirm={handleRenameConfirm}
        title="Rename Folder"
        description="Enter a new name for the folder"
        confirmLabel="Rename"
        defaultValue={renameDefaultValue}
      />

      {/* New subfolder dialog */}
      <FolderNameDialog
        open={subfolderDialogOpen}
        onOpenChange={setSubfolderDialogOpen}
        onConfirm={handleSubfolderConfirm}
        title="Create new subfolder"
        description="Enter a name for your new subfolder"
        confirmLabel="Create"
      />

      {/* Delete note confirmation dialog */}
      <AlertDialog
        open={noteDeleteDialogOpen}
        onOpenChange={setNoteDeleteDialogOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete note?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the note and all its content. This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isDeleting}
              onClick={(e) => {
                e.preventDefault();
                handleNoteDeleteConfirm();
              }}
            >
              {isDeleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
