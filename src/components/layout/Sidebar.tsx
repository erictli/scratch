import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useNotes } from "../../context/NotesContext";
import { NoteList } from "../notes/NoteList";
import { Footer } from "./Footer";
import { IconButton, Input } from "../ui";
import {
  PlusIcon,
  XIcon,
  SearchIcon,
  SearchOffIcon,
  AddNoteIcon,
  FolderPlusIcon,
  NoteIcon,
  ArrowUpDownIcon,
  ListMenuIcon,
} from "../icons";
import { mod, shift, isMac, isWindows } from "../../lib/platform";
import * as notesService from "../../services/notes";
import { FolderNameDialog } from "../notes/FolderNameDialog";

interface SidebarProps {
  onOpenSettings?: () => void;
}

export function Sidebar({ onOpenSettings }: SidebarProps) {
  const {
    createNote,
    createFolder,
    notes,
    projects,
    sidebarGroupBy,
    sidebarSortBy,
    sidebarSortDir,
    setSidebarGroupBy,
    setSidebarSort,
    linkFolder,
    openFileInWorkspace,
    createProject,
    assignNotesToProject,
    assignFolderToProject,
    moveGroupToProject,
    mergeGroupIntoGroup,
    search,
    searchQuery,
    clearSearch,
    selectedNoteId,
    moveNote,
    moveFolder,
  } = useNotes();
  const [searchOpen, setSearchOpen] = useState(false);
  const [inputValue, setInputValue] = useState(searchQuery);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderDialogParent, setFolderDialogParent] = useState("");
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [foldersEnabled, setFoldersEnabled] = useState(true);
  const [dragLabel, setDragLabel] = useState<string | null>(null);
  const [dragCount, setDragCount] = useState(1);
  // Unified multi-selection keys: "note:<id>", "folder:<path>", "linked:<folderId>", "group:<projId>::<grpId>"
  const [multiSelectedKeys, setMultiSelectedKeys] = useState<Set<string>>(new Set());
  const [lastClickedNoteId, setLastClickedNoteId] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const multiSelectedRef = useRef(multiSelectedKeys) as RefObject<Set<string>>;
  multiSelectedRef.current = multiSelectedKeys;

  const assignSelectionToTarget = useCallback(
    async (
      keys: string[],
      targetProjectId: string | null,
      targetGroupId: string | null = null,
    ) => {
      const noteIds: string[] = [];
      const folderTargets: string[] = [];
      const groupEntries: Array<{ projectId: string; groupId: string }> = [];

      for (const k of keys) {
        if (k.startsWith("note:")) {
          noteIds.push(k.slice(5));
        } else if (k.startsWith("folder:")) {
          folderTargets.push(k.slice(7));
        } else if (k.startsWith("linked:")) {
          folderTargets.push(`__linked__:${k.slice(7)}`);
        } else if (k.startsWith("group:")) {
          const rest = k.slice(6);
          const sep = rest.indexOf("::");
          if (sep > 0) {
            groupEntries.push({
              projectId: rest.slice(0, sep),
              groupId: rest.slice(sep + 2),
            });
          }
        }
      }

      if (noteIds.length > 0) {
        await assignNotesToProject(noteIds, targetProjectId, targetGroupId);
      }

      for (const ft of folderTargets) {
        await assignFolderToProject(ft, targetProjectId, targetGroupId);
      }

      for (const grp of groupEntries) {
        if (targetProjectId && targetGroupId) {
          await mergeGroupIntoGroup(
            grp.projectId,
            grp.groupId,
            targetProjectId,
            targetGroupId,
          );
        } else if (targetProjectId) {
          await moveGroupToProject(grp.projectId, grp.groupId, targetProjectId);
        } else {
          // Moving group to "Sin proyecto" unassigns all its notes
          const srcProj = projects.find((p) => p.id === grp.projectId);
          const srcGrp = srcProj?.groups.find((g) => g.id === grp.groupId);
          if (srcGrp && srcGrp.noteIds.length > 0) {
            await assignNotesToProject(srcGrp.noteIds, null, null);
          }
        }
      }

      setMultiSelectedKeys(new Set());
    },
    [
      assignNotesToProject,
      assignFolderToProject,
      moveGroupToProject,
      mergeGroupIntoGroup,
      projects,
    ],
  );

  // dnd-kit
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current;
    if (!data) return;

    let key = data.key as string | undefined;
    let label = "";

    if (data.type === "note") {
      const noteId = data.id as string;
      key = key || `note:${noteId}`;
      label = noteId.includes("/")
        ? noteId.substring(noteId.lastIndexOf("/") + 1)
        : noteId;
    } else if (data.type === "folder") {
      const path = data.path as string;
      key = key || `folder:${path}`;
      label = path.includes("/")
        ? path.substring(path.lastIndexOf("/") + 1)
        : path;
    } else if (data.type === "linked") {
      const fid = data.folderId as string;
      key = key || `linked:${fid}`;
      label = (data.path as string) || fid;
    } else if (data.type === "group") {
      key = key || `group:${data.projectId}::${data.groupId}`;
      label = (data.name as string) || "Grupo";
    }

    setDragLabel(label);

    const selected = multiSelectedRef.current!;
    if (key && selected.has(key) && selected.size > 1) {
      setDragCount(selected.size);
    } else if (key) {
      setMultiSelectedKeys(new Set([key]));
      setDragCount(1);
    }
  }, []);

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setDragLabel(null);
      setDragCount(1);
      const { active, over } = event;
      if (!over) return;

      const activeData = active.data.current;
      const overData = over.data.current;
      if (!activeData || !overData) return;

      const activeKey =
        (activeData.key as string | undefined) ||
        (activeData.type === "note"
          ? `note:${activeData.id}`
          : activeData.type === "folder"
            ? `folder:${activeData.path}`
            : activeData.type === "linked"
              ? `linked:${activeData.folderId}`
              : activeData.type === "group"
                ? `group:${activeData.projectId}::${activeData.groupId}`
                : "");

      const selected = multiSelectedRef.current!;
      const draggedKeys =
        activeKey && selected.has(activeKey) && selected.size > 1
          ? Array.from(selected)
          : activeKey
            ? [activeKey]
            : [];

      // Dropping onto a Project or a Project Group
      if (overData.type === "project" || overData.type === "group") {
        const targetProjectId = (overData.projectId ?? null) as string | null;
        const targetGroupId =
          overData.type === "group"
            ? ((overData.groupId ?? null) as string | null)
            : null;
        try {
          await assignSelectionToTarget(draggedKeys, targetProjectId, targetGroupId);
        } catch (error) {
          console.error("Failed to assign selection:", error);
          toast.error("No se pudo asignar al proyecto/grupo");
        }
        return;
      }

      const targetFolder = overData.path as string;

      try {
        if (activeData.type === "note") {
          const noteId = activeData.id as string;
          const noteIds = draggedKeys
            .filter((k) => k.startsWith("note:"))
            .map((k) => k.slice(5));

          if (noteIds.length > 1) {
            const toMove = noteIds.filter((id) => {
              const colonIdx = id.indexOf("::");
              const prefix = colonIdx >= 0 ? id.substring(0, colonIdx + 2) : "";
              const rel = colonIdx >= 0 ? id.substring(colonIdx + 2) : id;
              const lastSlash = rel.lastIndexOf("/");
              const parent = lastSlash > 0 ? `${prefix}${rel.substring(0, lastSlash)}` : prefix;
              return parent !== targetFolder;
            });
            if (toMove.length === 0) return;
            let failures = 0;
            for (const id of toMove) {
              try {
                await moveNote(id, targetFolder);
              } catch {
                failures++;
              }
            }
            if (failures > 0) {
              toast.error(`Failed to move ${failures} note(s)`);
            }
            setMultiSelectedKeys(new Set());
          } else {
            const colonIdx = noteId.indexOf("::");
            const prefix = colonIdx >= 0 ? noteId.substring(0, colonIdx + 2) : "";
            const rel = colonIdx >= 0 ? noteId.substring(colonIdx + 2) : noteId;
            const lastSlash = rel.lastIndexOf("/");
            const noteParent = lastSlash > 0 ? `${prefix}${rel.substring(0, lastSlash)}` : prefix;
            if (noteParent === targetFolder) return;
            await moveNote(noteId, targetFolder);
            setMultiSelectedKeys(new Set());
          }
        } else if (activeData.type === "folder") {
          const folderPath = activeData.path as string;
          if (
            targetFolder === folderPath ||
            targetFolder.startsWith(folderPath + "/")
          )
            return;
          const folderParent = folderPath.includes("/")
            ? folderPath.substring(0, folderPath.lastIndexOf("/"))
            : "";
          if (folderParent === targetFolder) return;
          await moveFolder(folderPath, targetFolder);
          setMultiSelectedKeys(new Set());
        }

        // Expand target folder so the moved item is visible
        if (targetFolder) {
          window.dispatchEvent(
            new CustomEvent("expand-folder", { detail: targetFolder }),
          );
        }
      } catch (error) {
        console.error("Failed to move item:", error);
        toast.error("Failed to move item");
      }
    },
    [moveNote, moveFolder, assignSelectionToTarget],
  );

  // Load folders setting
  useEffect(() => {
    notesService.getSettings().then((s) => {
      setFoldersEnabled(s.foldersEnabled === true);
    }).catch((error) => {
      console.error("Failed to load settings:", error);
      setFoldersEnabled(false);
    });
  }, []);

  // Sync input with search query
  useEffect(() => {
    setInputValue(searchQuery);
  }, [searchQuery]);

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setInputValue(value);

      // Debounce search
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }

      debounceRef.current = window.setTimeout(() => {
        search(value);
      }, 220);
    },
    [search],
  );

  const toggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      if (prev) {
        // Closing search — clear query
        setInputValue("");
        clearSearch();
      } else {
        // Opening search — clear multi-selection
        setMultiSelectedKeys(new Set());
      }
      return !prev;
    });
  }, [clearSearch]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setInputValue("");
    clearSearch();
  }, [clearSearch]);

  // Auto-focus search input when opened
  useEffect(() => {
    if (searchOpen) {
      // Small delay to ensure the input is rendered
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [searchOpen]);

  // Global shortcut hook: open and focus sidebar search
  useEffect(() => {
    const handleOpenSidebarSearch = () => {
      setSearchOpen(true);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    };

    window.addEventListener("open-sidebar-search", handleOpenSidebarSearch);
    return () =>
      window.removeEventListener(
        "open-sidebar-search",
        handleOpenSidebarSearch,
      );
  }, []);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (inputValue) {
          // First escape: clear search
          setInputValue("");
          clearSearch();
        } else {
          // Second escape: close search
          closeSearch();
        }
      }
    },
    [inputValue, clearSearch, closeSearch],
  );

  const handleClearSearch = useCallback(() => {
    setInputValue("");
    clearSearch();
  }, [clearSearch]);

  const handleNewFolder = useCallback(() => {
    const lastSlash = selectedNoteId?.lastIndexOf("/") ?? -1;
    setFolderDialogParent(
      lastSlash > 0 ? selectedNoteId!.substring(0, lastSlash) : "",
    );
    setFolderDialogOpen(true);
  }, [selectedNoteId]);

  const handleFolderDialogConfirm = useCallback(
    async (name: string) => {
      try {
        await createFolder(folderDialogParent, name);
        setFolderDialogOpen(false);
      } catch (error) {
        console.error("Failed to create folder:", error);
        toast.error("Failed to create folder");
      }
    },
    [createFolder, folderDialogParent],
  );

  const handleLinkFolder = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Enlazar carpeta de notas",
      });
      if (typeof selected === "string" && selected) {
        const linked = await linkFolder(selected);
        if (linked) {
          toast.success(`Carpeta enlazada: ${linked.name}`);
        }
      }
    } catch (error) {
      console.error("Failed to link folder:", error);
      toast.error("No se pudo enlazar la carpeta");
    }
  }, [linkFolder]);

  const handleAddFile = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: false,
        multiple: false,
        title: "Abrir archivo Markdown",
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      });
      if (typeof selected === "string" && selected) {
        await openFileInWorkspace(selected);
      }
    } catch (error) {
      console.error("Failed to open file:", error);
      toast.error(
        error instanceof Error ? error.message : "No se pudo abrir el archivo",
      );
    }
  }, [openFileInWorkspace]);

  const handleProjectDialogConfirm = useCallback(
    async (name: string) => {
      const colors = [
        "#3b82f6",
        "#10b981",
        "#f59e0b",
        "#ef4444",
        "#8b5cf6",
        "#ec4899",
        "#06b6d4",
      ];
      try {
        await createProject(name, colors[projects.length % colors.length]);
        setProjectDialogOpen(false);
        toast.success(`Proyecto "${name}" creado`);
      } catch (error) {
        console.error("Failed to create project:", error);
        toast.error("No se pudo crear el proyecto");
      }
    },
    [createProject, projects.length],
  );

  // Listen for create-new-folder event (from command palette / keyboard shortcut)
  useEffect(() => {
    const handleCreateFolder = () => {
      // Derive parent folder from currently selected note
      const lastSlash = selectedNoteId?.lastIndexOf("/") ?? -1;
      setFolderDialogParent(
        lastSlash > 0 ? selectedNoteId!.substring(0, lastSlash) : "",
      );
      setFolderDialogOpen(true);
    };

    window.addEventListener("create-new-folder", handleCreateFolder);
    return () =>
      window.removeEventListener("create-new-folder", handleCreateFolder);
  }, [selectedNoteId]);

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setDragLabel(null)}
    >
    <div className="relative w-full h-full bg-bg-secondary border-r border-border flex flex-col select-none">
      {/* Drag region */}
      {!isWindows && <div className="h-11 shrink-0" data-tauri-drag-region></div>}
      <div className={`flex items-center justify-between pl-4 pr-3 pb-2 border-b border-border shrink-0${isWindows ? " pt-2" : ""}`}>
        <div className="flex items-center gap-1">
          <div className="font-medium text-base">Notes</div>
          <div className="text-text-muted font-medium text-2xs min-w-4.75 h-4.75 flex items-center justify-center px-1 bg-bg-muted rounded-sm mt-0.5 pt-px">
            {notes.length}
          </div>
        </div>
        <div className="flex items-center gap-px">
          <IconButton
            onClick={toggleSearch}
            title={`Search Notes (${mod}${isMac ? "" : "+"}${shift}${isMac ? "" : "+"}F)`}
          >
            {searchOpen ? (
              <SearchOffIcon className="w-4.25 h-4.25 stroke-[1.5]" />
            ) : (
              <SearchIcon className="w-4.25 h-4.25 stroke-[1.5]" />
            )}
          </IconButton>

          {/* Sort dropdown button */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton variant="ghost" title="Ordenar notas">
                <ArrowUpDownIcon className="w-4.25 h-4.25 stroke-[1.5]" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50"
                sideOffset={5}
                align="end"
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                {(
                  [
                    {
                      key: "modified",
                      label: "Fecha de edición",
                      defaultDir: "desc",
                    },
                    {
                      key: "created",
                      label: "Fecha de creación",
                      defaultDir: "desc",
                    },
                    {
                      key: "alpha",
                      label: "Alfabéticamente",
                      defaultDir: "asc",
                    },
                  ] as const
                ).map(({ key, label, defaultDir }) => {
                  const isActive = sidebarSortBy === key;
                  const dirIndicator = isActive
                    ? key === "alpha"
                      ? sidebarSortDir === "asc"
                        ? "A-Z"
                        : "Z-A"
                      : sidebarSortDir === "desc"
                        ? "↓"
                        : "↑"
                    : null;
                  return (
                    <DropdownMenu.Item
                      key={key}
                      className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                      onSelect={() => {
                        const nextDir = isActive
                          ? sidebarSortDir === "desc"
                            ? "asc"
                            : "desc"
                          : defaultDir;
                        void setSidebarSort(key, nextDir);
                      }}
                    >
                      <span className="flex-1">{label}</span>
                      {dirIndicator && (
                        <span className="text-xs text-text-muted">
                          {dirIndicator} ✓
                        </span>
                      )}
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          {/* View / Group-by dropdown button */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton variant="ghost" title="Vista de la barra lateral">
                <ListMenuIcon className="w-4.25 h-4.25 stroke-[1.5]" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="min-w-40 bg-bg border border-border rounded-md shadow-lg py-1 z-50"
                sideOffset={5}
                align="end"
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                {(
                  [
                    { key: "folders", label: "Carpetas" },
                    { key: "projects", label: "Proyectos" },
                    { key: "both", label: "Ambos" },
                  ] as const
                ).map(({ key, label }) => (
                  <DropdownMenu.Item
                    key={key}
                    className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                    onSelect={() => void setSidebarGroupBy(key)}
                  >
                    <span className="flex-1">{label}</span>
                    {sidebarGroupBy === key && (
                      <span className="text-xs text-text-muted">✓</span>
                    )}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <DropdownMenu.Root
            open={plusMenuOpen}
            onOpenChange={setPlusMenuOpen}
          >
            <DropdownMenu.Trigger asChild>
              <IconButton
                variant="ghost"
                title="Añadir nota, carpeta, archivo o proyecto"
              >
                <PlusIcon className="w-5.25 h-5.25 stroke-[1.4]" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50"
                sideOffset={5}
                align="end"
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                <DropdownMenu.Item
                  className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                  onSelect={() => createNote()}
                >
                  <AddNoteIcon className="w-4 h-4 stroke-[1.6]" />
                  <span className="flex-1">Nueva nota</span>
                  <kbd className="text-xs text-text-muted ml-2">
                    {mod}
                    {isMac ? "" : "+"}N
                  </kbd>
                </DropdownMenu.Item>
                {foldersEnabled && (
                  <DropdownMenu.Item
                    className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                    onSelect={handleNewFolder}
                  >
                    <FolderPlusIcon className="w-4 h-4 stroke-[1.6]" />
                    Nueva subcarpeta
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator className="h-px bg-border my-1" />
                <DropdownMenu.Item
                  className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                  onSelect={handleLinkFolder}
                >
                  <FolderPlusIcon className="w-4 h-4 stroke-[1.6]" />
                  Enlazar carpeta...
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                  onSelect={handleAddFile}
                >
                  <NoteIcon className="w-4 h-4 stroke-[1.6]" />
                  Añadir archivo .md...
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="h-px bg-border my-1" />
                <DropdownMenu.Item
                  className="px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2"
                  onSelect={() => setProjectDialogOpen(true)}
                >
                  <PlusIcon className="w-4 h-4 stroke-[1.6]" />
                  Nuevo proyecto...
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
      {/* Scrollable area with search and notes */}
      <div className="flex-1 overflow-y-auto">
        {/* Search - sticky at top */}
        {searchOpen && (
          <div className="sticky top-0 z-10 px-2 pt-2 bg-bg-secondary">
            <div className="relative">
              <Input
                ref={searchInputRef}
                type="text"
                value={inputValue}
                onChange={handleSearchChange}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search notes..."
                className="h-9 pr-8 text-sm"
              />
              {inputValue && (
                <button
                  onClick={handleClearSearch}
                  tabIndex={-1}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                >
                  <XIcon className="w-4.5 h-4.5 stroke-[1.5]" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Note list */}
        <NoteList
          multiSelectedKeys={multiSelectedKeys}
          setMultiSelectedKeys={setMultiSelectedKeys}
          lastClickedNoteId={lastClickedNoteId}
          setLastClickedNoteId={setLastClickedNoteId}
          onAssignSelection={assignSelectionToTarget}
        />
      </div>

      {/* Footer with git status, commit, and settings */}
      <Footer onOpenSettings={onOpenSettings} />

      {/* Folder name dialog */}
      <FolderNameDialog
        open={folderDialogOpen}
        onOpenChange={setFolderDialogOpen}
        onConfirm={handleFolderDialogConfirm}
        title="Create new folder"
        description="Enter a name for your new folder"
        confirmLabel="Create"
      />

      {/* Project name dialog */}
      <FolderNameDialog
        open={projectDialogOpen}
        onOpenChange={setProjectDialogOpen}
        onConfirm={handleProjectDialogConfirm}
        title="Nuevo proyecto"
        description="Ingresa un nombre para organizar tus notas"
        confirmLabel="Crear"
      />
    </div>

    {/* Drag overlay — floating label while dragging */}
    <DragOverlay>
      {dragLabel && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-bg border border-border rounded-md shadow-lg text-sm text-text">
          <NoteIcon className="w-3.5 h-3.5 stroke-[1.6] opacity-50 shrink-0" />
          {dragLabel}
          {dragCount > 1 && (
            <span className="ml-1 px-1.5 py-0.5 bg-accent text-text-inverse text-xs rounded-full leading-none">
              +{dragCount - 1}
            </span>
          )}
        </div>
      )}
    </DragOverlay>
    </DndContext>
  );
}
