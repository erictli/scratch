import { useCallback, useMemo, useState, memo } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { useNotes } from "../../context/NotesContext";
import { compareNotes } from "../../lib/folderTree";
import { cleanTitle } from "../../lib/utils";
import { FolderNameDialog } from "./FolderNameDialog";
import { AssignProjectSubmenu } from "./AssignProjectSubmenu";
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
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderPlusIcon,
  NoteIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  TrashIcon,
} from "../icons";
import type { NoteMetadata, Project, ProjectGroup } from "../../types/note";

const PROJECT_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
];

const menuItemClass =
  "px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2 rounded-sm";

const menuSeparatorClass = "h-px bg-border my-1";

interface ProjectNoteRowProps {
  note: NoteMetadata;
  depth: number;
  currentProjectId: string | null;
  currentGroupId: string | null;
  projects: Project[];
  isSelected: boolean;
  isMultiSelected: boolean;
  multiSelectedKeys: Set<string>;
  showFolderBadge: boolean;
  isPinned: boolean;
  onNoteClick: (id: string, e: React.MouseEvent) => void;
  onPin: (id: string) => Promise<void>;
  onUnpin: (id: string) => Promise<void>;
  onDuplicate: (id: string) => Promise<void>;
  onDelete: (id: string) => void;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
  onCreateProjectForKeys: (keys: string[]) => void;
}

const ProjectNoteRow = memo(function ProjectNoteRow({
  note,
  depth,
  currentProjectId,
  currentGroupId,
  projects,
  isSelected,
  isMultiSelected,
  multiSelectedKeys,
  showFolderBadge,
  isPinned,
  onNoteClick,
  onPin,
  onUnpin,
  onDuplicate,
  onDelete,
  onAssignSelection,
  onCreateProjectForKeys,
}: ProjectNoteRowProps) {
  const itemKey = `note:${note.id}`;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `proj-note:${note.id}`,
    data: { type: "note", id: note.id, key: itemKey },
  });

  const targetKeys =
    multiSelectedKeys.has(itemKey) && multiSelectedKeys.size > 1
      ? Array.from(multiSelectedKeys)
      : [itemKey];
  const assignLabel =
    targetKeys.length > 1
      ? `Asignar ${targetKeys.length} elementos`
      : "Asignar a proyecto";

  const handleCopyFilepath = useCallback(async () => {
    try {
      const sep = note.folderPath.includes("\\") ? "\\" : "/";
      const rel = note.relPath.replace(/\//g, sep);
      await invoke("copy_to_clipboard", {
        text: `${note.folderPath}${sep}${rel}.md`,
      });
      toast.success("Ruta copiada");
    } catch (error) {
      console.error("Failed to copy filepath:", error);
    }
  }, [note.folderPath, note.relPath]);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={setNodeRef}
          {...attributes}
          {...listeners}
          onClick={(e) => onNoteClick(note.id, e)}
          role="button"
          tabIndex={-1}
          style={{ paddingLeft: `${depth * 12 + 12}px`, paddingRight: "8px" }}
          className={`flex items-center gap-1.5 py-1.5 cursor-pointer rounded-md select-none transition-colors ${
            isDragging
              ? "opacity-40"
              : isMultiSelected
                ? "bg-accent/15 ring-1 ring-accent/40"
                : isSelected
                  ? "bg-bg-muted"
                  : "hover:bg-bg-muted"
          }`}
        >
          {isPinned ? (
            <PinIcon className="w-3.5 h-3.5 stroke-[1.6] fill-current text-text-muted shrink-0" />
          ) : (
            <NoteIcon className="w-3.5 h-3.5 stroke-[1.6] opacity-50 shrink-0" />
          )}
          <span className="text-sm text-text truncate flex-1">
            {cleanTitle(note.title)}
          </span>
          {showFolderBadge && (
            <span
              title={note.folderPath}
              className="text-[10px] text-text-muted/80 bg-bg-muted px-1.5 py-0.5 rounded truncate max-w-20 shrink-0"
            >
              {note.folderName}
            </span>
          )}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
          <AssignProjectSubmenu
            label={assignLabel}
            projects={projects}
            currentProjectId={currentProjectId}
            currentGroupId={currentGroupId}
            onAssign={(pid, gid) => void onAssignSelection(targetKeys, pid, gid)}
            onCreateProject={() => onCreateProjectForKeys(targetKeys)}
          />
          <ContextMenu.Separator className={menuSeparatorClass} />
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => void (isPinned ? onUnpin(note.id) : onPin(note.id))}
          >
            <PinIcon className="w-4 h-4 stroke-[1.6]" />
            {isPinned ? "Unpin" : "Pin"}
          </ContextMenu.Item>
          <ContextMenu.Item
            className={menuItemClass}
            onSelect={() => void onDuplicate(note.id)}
          >
            <CopyIcon className="w-4 h-4 stroke-[1.6]" />
            Duplicate
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItemClass} onSelect={handleCopyFilepath}>
            <CopyIcon className="w-4 h-4 stroke-[1.6]" />
            Copy Filepath
          </ContextMenu.Item>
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

