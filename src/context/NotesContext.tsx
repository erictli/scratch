import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import type {
  Note,
  NoteMetadata,
  LinkedFolder,
  Project,
  ProjectGroup,
  SidebarGroupBy,
  SidebarSortBy,
  SidebarSortDir,
} from "../types/note";
import * as notesService from "../services/notes";
import type { SearchResult } from "../services/notes";

// Separate contexts to prevent unnecessary re-renders
// Data context: changes frequently, only subscribed by components that need the data
interface NotesDataContextValue {
  notes: NoteMetadata[];
  selectedNoteId: string | null;
  currentNote: Note | null;
  notesFolder: string | null;
  linkedFolders: LinkedFolder[];
  projects: Project[];
  sidebarGroupBy: SidebarGroupBy;
  sidebarSortBy: SidebarSortBy;
  sidebarSortDir: SidebarSortDir;
  isLoading: boolean;
  error: string | null;
  searchQuery: string;
  searchResults: SearchResult[];
  isSearching: boolean;
  hasExternalChanges: boolean;
  reloadVersion: number;
}

// Actions context: stable references, rarely causes re-renders
interface NotesActionsContextValue {
  selectNote: (id: string) => Promise<void>;
  createNote: () => Promise<void>;
  consumePendingNewNote: (id: string) => boolean;
  saveNote: (content: string, noteId?: string) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  duplicateNote: (id: string) => Promise<void>;
  refreshNotes: () => Promise<void>;
  reloadCurrentNote: () => Promise<void>;
  setNotesFolder: (path: string) => Promise<void>;
  syncNotesFolder: (path: string) => Promise<void>;
  search: (query: string) => Promise<void>;
  clearSearch: () => void;
  pinNote: (id: string) => Promise<void>;
  unpinNote: (id: string) => Promise<void>;
  createNoteInFolder: (folderPath: string) => Promise<void>;
  createFolder: (parentPath: string, name: string) => Promise<void>;
  deleteFolder: (path: string) => Promise<void>;
  renameFolder: (oldPath: string, newName: string) => Promise<void>;
  moveNote: (id: string, targetFolder: string) => Promise<void>;
  moveFolder: (path: string, targetParent: string) => Promise<void>;
  linkFolder: (path: string) => Promise<LinkedFolder | null>;
  unlinkFolder: (folderId: string) => Promise<void>;
  openFileInWorkspace: (path: string) => Promise<void>;
  createProject: (name: string, color?: string) => Promise<Project | null>;
  renameProject: (projectId: string, name: string) => Promise<void>;
  deleteProject: (projectId: string) => Promise<void>;
  assignNoteToProject: (noteId: string, projectId: string | null) => Promise<void>;
  assignNotesToProject: (
    noteIds: string[],
    projectId: string | null,
    groupId?: string | null,
  ) => Promise<void>;
  assignFolderToProject: (
    folderTarget: string,
    projectId: string | null,
    groupId?: string | null,
  ) => Promise<number>;
  createProjectGroup: (projectId: string, name: string) => Promise<ProjectGroup | null>;
  renameProjectGroup: (projectId: string, groupId: string, name: string) => Promise<void>;
  deleteProjectGroup: (projectId: string, groupId: string) => Promise<void>;
  moveGroupToProject: (
    sourceProjectId: string,
    groupId: string,
    targetProjectId: string,
  ) => Promise<void>;
  mergeGroupIntoGroup: (
    sourceProjectId: string,
    sourceGroupId: string,
    targetProjectId: string,
    targetGroupId: string,
  ) => Promise<void>;
  setSidebarGroupBy: (mode: SidebarGroupBy) => Promise<void>;
  setSidebarSort: (sortBy: SidebarSortBy, sortDir: SidebarSortDir) => Promise<void>;
}

const NotesDataContext = createContext<NotesDataContextValue | null>(null);
const NotesActionsContext = createContext<NotesActionsContextValue | null>(null);

