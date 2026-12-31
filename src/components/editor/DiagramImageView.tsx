import { useCallback, useMemo } from "react";
import { NodeViewWrapper } from "@tiptap/react";
import type { ReactNodeViewProps } from "@tiptap/react";
import { PencilIcon } from "../icons";

/** Extract the local filesystem path from a Tauri asset URL (or plain path). */
function extractLocalPathFromAssetUrl(src: string): string | null {
  if (!src) return null;
  const cleanSrc = src.split("?")[0];
  try {
    const parsed = new URL(cleanSrc);
    if (
      parsed.hostname === "asset.localhost" ||
      parsed.protocol === "asset:"
    ) {
      let decoded = decodeURIComponent(parsed.pathname);
      // Strip leading slash before Windows drive letter (e.g. "/C:/..." -> "C:/...")
      if (/^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      return decoded;
    }
  } catch {
    // Not a URL — might be a direct path
  }
  return cleanSrc;
}

export function DiagramImageView({ node, getPos }: ReactNodeViewProps) {
  const src: string = node.attrs.src || "";
  const alt: string = node.attrs.alt || "";
  const title: string | undefined = node.attrs.title || undefined;

  const diagramInfo = useMemo(() => {
    const localPath = extractLocalPathFromAssetUrl(src);
    if (!localPath) return null;
    const lower = localPath.toLowerCase();
    if (lower.endsWith(".drawio.svg")) {
      return { kind: "drawio" as const, filePath: localPath };
    }
    if (lower.endsWith(".excalidraw.svg")) {
      return { kind: "excalidraw" as const, filePath: localPath };
    }
    return null;
  }, [src]);

  const handleEdit = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!diagramInfo) return;
      const pos = typeof getPos === "function" ? getPos() : undefined;
      window.dispatchEvent(
        new CustomEvent("edit-diagram-image", {
          detail: {
            kind: diagramInfo.kind,
            filePath: diagramInfo.filePath,
            pos,
          },
        }),
      );
    },
    [diagramInfo, getPos],
  );

  if (!diagramInfo) {
    return (
      <NodeViewWrapper as="div" className="my-2">
        <img src={src} alt={alt} title={title} draggable={false} />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="div"
      className="group/diagram relative my-3 rounded-lg border border-border/60 bg-white/95 dark:bg-white/95 p-2 overflow-hidden"
    >
      <button
        type="button"
        contentEditable={false}
        onClick={handleEdit}
        className="opacity-0 group-hover/diagram:opacity-100 transition-opacity absolute top-2 right-2 z-10 inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md bg-bg/95 text-text border border-border shadow-sm hover:bg-bg-muted cursor-pointer"
      >
        <PencilIcon className="w-3.5 h-3.5 stroke-[1.6]" />
        Editar en {diagramInfo.kind === "drawio" ? "Draw.io" : "Excalidraw"}
      </button>
      <img
        src={src}
        alt={alt}
        title={title || "Doble click para editar el diagrama"}
        draggable={false}
        onDoubleClick={handleEdit}
        className="mx-auto max-w-full cursor-pointer !my-0"
      />
    </NodeViewWrapper>
  );
}
