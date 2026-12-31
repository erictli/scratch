import { invoke } from "@tauri-apps/api/core";
import type {
  Note,
  NoteMetadata,
  Settings,
  LinkedFolder,
  Project,
  ProjectGroup,
  SidebarGroupBy,
  SidebarSortBy,
  SidebarSortDir,
} from "../types/note";

export async function getNotesFolder(): Promise<string | null> {
  return invoke("get_notes_folder");
}

export async function setNotesFolder(path: string): Promise<void> {
  return invoke("set_notes_folder", { path });
}

export async function listNotes(): Promise<NoteMetadata[]> {
  return invoke("list_notes");
}

export async function readNote(id: string): Promise<Note> {
  return invoke("read_note", { id });
}

export async function saveNote(id: string | null, content: string): Promise<Note> {
  return invoke("save_note", { id, content });
}

export async function deleteNote(id: string): Promise<void> {
  return invoke("delete_note", { id });
}

export async function createNote(targetFolder?: string): Promise<Note> {
  return invoke("create_note", { targetFolder: targetFolder ?? null });
}

export async function listFolders(): Promise<string[]> {
  return invoke("list_folders");
}

export async function createFolder(path: string): Promise<void> {
  return invoke("create_folder", { path });
}

export async function deleteFolder(path: string): Promise<void> {
  return invoke("delete_folder", { path });
}

export async function renameFolder(oldPath: string, newName: string): Promise<void> {
  return invoke("rename_folder", { oldPath, newName });
}

export async function moveNote(id: string, targetFolder: string): Promise<string> {
  return invoke("move_note", { id, targetFolder });
}

export async function moveFolder(path: string, targetParent: string): Promise<void> {
  return invoke("move_folder", { path, targetParent });
}

export async function duplicateNote(id: string): Promise<Note> {
  // Read the original note, then create a new one in the same folder
  const original = await readNote(id);
  const lastSlash = id.lastIndexOf("/");
  const folder = lastSlash > 0 ? id.substring(0, lastSlash) : undefined;
  const newNote = await createNote(folder);
  // Save with the original content (title will be extracted from content)
  const duplicatedContent = original.content.replace(/^# (.+)$/m, (_, title) => `# ${title} (Copy)`);
  return saveNote(newNote.id, duplicatedContent || original.content);
}

export async function getSettings(): Promise<Settings> {
  return invoke("get_settings");
}

export async function updateSettings(settings: Settings): Promise<void> {
  return invoke("update_settings", { newSettings: settings });
}

export async function updateGitEnabled(
  enabled: boolean,
  expectedFolder: string,
): Promise<void> {
  return invoke("update_git_enabled", {
    enabled,
    expectedFolder,
  });
}

export interface SearchResult {
  id: string;
  title: string;
  preview: string;
  modified: number;
  score: number;
}

export async function searchNotes(query: string): Promise<SearchResult[]> {
  return invoke("search_notes", { query });
}

export async function startFileWatcher(): Promise<void> {
  return invoke("start_file_watcher");
}

export async function takePendingNoteId(): Promise<string | null> {
  return invoke("take_pending_note_id");
}

export async function getLinkedFolders(): Promise<LinkedFolder[]> {
  return invoke("get_linked_folders");
}

export async function linkFolder(path: string): Promise<LinkedFolder> {
  return invoke("link_folder", { path });
}

export async function unlinkFolder(folderId: string): Promise<void> {
  return invoke("unlink_folder", { folderId });
}

export async function openFileInWorkspace(path: string): Promise<string> {
  return invoke("open_file_in_workspace", { path });
}

export async function getProjects(): Promise<Project[]> {
  return invoke("get_projects");
}

export async function createProject(
  name: string,
  color?: string,
): Promise<Project> {
  return invoke("create_project", { name, color: color ?? null });
}

export async function renameProject(
  projectId: string,
  name: string,
): Promise<void> {
  return invoke("rename_project", { projectId, name });
}

export async function deleteProject(projectId: string): Promise<void> {
  return invoke("delete_project", { projectId });
}

export async function assignNoteToProject(
  noteId: string,
  projectId: string | null,
): Promise<void> {
  return invoke("assign_note_to_project", { noteId, projectId });
}

export async function assignNotesToProject(
  noteIds: string[],
  projectId: string | null,
  groupId: string | null = null,
): Promise<void> {
  return invoke("assign_notes_to_project", { noteIds, projectId, groupId });
}

export async function assignFolderToProject(
  folderTarget: string,
  projectId: string | null,
  groupId: string | null = null,
): Promise<number> {
  return invoke("assign_folder_to_project", { folderTarget, projectId, groupId });
}

export async function createProjectGroup(
  projectId: string,
  name: string,
): Promise<ProjectGroup> {
  return invoke("create_project_group", { projectId, name });
}

export async function renameProjectGroup(
  projectId: string,
  groupId: string,
  name: string,
): Promise<void> {
  return invoke("rename_project_group", { projectId, groupId, name });
}

export async function deleteProjectGroup(
  projectId: string,
  groupId: string,
): Promise<void> {
  return invoke("delete_project_group", { projectId, groupId });
}

export async function moveGroupToProject(
  sourceProjectId: string,
  groupId: string,
  targetProjectId: string,
): Promise<void> {
  return invoke("move_group_to_project", {
    sourceProjectId,
    groupId,
    targetProjectId,
  });
}

export async function mergeGroupIntoGroup(
  sourceProjectId: string,
  sourceGroupId: string,
  targetProjectId: string,
  targetGroupId: string,
): Promise<void> {
  return invoke("merge_group_into_group", {
    sourceProjectId,
    sourceGroupId,
    targetProjectId,
    targetGroupId,
  });
}

export async function getSidebarGroupBy(): Promise<SidebarGroupBy> {
  return invoke("get_sidebar_group_by");
}

export async function setSidebarGroupBy(mode: SidebarGroupBy): Promise<void> {
  return invoke("set_sidebar_group_by", { mode });
}

export async function getSidebarSort(): Promise<[SidebarSortBy, SidebarSortDir]> {
  return invoke("get_sidebar_sort");
}

export async function setSidebarSort(
  sortBy: SidebarSortBy,
  sortDir: SidebarSortDir,
): Promise<void> {
  return invoke("set_sidebar_sort", { sortBy, sortDir });
}