interface ProjectGroupSectionProps {
  project: Project;
  group: ProjectGroup;
  notes: NoteMetadata[];
  allProjects: Project[];
  collapsed: boolean;
  onToggle: () => void;
  selectedNoteId: string | null;
  multiSelectedKeys: Set<string>;
  pinnedIds: Set<string>;
  showFolderBadge: boolean;
  onToggleSelectKey: (key: string, e: React.MouseEvent) => void;
  onNoteClick: (id: string, e: React.MouseEvent) => void;
  onPinNote: (id: string) => Promise<void>;
  onUnpinNote: (id: string) => Promise<void>;
  onDuplicateNote: (id: string) => Promise<void>;
  onDeleteNote: (id: string) => void;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
  onCreateProjectForKeys: (keys: string[]) => void;
  onRenameGroup: (project: Project, group: ProjectGroup) => void;
  onDeleteGroup: (project: Project, group: ProjectGroup) => void;
}

function ProjectGroupSection({
  project,
  group,
  notes,
  allProjects,
  collapsed,
  onToggle,
  selectedNoteId,
  multiSelectedKeys,
  pinnedIds,
  showFolderBadge,
  onToggleSelectKey,
  onNoteClick,
  onPinNote,
  onUnpinNote,
  onDuplicateNote,
  onDeleteNote,
  onAssignSelection,
  onCreateProjectForKeys,
  onRenameGroup,
  onDeleteGroup,
}: ProjectGroupSectionProps) {
  const groupKey = `group:${project.id}::${group.id}`;
  const isMultiSelected = multiSelectedKeys.has(groupKey);

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: groupKey,
    data: {
      type: "group",
      projectId: project.id,
      groupId: group.id,
      name: group.name,
      key: groupKey,
    },
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop-group:${project.id}::${group.id}`,
    data: { type: "group", projectId: project.id, groupId: group.id },
  });

  const targetKeys =
    isMultiSelected && multiSelectedKeys.size > 1
      ? Array.from(multiSelectedKeys)
      : [groupKey];
  const assignLabel =
    targetKeys.length > 1
      ? `Mover ${targetKeys.length} elementos`
      : "Mover grupo a...";

  const handleClick = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.stopPropagation();
      onToggleSelectKey(groupKey, e);
    } else {
      onToggle();
    }
  };

  return (
    <div className={isDragging ? "opacity-40" : ""}>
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
            role="button"
            tabIndex={-1}
            className={`flex items-center gap-1.5 py-1.5 pl-4 pr-2 cursor-pointer rounded-md select-none transition-colors ${
              isOver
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
              {group.name}
            </span>
            <span className="text-[10px] text-text-muted/70 px-1.5 py-0.5 rounded bg-bg-muted shrink-0">
              {notes.length}
            </span>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
            <AssignProjectSubmenu
              label={assignLabel}
              projects={allProjects}
              currentProjectId={project.id}
              currentGroupId={group.id}
              onAssign={(pid, gid) => void onAssignSelection(targetKeys, pid, gid)}
              onCreateProject={() => onCreateProjectForKeys(targetKeys)}
            />
            <ContextMenu.Separator className={menuSeparatorClass} />
            <ContextMenu.Item
              className={menuItemClass}
              onSelect={() => onRenameGroup(project, group)}
            >
              <PencilIcon className="w-4 h-4 stroke-[1.6]" />
              Renombrar grupo
            </ContextMenu.Item>
            <ContextMenu.Item
              className={
                menuItemClass +
                " text-red-500 hover:text-red-500 focus:text-red-500"
              }
              onSelect={() => onDeleteGroup(project, group)}
            >
              <TrashIcon className="w-4 h-4 stroke-[1.6]" />
              Eliminar grupo
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {!collapsed && (
        <div className="flex flex-col gap-0.5 mt-0.5">
          {notes.length === 0 ? (
            <div className="text-xs text-text-muted/50 py-1 pl-9 select-none">
              Grupo vacío
            </div>
          ) : (
            notes.map((note) => (
              <ProjectNoteRow
                key={note.id}
                note={note}
                depth={2}
                currentProjectId={project.id}
                currentGroupId={group.id}
                projects={allProjects}
                isSelected={selectedNoteId === note.id}
                isMultiSelected={multiSelectedKeys.has(`note:${note.id}`)}
                multiSelectedKeys={multiSelectedKeys}
                isPinned={pinnedIds.has(note.id)}
                showFolderBadge={showFolderBadge}
                onNoteClick={onNoteClick}
                onPin={onPinNote}
                onUnpin={onUnpinNote}
                onDuplicate={onDuplicateNote}
                onDelete={onDeleteNote}
                onAssignSelection={onAssignSelection}
                onCreateProjectForKeys={onCreateProjectForKeys}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

interface ProjectSectionProps {
  project: Project | null; // null = Unassigned
  rootNotes: NoteMetadata[];
  groupEntries: Array<{ group: ProjectGroup; notes: NoteMetadata[] }>;
  totalCount: number;
  allProjects: Project[];
  collapsed: boolean;
  collapsedSet: Set<string>;
  onToggle: () => void;
  onToggleKey: (key: string) => void;
  selectedNoteId: string | null;
  multiSelectedKeys: Set<string>;
  pinnedIds: Set<string>;
  showFolderBadge: boolean;
  onToggleSelectKey: (key: string, e: React.MouseEvent) => void;
  onNoteClick: (id: string, e: React.MouseEvent) => void;
  onPinNote: (id: string) => Promise<void>;
  onUnpinNote: (id: string) => Promise<void>;
  onDuplicateNote: (id: string) => Promise<void>;
  onDeleteNote: (id: string) => void;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
  onCreateProjectForKeys: (keys: string[]) => void;
  onCreateGroup?: (project: Project) => void;
  onRenameProject?: (project: Project) => void;
  onDeleteProject?: (project: Project) => void;
  onRenameGroup?: (project: Project, group: ProjectGroup) => void;
  onDeleteGroup?: (project: Project, group: ProjectGroup) => void;
}

function ProjectSection({
  project,
  rootNotes,
  groupEntries,
  totalCount,
  allProjects,
  collapsed,
  collapsedSet,
  onToggle,
  onToggleKey,
  selectedNoteId,
  multiSelectedKeys,
  pinnedIds,
  showFolderBadge,
  onToggleSelectKey,
  onNoteClick,
  onPinNote,
  onUnpinNote,
  onDuplicateNote,
  onDeleteNote,
  onAssignSelection,
  onCreateProjectForKeys,
  onCreateGroup,
  onRenameProject,
  onDeleteProject,
  onRenameGroup,
  onDeleteGroup,
}: ProjectSectionProps) {
  const dropId = project ? `drop-project:${project.id}` : "drop-project:unassigned";
  const { setNodeRef, isOver } = useDroppable({
    id: dropId,
    data: { type: "project", projectId: project ? project.id : null },
  });

  const header = (
    <div
      ref={setNodeRef}
      onClick={onToggle}
      role="button"
      tabIndex={-1}
      className={`flex items-center gap-1.5 py-1.5 px-2 cursor-pointer rounded-md select-none transition-colors ${
        isOver ? "bg-accent/15 ring-1 ring-accent" : "hover:bg-bg-muted"
      }`}
    >
      {collapsed ? (
        <ChevronRightIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted/60 shrink-0" />
      ) : (
        <ChevronDownIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted/60 shrink-0" />
      )}
      {project ? (
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={{ backgroundColor: project.color || "#3b82f6" }}
        />
      ) : null}
      <span className="text-xs font-medium text-text-muted uppercase tracking-wide truncate flex-1">
        {project ? project.name : "Sin proyecto"}
      </span>
      <span className="text-[10px] text-text-muted/70 px-1.5 py-0.5 rounded bg-bg-muted shrink-0">
        {totalCount}
      </span>
    </div>
  );

  return (
    <div className="mb-1">
      {project && onRenameProject && onDeleteProject && onCreateGroup ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>{header}</ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="min-w-44 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
              <ContextMenu.Item
                className={menuItemClass}
                onSelect={() => onCreateGroup(project)}
              >
                <FolderPlusIcon className="w-4 h-4 stroke-[1.6]" />
                Nuevo grupo
              </ContextMenu.Item>
              <ContextMenu.Item
                className={menuItemClass}
                onSelect={() => onRenameProject(project)}
              >
                <PencilIcon className="w-4 h-4 stroke-[1.6]" />
                Renombrar proyecto
              </ContextMenu.Item>
              <ContextMenu.Separator className={menuSeparatorClass} />
              <ContextMenu.Item
                className={
                  menuItemClass +
                  " text-red-500 hover:text-red-500 focus:text-red-500"
                }
                onSelect={() => onDeleteProject(project)}
              >
                <TrashIcon className="w-4 h-4 stroke-[1.6]" />
                Eliminar proyecto
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        header
      )}
      {!collapsed && (
        <div className="flex flex-col gap-0.5 mt-0.5">
          {project &&
            onRenameGroup &&
            onDeleteGroup &&
            groupEntries.map(({ group, notes: grpNotes }) => {
              const gKey = `grp:${project.id}:${group.id}`;
              return (
                <ProjectGroupSection
                  key={group.id}
                  project={project}
                  group={group}
                  notes={grpNotes}
                  allProjects={allProjects}
                  collapsed={collapsedSet.has(gKey)}
                  onToggle={() => onToggleKey(gKey)}
                  selectedNoteId={selectedNoteId}
                  multiSelectedKeys={multiSelectedKeys}
                  pinnedIds={pinnedIds}
                  showFolderBadge={showFolderBadge}
                  onToggleSelectKey={onToggleSelectKey}
                  onNoteClick={onNoteClick}
                  onPinNote={onPinNote}
                  onUnpinNote={onUnpinNote}
                  onDuplicateNote={onDuplicateNote}
                  onDeleteNote={onDeleteNote}
                  onAssignSelection={onAssignSelection}
                  onCreateProjectForKeys={onCreateProjectForKeys}
                  onRenameGroup={onRenameGroup}
                  onDeleteGroup={onDeleteGroup}
                />
              );
            })}

          {rootNotes.map((note) => (
            <ProjectNoteRow
              key={note.id}
              note={note}
              depth={1}
              currentProjectId={project?.id ?? null}
              currentGroupId={null}
              projects={allProjects}
              isSelected={selectedNoteId === note.id}
              isMultiSelected={multiSelectedKeys.has(`note:${note.id}`)}
              multiSelectedKeys={multiSelectedKeys}
              isPinned={pinnedIds.has(note.id)}
              showFolderBadge={showFolderBadge}
              onNoteClick={onNoteClick}
              onPin={onPinNote}
              onUnpin={onUnpinNote}
              onDuplicate={onDuplicateNote}
              onDelete={onDeleteNote}
              onAssignSelection={onAssignSelection}
              onCreateProjectForKeys={onCreateProjectForKeys}
            />
          ))}

          {totalCount === 0 && groupEntries.length === 0 && (
            <div className="text-xs text-text-muted/50 py-1 pl-7 select-none">
              Arrastra notas, carpetas o grupos aquí
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface ProjectsViewProps {
  pinnedIds: Set<string>;
  onDeleteNote: (id: string) => void;
  hideUnassigned?: boolean;
  multiSelectedKeys: Set<string>;
  setMultiSelectedKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
  onAssignSelection: (
    keys: string[],
    projectId: string | null,
    groupId: string | null,
  ) => Promise<void>;
}

export function ProjectsView({
  pinnedIds,
  onDeleteNote,
  hideUnassigned = false,
  multiSelectedKeys,
  setMultiSelectedKeys,
  onAssignSelection,
}: ProjectsViewProps) {
  const {
    notes,
    linkedFolders,
    projects,
    sidebarSortBy,
    sidebarSortDir,
    selectedNoteId,
    selectNote,
    pinNote,
    unpinNote,
    duplicateNote,
    createProject,
    renameProject,
    deleteProject,
    createProjectGroup,
    renameProjectGroup,
    deleteProjectGroup,
  } = useNotes();

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingAssignKeys, setPendingAssignKeys] = useState<string[] | null>(null);
  const [renameTarget, setRenameTarget] = useState<Project | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [createGroupForProject, setCreateGroupForProject] = useState<Project | null>(null);
  const [renameGroupTarget, setRenameGroupTarget] = useState<{
    project: Project;
    group: ProjectGroup;
  } | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<{
    project: Project;
    group: ProjectGroup;
  } | null>(null);

  const toggleSection = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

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

  const handleNoteClick = useCallback(
    (noteId: string, e: React.MouseEvent) => {
      const key = `note:${noteId}`;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setMultiSelectedKeys((prev) => {
          const next = new Set(prev);
          if (selectedNoteId && next.size === 0) {
            next.add(`note:${selectedNoteId}`);
          }
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      } else {
        setMultiSelectedKeys(new Set([key]));
        selectNote(noteId);
      }
    },
    [selectedNoteId, selectNote, setMultiSelectedKeys],
  );

  const notesById = useMemo(() => {
    const map = new Map<string, NoteMetadata>();
    for (const n of notes) map.set(n.id, n);
    return map;
  }, [notes]);

  const { projectData, unassignedNotes } = useMemo(() => {
    const assigned = new Set<string>();
    const sortFn = (a: NoteMetadata, b: NoteMetadata) =>
      compareNotes(a, b, pinnedIds, sidebarSortBy, sidebarSortDir);

    const data = projects.map((proj) => {
      const groupEntries = (proj.groups || []).map((grp) => {
        const gNotes: NoteMetadata[] = [];
        for (const nid of grp.noteIds || []) {
          const meta = notesById.get(nid);
          if (meta) {
            gNotes.push(meta);
            assigned.add(nid);
          }
        }
        gNotes.sort(sortFn);
        return { group: grp, notes: gNotes };
      });

      const rootNotes: NoteMetadata[] = [];
      for (const nid of proj.noteIds || []) {
        const meta = notesById.get(nid);
        if (meta && !assigned.has(nid)) {
          rootNotes.push(meta);
          assigned.add(nid);
        }
      }
      rootNotes.sort(sortFn);

      const totalCount =
        rootNotes.length +
        groupEntries.reduce((acc, g) => acc + g.notes.length, 0);

      return { project: proj, rootNotes, groupEntries, totalCount };
    });

    const unassigned = notes.filter((n) => !assigned.has(n.id)).sort(sortFn);
    return { projectData: data, unassignedNotes: unassigned };
  }, [projects, notes, notesById, pinnedIds, sidebarSortBy, sidebarSortDir]);

  const handleCreateProject = useCallback(
    async (name: string) => {
      const color = PROJECT_COLORS[projects.length % PROJECT_COLORS.length];
      const created = await createProject(name, color);
      if (created && pendingAssignKeys && pendingAssignKeys.length > 0) {
        await onAssignSelection(pendingAssignKeys, created.id, null);
      }
      setPendingAssignKeys(null);
      setCreateOpen(false);
    },
    [createProject, onAssignSelection, pendingAssignKeys, projects.length],
  );

  const handleRenameConfirm = useCallback(
    async (name: string) => {
      if (!renameTarget) return;
      await renameProject(renameTarget.id, name);
      setRenameTarget(null);
    },
    [renameTarget, renameProject],
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteTarget) return;
    await deleteProject(deleteTarget.id);
    setDeleteTarget(null);
  }, [deleteTarget, deleteProject]);

  const handleCreateGroupConfirm = useCallback(
    async (name: string) => {
      if (!createGroupForProject) return;
      await createProjectGroup(createGroupForProject.id, name);
      setCreateGroupForProject(null);
    },
    [createGroupForProject, createProjectGroup],
  );

  const handleRenameGroupConfirm = useCallback(
    async (name: string) => {
      if (!renameGroupTarget) return;
      await renameProjectGroup(
        renameGroupTarget.project.id,
        renameGroupTarget.group.id,
        name,
      );
      setRenameGroupTarget(null);
    },
    [renameGroupTarget, renameProjectGroup],
  );

  const handleDeleteGroupConfirm = useCallback(async () => {
    if (!deleteGroupTarget) return;
    await deleteProjectGroup(
      deleteGroupTarget.project.id,
      deleteGroupTarget.group.id,
    );
    setDeleteGroupTarget(null);
  }, [deleteGroupTarget, deleteProjectGroup]);

  const showFolderBadge = linkedFolders.length > 1;

  return (
    <div className="p-1.5 flex flex-col">
      <div className="flex items-center justify-between px-2 py-1 mb-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted/70">
          Proyectos
        </span>
        <button
          type="button"
          onClick={() => {
            setPendingAssignKeys(null);
            setCreateOpen(true);
          }}
          className="text-xs text-text-muted hover:text-text flex items-center gap-0.5 px-1.5 py-0.5 rounded hover:bg-bg-muted transition-colors cursor-pointer"
          title="Nuevo proyecto"
        >
          <PlusIcon className="w-3.5 h-3.5 stroke-[1.7]" />
          <span>Nuevo</span>
        </button>
      </div>

      {projects.length === 0 ? (
        <div className="px-3 py-2 text-xs text-text-muted/70">
          Crea un proyecto para agrupar notas, grupos y carpetas.
        </div>
      ) : (
        projectData.map(({ project, rootNotes, groupEntries, totalCount }) => (
          <ProjectSection
            key={project.id}
            project={project}
            rootNotes={rootNotes}
            groupEntries={groupEntries}
            totalCount={totalCount}
            allProjects={projects}
            collapsed={collapsed.has(project.id)}
            collapsedSet={collapsed}
            onToggle={() => toggleSection(project.id)}
            onToggleKey={toggleSection}
            selectedNoteId={selectedNoteId}
            multiSelectedKeys={multiSelectedKeys}
            pinnedIds={pinnedIds}
            showFolderBadge={showFolderBadge}
            onToggleSelectKey={handleToggleSelectKey}
            onNoteClick={handleNoteClick}
            onPinNote={pinNote}
            onUnpinNote={unpinNote}
            onDuplicateNote={duplicateNote}
            onDeleteNote={onDeleteNote}
            onAssignSelection={onAssignSelection}
            onCreateProjectForKeys={(keys) => {
              setPendingAssignKeys(keys);
              setCreateOpen(true);
            }}
            onCreateGroup={setCreateGroupForProject}
            onRenameProject={setRenameTarget}
            onDeleteProject={setDeleteTarget}
            onRenameGroup={(p, g) => setRenameGroupTarget({ project: p, group: g })}
            onDeleteGroup={(p, g) => setDeleteGroupTarget({ project: p, group: g })}
          />
        ))
      )}

      {!hideUnassigned && (
        <ProjectSection
          project={null}
          rootNotes={unassignedNotes}
          groupEntries={[]}
          totalCount={unassignedNotes.length}
          allProjects={projects}
          collapsed={collapsed.has("__unassigned__")}
          collapsedSet={collapsed}
          onToggle={() => toggleSection("__unassigned__")}
          onToggleKey={toggleSection}
          selectedNoteId={selectedNoteId}
          multiSelectedKeys={multiSelectedKeys}
          pinnedIds={pinnedIds}
          showFolderBadge={showFolderBadge}
          onToggleSelectKey={handleToggleSelectKey}
          onNoteClick={handleNoteClick}
          onPinNote={pinNote}
          onUnpinNote={unpinNote}
          onDuplicateNote={duplicateNote}
          onDeleteNote={onDeleteNote}
          onAssignSelection={onAssignSelection}
          onCreateProjectForKeys={(keys) => {
            setPendingAssignKeys(keys);
            setCreateOpen(true);
          }}
        />
      )}

      <FolderNameDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onConfirm={handleCreateProject}
        title="Nuevo proyecto"
        description="Ingresa un nombre para organizar tus notas"
        confirmLabel="Crear"
      />

      <FolderNameDialog
        open={!!renameTarget}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        onConfirm={handleRenameConfirm}
        title="Renombrar proyecto"
        description="Ingresa el nuevo nombre del proyecto"
        defaultValue={renameTarget?.name || ""}
        confirmLabel="Guardar"
      />

      <FolderNameDialog
        open={!!createGroupForProject}
        onOpenChange={(open) => {
          if (!open) setCreateGroupForProject(null);
        }}
        onConfirm={handleCreateGroupConfirm}
        title="Nuevo grupo"
        description={`Crear grupo dentro de "${createGroupForProject?.name || ""}"`}
        confirmLabel="Crear"
      />

      <FolderNameDialog
        open={!!renameGroupTarget}
        onOpenChange={(open) => {
          if (!open) setRenameGroupTarget(null);
        }}
        onConfirm={handleRenameGroupConfirm}
        title="Renombrar grupo"
        description="Ingresa el nuevo nombre del grupo"
        defaultValue={renameGroupTarget?.group.name || ""}
        confirmLabel="Guardar"
      />

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar proyecto?</AlertDialogTitle>
            <AlertDialogDescription>
              Solo se eliminará la agrupación del proyecto &ldquo;{deleteTarget?.name}&rdquo;.
              Tus archivos .md no serán borrados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteConfirm}>
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!deleteGroupTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteGroupTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar grupo?</AlertDialogTitle>
            <AlertDialogDescription>
              Las notas del grupo &ldquo;{deleteGroupTarget?.group.name}&rdquo; volverán
              a la raíz del proyecto. No se borrará ningún archivo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteGroupConfirm}>
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
