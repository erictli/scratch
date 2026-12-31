import * as ContextMenu from "@radix-ui/react-context-menu";
import { ChevronRightIcon, PlusIcon } from "../icons";
import type { Project } from "../../types/note";

const menuItemClass =
  "px-3 py-1.5 text-sm text-text cursor-pointer outline-none hover:bg-bg-muted focus:bg-bg-muted flex items-center gap-2 rounded-sm";

const menuSeparatorClass = "h-px bg-border my-1";

interface AssignProjectSubmenuProps {
  label?: string;
  projects: Project[];
  currentProjectId?: string | null;
  currentGroupId?: string | null;
  onAssign: (projectId: string | null, groupId: string | null) => void;
  onCreateProject?: () => void;
  showRemove?: boolean;
}

export function AssignProjectSubmenu({
  label = "Asignar a proyecto",
  projects,
  currentProjectId = null,
  currentGroupId = null,
  onAssign,
  onCreateProject,
  showRemove = true,
}: AssignProjectSubmenuProps) {
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={menuItemClass + " justify-between"}>
        <span className="truncate">{label}</span>
        <ChevronRightIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted shrink-0" />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent className="min-w-48 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
          {projects.map((p) =>
            p.groups && p.groups.length > 0 ? (
              <ContextMenu.Sub key={p.id}>
                <ContextMenu.SubTrigger className={menuItemClass + " justify-between"}>
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: p.color || "#3b82f6" }}
                    />
                    <span className="truncate">{p.name}</span>
                  </span>
                  <ChevronRightIcon className="w-3.5 h-3.5 stroke-[1.6] text-text-muted shrink-0" />
                </ContextMenu.SubTrigger>
                <ContextMenu.Portal>
                  <ContextMenu.SubContent className="min-w-44 bg-bg border border-border rounded-md shadow-lg py-1 z-50">
                    <ContextMenu.Item
                      className={menuItemClass}
                      onSelect={() => onAssign(p.id, null)}
                    >
                      <span className="flex-1 truncate">Raíz de {p.name}</span>
                      {currentProjectId === p.id && !currentGroupId && (
                        <span className="text-xs text-text-muted">✓</span>
                      )}
                    </ContextMenu.Item>
                    <ContextMenu.Separator className={menuSeparatorClass} />
                    {p.groups.map((g) => (
                      <ContextMenu.Item
                        key={g.id}
                        className={menuItemClass}
                        onSelect={() => onAssign(p.id, g.id)}
                      >
                        <span className="flex-1 truncate">{g.name}</span>
                        {currentProjectId === p.id && currentGroupId === g.id && (
                          <span className="text-xs text-text-muted">✓</span>
                        )}
                      </ContextMenu.Item>
                    ))}
                  </ContextMenu.SubContent>
                </ContextMenu.Portal>
              </ContextMenu.Sub>
            ) : (
              <ContextMenu.Item
                key={p.id}
                className={menuItemClass}
                onSelect={() => onAssign(p.id, null)}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: p.color || "#3b82f6" }}
                />
                <span className="flex-1 truncate">{p.name}</span>
                {currentProjectId === p.id && !currentGroupId && (
                  <span className="text-xs text-text-muted">✓</span>
                )}
              </ContextMenu.Item>
            ),
          )}

          {projects.length === 0 && !onCreateProject && (
            <div className="px-3 py-1.5 text-xs text-text-muted">
              No hay proyectos creados
            </div>
          )}

          {onCreateProject && (
            <>
              {projects.length > 0 && (
                <ContextMenu.Separator className={menuSeparatorClass} />
              )}
              <ContextMenu.Item className={menuItemClass} onSelect={onCreateProject}>
                <PlusIcon className="w-3.5 h-3.5 stroke-[1.6]" />
                Nuevo proyecto...
              </ContextMenu.Item>
            </>
          )}

          {showRemove && (currentProjectId || projects.length > 0) && (
            <>
              <ContextMenu.Separator className={menuSeparatorClass} />
              <ContextMenu.Item
                className={menuItemClass + " text-text-muted"}
                onSelect={() => onAssign(null, null)}
              >
                Quitar de proyecto
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  );
}