export function NotesProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<NoteMetadata[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [currentNote, setCurrentNote] = useState<Note | null>(null);
  const [notesFolder, setNotesFolderState] = useState<string | null>(null);
  const [linkedFolders, setLinkedFolders] = useState<LinkedFolder[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sidebarGroupBy, setSidebarGroupByState] = useState<SidebarGroupBy>("folders");
  const [sidebarSortBy, setSidebarSortByState] = useState<SidebarSortBy>("modified");
  const [sidebarSortDir, setSidebarSortDirState] = useState<SidebarSortDir>("desc");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasExternalChanges, setHasExternalChanges] = useState(false);
  // Increments when user manually refreshes, so Editor knows to reload content
  const [reloadVersion, setReloadVersion] = useState(0);

  // Track recently saved note IDs to ignore file-change events from our own saves
  const recentlySavedRef = useRef<Set<string>>(new Set());
  // Track pending refresh timeout to debounce refreshes during rapid saves
  const refreshTimeoutRef = useRef<number | null>(null);
  // Ref to access selectedNoteId in file watcher without re-registering listener
  const selectedNoteIdRef = useRef<string | null>(null);
  selectedNoteIdRef.current = selectedNoteId;
  // Ref to access notes in search callback without re-creating it on every notes change
  const notesRef = useRef<NoteMetadata[]>([]);
  notesRef.current = notes;
  // Monotonic counter to ignore stale async note selection responses.
  const selectRequestIdRef = useRef(0);
  // Monotonic counter to ignore stale async search responses
  const searchRequestIdRef = useRef(0);
  // Tracks the ID of a newly created note so Editor can focus its title.
  const pendingNewNoteIdRef = useRef<string | null>(null);

  const refreshNotes = useCallback(async () => {
    if (!notesFolder) return;
    try {
      const notesList = await notesService.listNotes();
      setNotes(notesList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load notes");
    }
  }, [notesFolder]);

  // Debounced refresh - coalesces rapid saves into a single refresh
  const scheduleRefresh = useCallback(() => {
    if (refreshTimeoutRef.current) {
      clearTimeout(refreshTimeoutRef.current);
    }
    refreshTimeoutRef.current = window.setTimeout(() => {
      refreshTimeoutRef.current = null;
      refreshNotes();
    }, 300);
  }, [refreshNotes]);

  const selectNote = useCallback(async (id: string) => {
    const requestId = ++selectRequestIdRef.current;
    try {
      if (pendingNewNoteIdRef.current !== id) {
        pendingNewNoteIdRef.current = null;
      }
      // Set selected ID immediately for responsive UI
      setSelectedNoteId(id);
      setHasExternalChanges(false);
      // Expand parent folders so the note is visible in the tree
      const lastSlash = id.lastIndexOf("/");
      if (lastSlash > 0) {
        window.dispatchEvent(
          new CustomEvent("expand-folder", {
            detail: id.substring(0, lastSlash),
          }),
        );
      }
      const note = await notesService.readNote(id);
      if (requestId !== selectRequestIdRef.current) return;
      setCurrentNote(note);
    } catch (err) {
      if (requestId !== selectRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load note");
    }
  }, []);

  const reloadCurrentNote = useCallback(async () => {
    if (!selectedNoteIdRef.current) return;
    try {
      const note = await notesService.readNote(selectedNoteIdRef.current);
      setCurrentNote(note);
      setHasExternalChanges(false);
      setReloadVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reload note");
    }
  }, []);

  const createNote = useCallback(async () => {
    try {
      // Derive target folder from the selected note's parent path (preserving linked folder prefix)
      let targetFolder: string | undefined;
      if (selectedNoteIdRef.current) {
        const cur = selectedNoteIdRef.current;
        const colonIdx = cur.indexOf("::");
        const prefix = colonIdx >= 0 ? cur.substring(0, colonIdx + 2) : "";
        const rel = colonIdx >= 0 ? cur.substring(colonIdx + 2) : cur;
        const lastSlash = rel.lastIndexOf("/");
        if (lastSlash > 0) {
          targetFolder = `${prefix}${rel.substring(0, lastSlash)}`;
        } else if (prefix) {
          targetFolder = prefix;
        }
      }
      const note = await notesService.createNote(targetFolder);
      selectRequestIdRef.current += 1;
      pendingNewNoteIdRef.current = note.id;
      // Mark as recently saved to ignore file-change events from our own creation
      recentlySavedRef.current.add(note.id);
      await refreshNotes();
      setCurrentNote(note);
      setSelectedNoteId(note.id);
      // Clear search when creating a new note
      setSearchQuery("");
      setSearchResults([]);
      setTimeout(() => {
        recentlySavedRef.current.delete(note.id);
      }, 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create note");
    }
  }, [refreshNotes]);

  const consumePendingNewNote = useCallback((id: string) => {
    if (pendingNewNoteIdRef.current !== id) {
      pendingNewNoteIdRef.current = null;
      return false;
    }
    pendingNewNoteIdRef.current = null;
    return true;
  }, []);

  const saveNote = useCallback(
    async (content: string, noteId?: string) => {
      // Use provided noteId (for flush saves) or fall back to currentNote.id
      const savingNoteId = noteId || currentNote?.id;
      if (!savingNoteId) return;
      let updatedId: string | null = null;

      try {
        // Mark this note as recently saved to ignore file-change events from our own save
        recentlySavedRef.current.add(savingNoteId);

        const updated = await notesService.saveNote(savingNoteId, content);
        updatedId = updated.id;

        // If the note was renamed (ID changed), also mark the new ID
        if (updated.id !== savingNoteId) {
          recentlySavedRef.current.add(updated.id);

          // Transfer pin status to new ID
          const currentSettings = await notesService.getSettings();
          const pinnedIds = currentSettings.pinnedNoteIds || [];
          if (pinnedIds.includes(savingNoteId)) {
            const updatedSettings = {
              ...currentSettings,
              pinnedNoteIds: pinnedIds.map((id) =>
                id === savingNoteId ? updated.id : id
              ),
            };
            await notesService.updateSettings(updatedSettings);
          }
        }

        // Clear external changes flag - if it was set by our own save, we want to ignore it
        setHasExternalChanges(false);

        // Only update state if we're still on the same note we started saving
        // This prevents race conditions when user switches notes during save
        setSelectedNoteId((prevId) => {
          if (prevId === savingNoteId) {
            // Update to the new ID if the note was renamed
            setCurrentNote(updated);
            return updated.id;
          }
          // User switched to a different note, don't update current note
          return prevId;
        });

        // Schedule refresh with debounce - avoids blocking typing during rapid saves
        scheduleRefresh();

        // Clear the recently saved flag after a short delay
        // (longer than the file watcher debounce of 500ms)
        setTimeout(() => {
          recentlySavedRef.current.delete(savingNoteId);
          if (updatedId) recentlySavedRef.current.delete(updatedId);
        }, 1000);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to save note");
        // Clean up immediately on error to avoid leaving stale entries
        recentlySavedRef.current.delete(savingNoteId);
        if (updatedId) recentlySavedRef.current.delete(updatedId);
      }
    },
    [currentNote, scheduleRefresh]
  );

  const deleteNote = useCallback(
    async (id: string) => {
      try {
        await notesService.deleteNote(id);

        // Clean up pinned status for deleted note
        const currentSettings = await notesService.getSettings();
        const pinnedIds = currentSettings.pinnedNoteIds || [];
        if (pinnedIds.includes(id)) {
          const updatedSettings = {
            ...currentSettings,
            pinnedNoteIds: pinnedIds.filter((pinId) => pinId !== id),
          };
          await notesService.updateSettings(updatedSettings);
        }

        // Only clear selection if we're deleting the currently selected note
        setSelectedNoteId((prevId) => {
          if (prevId === id) {
            setCurrentNote(null);
            return null;
          }
          return prevId;
        });
        await refreshNotes();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete note");
      }
    },
    [refreshNotes]
  );

  const duplicateNote = useCallback(
    async (id: string) => {
      try {
        const newNote = await notesService.duplicateNote(id);
        selectRequestIdRef.current += 1;
        // Mark as recently saved to ignore file-change events from our own creation
        recentlySavedRef.current.add(newNote.id);
        await refreshNotes();
        setCurrentNote(newNote);
        setSelectedNoteId(newNote.id);
        setTimeout(() => {
          recentlySavedRef.current.delete(newNote.id);
        }, 1000);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to duplicate note");
      }
    },
    [refreshNotes]
  );

  const pinNote = useCallback(
    async (id: string) => {
      try {
        const currentSettings = await notesService.getSettings();
        const pinnedIds = currentSettings.pinnedNoteIds || [];

        if (!pinnedIds.includes(id)) {
          const updatedSettings = {
            ...currentSettings,
            pinnedNoteIds: [...pinnedIds, id],
          };
          await notesService.updateSettings(updatedSettings);
          await refreshNotes();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to pin note");
      }
    },
    [refreshNotes]
  );

  const unpinNote = useCallback(
    async (id: string) => {
      try {
        const currentSettings = await notesService.getSettings();
        const pinnedIds = currentSettings.pinnedNoteIds || [];

        const updatedSettings = {
          ...currentSettings,
          pinnedNoteIds: pinnedIds.filter((pinId) => pinId !== id),
        };
        await notesService.updateSettings(updatedSettings);
        await refreshNotes();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to unpin note");
      }
    },
    [refreshNotes]
  );

  const createNoteInFolder = useCallback(
    async (folderPath: string) => {
      try {
        const note = await notesService.createNote(folderPath);
        selectRequestIdRef.current += 1;
        pendingNewNoteIdRef.current = note.id;
        recentlySavedRef.current.add(note.id);
        await refreshNotes();
        setCurrentNote(note);
        setSelectedNoteId(note.id);
        setSearchQuery("");
        setSearchResults([]);
        setTimeout(() => {
          recentlySavedRef.current.delete(note.id);
        }, 1000);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to create note"
        );
      }
    },
    [refreshNotes]
  );

  const createFolderAction = useCallback(
    async (parentPath: string, name: string) => {
      try {
        const fullPath = !parentPath
          ? name
          : parentPath.endsWith("::")
            ? `${parentPath}${name}`
            : `${parentPath}/${name}`;
        await notesService.createFolder(fullPath);
        await refreshNotes();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to create folder"
        );
      }
    },
    [refreshNotes]
  );

  const deleteFolderAction = useCallback(
    async (path: string) => {
      try {
        await notesService.deleteFolder(path);
        // If the selected note was inside the deleted folder, clear selection
        setSelectedNoteId((prevId) => {
          if (prevId && prevId.startsWith(path + "/")) {
            setCurrentNote(null);
            return null;
          }
          return prevId;
        });
        await refreshNotes();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to delete folder"
        );
      }
    },
    [refreshNotes]
  );

  const renameFolderAction = useCallback(
    async (oldPath: string, newName: string) => {
      try {
        await notesService.renameFolder(oldPath, newName);

        // Compute new folder path (preserving linked folder prefix)
        const colonIdx = oldPath.indexOf("::");
        const prefix = colonIdx >= 0 ? oldPath.substring(0, colonIdx + 2) : "";
        const rel = colonIdx >= 0 ? oldPath.substring(colonIdx + 2) : oldPath;
        const lastSlash = rel.lastIndexOf("/");
        const newPath =
          lastSlash >= 0
            ? `${prefix}${rel.substring(0, lastSlash)}/${newName}`
            : `${prefix}${newName}`;
        const oldPrefix = oldPath + "/";
        const newPrefix = newPath + "/";

        // Update selectedNoteId if it was inside the renamed folder
        setSelectedNoteId((prevId) => {
          if (prevId && prevId.startsWith(oldPrefix)) {
            const newId = newPrefix + prevId.substring(oldPrefix.length);
            notesService.readNote(newId).then((note) => {
              setCurrentNote(note);
            }).catch((err) => {
              setError(err instanceof Error ? err.message : "Failed to read renamed note");
            });
            return newId;
          }
          return prevId;
        });

        await refreshNotes();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to rename folder"
        );
      }
    },
    [refreshNotes]
  );

  const moveNoteAction = useCallback(
    async (id: string, targetFolder: string) => {
      try {
        const newId = await notesService.moveNote(id, targetFolder);
        // Update selection if we moved the selected note
        setSelectedNoteId((prevId) => {
          if (prevId === id) {
            notesService.readNote(newId).then((note) => {
              setCurrentNote(note);
            }).catch((err) => {
              setError(err instanceof Error ? err.message : "Failed to read moved note");
            });
            return newId;
          }
          return prevId;
        });
        await refreshNotes();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to move note");
      }
    },
    [refreshNotes]
  );

  const moveFolderAction = useCallback(
    async (path: string, targetParent: string) => {
      try {
        await notesService.moveFolder(path, targetParent);

        // Compute new folder path
        const folderName = path.includes("/")
          ? path.substring(path.lastIndexOf("/") + 1)
          : path;
        const newPath = targetParent
          ? `${targetParent}/${folderName}`
          : folderName;
        const oldPrefix = path + "/";
        const newPrefix = newPath + "/";

        // Update selectedNoteId if it was inside the moved folder
        setSelectedNoteId((prevId) => {
          if (prevId && prevId.startsWith(oldPrefix)) {
            const newId = newPrefix + prevId.substring(oldPrefix.length);
            notesService.readNote(newId).then((note) => {
              setCurrentNote(note);
            }).catch((err) => {
              setError(err instanceof Error ? err.message : "Failed to read moved note");
            });
            return newId;
          }
          return prevId;
        });

        await refreshNotes();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to move folder");
      }
    },
    [refreshNotes]
  );

  const setNotesFolder = useCallback(async (path: string) => {
    try {
      await notesService.setNotesFolder(path);
      setNotesFolderState(path);
      const [notesList, foldersList] = await Promise.all([
        notesService.listNotes(),
        notesService.getLinkedFolders(),
        notesService.startFileWatcher(),
      ]);
      setNotes(notesList);
      setLinkedFolders(foldersList);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to set notes folder"
      );
    }
  }, []);

  const linkFolderAction = useCallback(async (path: string): Promise<LinkedFolder | null> => {
    try {
      const linked = await notesService.linkFolder(path);
      const [foldersList, notesList, primary] = await Promise.all([
        notesService.getLinkedFolders(),
        notesService.listNotes(),
        notesService.getNotesFolder(),
      ]);
      setLinkedFolders(foldersList);
      setNotes(notesList);
      if (primary) setNotesFolderState(primary);
      return linked;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to link folder");
      return null;
    }
  }, []);

  const unlinkFolderAction = useCallback(async (folderId: string) => {
    try {
      await notesService.unlinkFolder(folderId);
      const [foldersList, notesList, projectsList, primary] = await Promise.all([
        notesService.getLinkedFolders(),
        notesService.listNotes(),
        notesService.getProjects(),
        notesService.getNotesFolder(),
      ]);
      setLinkedFolders(foldersList);
      setNotes(notesList);
      setProjects(projectsList);
      setNotesFolderState(primary);
      // Clear selection if selected note was in the unlinked folder
      setSelectedNoteId((prevId) => {
        if (prevId && !notesList.some((n) => n.id === prevId)) {
          setCurrentNote(null);
          return null;
        }
        return prevId;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unlink folder");
      throw err;
    }
  }, []);

  const openFileInWorkspaceAction = useCallback(
    async (path: string) => {
      try {
        const noteId = await notesService.openFileInWorkspace(path);
        const [foldersList, notesList, primary] = await Promise.all([
          notesService.getLinkedFolders(),
          notesService.listNotes(),
          notesService.getNotesFolder(),
        ]);
        setLinkedFolders(foldersList);
        setNotes(notesList);
        if (primary) setNotesFolderState(primary);
        await selectNote(noteId);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to open file");
        throw err;
      }
    },
    [selectNote],
  );

  const createProjectAction = useCallback(
    async (name: string, color?: string): Promise<Project | null> => {
      try {
        const created = await notesService.createProject(name, color);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to create project");
        throw err;
      }
    },
    [],
  );

  const renameProjectAction = useCallback(async (projectId: string, name: string) => {
    try {
      await notesService.renameProject(projectId, name);
      const projectsList = await notesService.getProjects();
      setProjects(projectsList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename project");
      throw err;
    }
  }, []);

  const deleteProjectAction = useCallback(async (projectId: string) => {
    try {
      await notesService.deleteProject(projectId);
      const projectsList = await notesService.getProjects();
      setProjects(projectsList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete project");
      throw err;
    }
  }, []);

  const assignNoteToProjectAction = useCallback(
    async (noteId: string, projectId: string | null) => {
      try {
        await notesService.assignNoteToProject(noteId, projectId);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to assign project");
        throw err;
      }
    },
    [],
  );

  const assignNotesToProjectAction = useCallback(
    async (
      noteIds: string[],
      projectId: string | null,
      groupId: string | null = null,
    ) => {
      try {
        await notesService.assignNotesToProject(noteIds, projectId, groupId);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to assign notes");
        throw err;
      }
    },
    [],
  );

  const assignFolderToProjectAction = useCallback(
    async (
      folderTarget: string,
      projectId: string | null,
      groupId: string | null = null,
    ): Promise<number> => {
      try {
        const count = await notesService.assignFolderToProject(
          folderTarget,
          projectId,
          groupId,
        );
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
        return count;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to assign folder");
        throw err;
      }
    },
    [],
  );

  const createProjectGroupAction = useCallback(
    async (projectId: string, name: string): Promise<ProjectGroup | null> => {
      try {
        const created = await notesService.createProjectGroup(projectId, name);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to create group");
        throw err;
      }
    },
    [],
  );

  const renameProjectGroupAction = useCallback(
    async (projectId: string, groupId: string, name: string) => {
      try {
        await notesService.renameProjectGroup(projectId, groupId, name);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to rename group");
        throw err;
      }
    },
    [],
  );

  const deleteProjectGroupAction = useCallback(
    async (projectId: string, groupId: string) => {
      try {
        await notesService.deleteProjectGroup(projectId, groupId);
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete group");
        throw err;
      }
    },
    [],
  );

  const moveGroupToProjectAction = useCallback(
    async (sourceProjectId: string, groupId: string, targetProjectId: string) => {
      try {
        await notesService.moveGroupToProject(
          sourceProjectId,
          groupId,
          targetProjectId,
        );
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to move group");
        throw err;
      }
    },
    [],
  );

  const mergeGroupIntoGroupAction = useCallback(
    async (
      sourceProjectId: string,
      sourceGroupId: string,
      targetProjectId: string,
      targetGroupId: string,
    ) => {
      try {
        await notesService.mergeGroupIntoGroup(
          sourceProjectId,
          sourceGroupId,
          targetProjectId,
          targetGroupId,
        );
        const projectsList = await notesService.getProjects();
        setProjects(projectsList);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to merge group");
        throw err;
      }
    },
    [],
  );

  const setSidebarGroupByAction = useCallback(async (mode: SidebarGroupBy) => {
    setSidebarGroupByState(mode);
    try {
      await notesService.setSidebarGroupBy(mode);
    } catch (err) {
      console.error("Failed to save sidebar grouping:", err);
    }
  }, []);

  const setSidebarSortAction = useCallback(
    async (sortBy: SidebarSortBy, sortDir: SidebarSortDir) => {
      setSidebarSortByState(sortBy);
      setSidebarSortDirState(sortDir);
      try {
        await notesService.setSidebarSort(sortBy, sortDir);
      } catch (err) {
        console.error("Failed to save sidebar sort:", err);
      }
    },
    [],
  );

  // Update local state only (backend already initialized the folder).
  // Used when the CLI sets the notes folder and emits an event.
  const syncNotesFolder = useCallback(async (path: string) => {
    try {
      setNotesFolderState(path);
      setSelectedNoteId(null);
      setCurrentNote(null);
      const notesList = await notesService.listNotes();
      setNotes(notesList);
      await notesService.startFileWatcher();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to sync notes folder"
      );
    }
  }, []);

  const search = useCallback(async (query: string) => {
    const requestId = ++searchRequestIdRef.current;
    setSearchQuery(query);

    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    const queryLower = trimmedQuery.toLowerCase();
    // Instant local results for responsive UX while full-text search runs.
    const instantResults: SearchResult[] = notesRef.current
      .filter(
        (note) =>
          note.title.toLowerCase().includes(queryLower) ||
          note.preview.toLowerCase().includes(queryLower),
      )
      .slice(0, 20)
      .map((note) => ({
        id: note.id,
        title: note.title,
        preview: note.preview,
        modified: note.modified,
        score: 0,
      }));

    // Show instant local matches immediately; clear stale results if none match.
    setSearchResults(instantResults);

    setIsSearching(true);
    try {
      const results = await notesService.searchNotes(trimmedQuery);
      if (requestId !== searchRequestIdRef.current) return;
      if (results.length === 0) {
        // If neither backend nor instant matches found, clear results only now
        // (after async search settles) to avoid transient empty states.
        setSearchResults(instantResults);
      } else {
        // Merge backend + instant results, deduping by note id.
        const merged = [...results];
        const seen = new Set(results.map((result) => result.id));
        for (const result of instantResults) {
          if (!seen.has(result.id)) {
            merged.push(result);
          }
        }
        setSearchResults(merged);
      }
    } catch (err) {
      console.error("Search failed:", err);
    }
    if (requestId !== searchRequestIdRef.current) return;
    setIsSearching(false);
  }, []);

  const clearSearch = useCallback(() => {
    searchRequestIdRef.current += 1;
    setSearchQuery("");
    setSearchResults([]);
    setIsSearching(false);
  }, []);

  // Load initial state
  useEffect(() => {
    async function init() {
      try {
        const [folder, foldersList, projectsList, groupBy, sortTuple] = await Promise.all([
          notesService.getNotesFolder(),
          notesService.getLinkedFolders(),
          notesService.getProjects(),
          notesService.getSidebarGroupBy(),
          notesService.getSidebarSort(),
        ]);
        setNotesFolderState(folder);
        setLinkedFolders(foldersList);
        setProjects(projectsList);
        setSidebarGroupByState(groupBy);
        setSidebarSortByState(sortTuple[0]);
        setSidebarSortDirState(sortTuple[1]);
        if (folder || foldersList.length > 0) {
          const [notesList, pendingNoteId] = await Promise.all([
            notesService.listNotes(),
            notesService.takePendingNoteId(),
            notesService.startFileWatcher(),
          ]);
          setNotes(notesList);
          if (pendingNoteId) {
            selectNote(pendingNoteId);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to initialize");
      } finally {
        setIsLoading(false);
      }
    }
    init();
  }, [selectNote]);

  // Listen for linked-folders-changed events (e.g. when a .md file in a new folder is double-clicked)
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listen("linked-folders-changed", async () => {
      if (cancelled) return;
      try {
        const [foldersList, notesList, projectsList, primary] = await Promise.all([
          notesService.getLinkedFolders(),
          notesService.listNotes(),
          notesService.getProjects(),
          notesService.getNotesFolder(),
        ]);
        if (cancelled) return;
        setLinkedFolders(foldersList);
        setNotes(notesList);
        setProjects(projectsList);
        if (primary) setNotesFolderState(primary);
      } catch (err) {
        console.error("Failed to refresh linked folders:", err);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Listen for file change events and notify if current note changed externally
  useEffect(() => {
    let isCancelled = false;
    let unlisten: (() => void) | undefined;

    listen<{ changed_ids: string[] }>("file-change", (event) => {
      // Don't process if effect was cleaned up
      if (isCancelled) return;

      const changedIds = event.payload.changed_ids || [];

      // Filter out notes we recently saved ourselves
      const externalChanges = changedIds.filter(
        (id) => !recentlySavedRef.current.has(id)
      );

      // Only refresh if there are external changes
      if (externalChanges.length > 0) {
        refreshNotes();

        // If the currently selected note was changed externally, set flag (don't auto-reload)
        const currentId = selectedNoteIdRef.current;
        if (currentId && externalChanges.includes(currentId)) {
          setHasExternalChanges(true);
        }
      }
    }).then((fn) => {
      if (isCancelled) {
        // Effect was cleaned up before listener registered, clean up immediately
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      isCancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [refreshNotes]);

  // Listen for "select-note" events from the backend (CLI, drag-drop, Open With, import from preview)
  useEffect(() => {
    const unlisten = listen<string>("select-note", (event) => {
      // Refresh the notes list so the sidebar shows the new note immediately
      refreshNotes();
      selectNote(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [selectNote, refreshNotes]);

  // Memoize data context value to prevent unnecessary re-renders
  const dataValue = useMemo<NotesDataContextValue>(
    () => ({
      notes,
      selectedNoteId,
      currentNote,
      notesFolder,
      linkedFolders,
      projects,
      sidebarGroupBy,
      sidebarSortBy,
      sidebarSortDir,
      isLoading,
      error,
      searchQuery,
      searchResults,
      isSearching,
      hasExternalChanges,
      reloadVersion,
    }),
    [
      notes,
      selectedNoteId,
      currentNote,
      notesFolder,
      linkedFolders,
      projects,
      sidebarGroupBy,
      sidebarSortBy,
      sidebarSortDir,
      isLoading,
      error,
      searchQuery,
      searchResults,
      isSearching,
      hasExternalChanges,
      reloadVersion,
    ]
  );

  // Memoize actions context value - these are stable callbacks
  const actionsValue = useMemo<NotesActionsContextValue>(
    () => ({
      selectNote,
      createNote,
      consumePendingNewNote,
      saveNote,
      deleteNote,
      duplicateNote,
      refreshNotes,
      reloadCurrentNote,
      setNotesFolder,
      syncNotesFolder,
      search,
      clearSearch,
      pinNote,
      unpinNote,
      createNoteInFolder,
      createFolder: createFolderAction,
      deleteFolder: deleteFolderAction,
      renameFolder: renameFolderAction,
      moveNote: moveNoteAction,
      moveFolder: moveFolderAction,
      linkFolder: linkFolderAction,
      unlinkFolder: unlinkFolderAction,
      openFileInWorkspace: openFileInWorkspaceAction,
      createProject: createProjectAction,
      renameProject: renameProjectAction,
      deleteProject: deleteProjectAction,
      assignNoteToProject: assignNoteToProjectAction,
      assignNotesToProject: assignNotesToProjectAction,
      assignFolderToProject: assignFolderToProjectAction,
      createProjectGroup: createProjectGroupAction,
      renameProjectGroup: renameProjectGroupAction,
      deleteProjectGroup: deleteProjectGroupAction,
      moveGroupToProject: moveGroupToProjectAction,
      mergeGroupIntoGroup: mergeGroupIntoGroupAction,
      setSidebarGroupBy: setSidebarGroupByAction,
      setSidebarSort: setSidebarSortAction,
    }),
    [
      selectNote,
      createNote,
      consumePendingNewNote,
      saveNote,
      deleteNote,
      duplicateNote,
      refreshNotes,
      reloadCurrentNote,
      setNotesFolder,
      syncNotesFolder,
      search,
      clearSearch,
      pinNote,
      unpinNote,
      createNoteInFolder,
      createFolderAction,
      deleteFolderAction,
      renameFolderAction,
      moveNoteAction,
      moveFolderAction,
      linkFolderAction,
      unlinkFolderAction,
      openFileInWorkspaceAction,
      createProjectAction,
      renameProjectAction,
      deleteProjectAction,
      assignNoteToProjectAction,
      assignNotesToProjectAction,
      assignFolderToProjectAction,
      createProjectGroupAction,
      renameProjectGroupAction,
      deleteProjectGroupAction,
      moveGroupToProjectAction,
      mergeGroupIntoGroupAction,
      setSidebarGroupByAction,
      setSidebarSortAction,
    ]
  );

  return (
    <NotesActionsContext.Provider value={actionsValue}>
      <NotesDataContext.Provider value={dataValue}>
        {children}
      </NotesDataContext.Provider>
    </NotesActionsContext.Provider>
  );
}

// Hook to get notes data (subscribes to data changes)
export function useNotesData() {
  const context = useContext(NotesDataContext);
  if (!context) {
    throw new Error("useNotesData must be used within a NotesProvider");
  }
  return context;
}

// Hook to get notes actions (stable references, rarely causes re-renders)
export function useNotesActions() {
  const context = useContext(NotesActionsContext);
  if (!context) {
    throw new Error("useNotesActions must be used within a NotesProvider");
  }
  return context;
}

// Combined hook for convenience (backward compatible)
export function useNotes() {
  const data = useNotesData();
  const actions = useNotesActions();
  return { ...data, ...actions };
}

// Optional hook that returns null when outside a NotesProvider (for preview mode)
export function useOptionalNotes() {
  const data = useContext(NotesDataContext);
  const actions = useContext(NotesActionsContext);
  if (!data || !actions) return null;
  return { ...data, ...actions };
}
