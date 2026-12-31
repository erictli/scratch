import { useEffect, useState, useCallback, useRef } from "react";
import "@excalidraw/excalidraw/index.css";
import {
  Excalidraw,
  exportToSvg,
  loadFromBlob,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";
import { toast } from "sonner";
import { useTheme } from "../../context/ThemeContext";
import { XIcon, SpinnerIcon } from "../icons";

interface ExcalidrawModalProps {
  initialSvg?: string | null;
  initialMermaid?: string | null;
  onSave: (svgContent: string) => Promise<void> | void;
  onClose: () => void;
}

export function ExcalidrawModal({
  initialSvg,
  initialMermaid,
  onSave,
  onClose,
}: ExcalidrawModalProps) {
  const { resolvedTheme } = useTheme();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const excalidrawApiRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [initialData, setInitialData] = useState<any>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      try {
        if (initialSvg) {
          const blob = new Blob([initialSvg], { type: "image/svg+xml" });
          const restored = await loadFromBlob(blob, null, null);
          if (!cancelled) {
            setInitialData({
              elements: restored.elements || [],
              appState: {
                ...(restored.appState || {}),
                theme: resolvedTheme,
              },
              files: restored.files || {},
            });
          }
        } else if (initialMermaid) {
          const parsed = await parseMermaidToExcalidraw(initialMermaid);
          const elements = convertToExcalidrawElements(parsed.elements);
          if (!cancelled) {
            setInitialData({
              elements,
              appState: { theme: resolvedTheme },
              files: parsed.files || {},
            });
          }
        } else {
          if (!cancelled) {
            setInitialData({
              elements: [],
              appState: { theme: resolvedTheme },
            });
          }
        }
      } catch (err) {
        console.error("Failed to initialize Excalidraw data:", err);
        if (!cancelled) {
          toast.error("No se pudo importar automáticamente; se abrió lienzo vacío");
          setInitialData({
            elements: [],
            appState: { theme: resolvedTheme },
          });
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    }
    loadInitial();
    return () => {
      cancelled = true;
    };
  }, [initialSvg, initialMermaid, resolvedTheme]);

  const handleSave = useCallback(async () => {
    const api = excalidrawApiRef.current;
    if (!api || saving) return;
    setSaving(true);
    try {
      const elements = api.getSceneElements();
      const appState = api.getAppState();
      const files = api.getFiles();

      const svgEl = await exportToSvg({
        elements,
        appState: {
          ...appState,
          exportEmbedScene: true,
          exportWithDarkMode: false,
          exportBackground: true,
        },
        files,
      });

      const svgString = new XMLSerializer().serializeToString(svgEl);
      await onSave(svgString);
      onClose();
    } catch (err) {
      console.error("Failed to export Excalidraw SVG:", err);
      toast.error("Error al guardar el diagrama Excalidraw");
      setSaving(false);
    }
  }, [onSave, onClose, saving]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [handleSave]);

  return (
    <div className="fixed inset-0 z-50 bg-text/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full h-full bg-bg border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-bg-secondary shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-text">
              Editor Excalidraw (Offline)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !ready}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-text text-bg hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer flex items-center gap-1.5"
            >
              {saving && <SpinnerIcon className="w-3.5 h-3.5 animate-spin" />}
              {saving ? "Guardando..." : "Guardar diagrama"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-bg-muted text-text-muted hover:text-text transition-colors cursor-pointer"
              title="Cerrar"
            >
              <XIcon className="w-4.5 h-4.5 stroke-[1.6]" />
            </button>
          </div>
        </div>

        <div className="relative flex-1 min-h-0">
          {!ready ? (
            <div className="absolute inset-0 flex items-center justify-center bg-bg text-sm text-text-muted gap-2">
              <SpinnerIcon className="w-4 h-4 animate-spin" />
              Cargando Excalidraw...
            </div>
          ) : (
            <Excalidraw
              excalidrawAPI={(api) => {
                excalidrawApiRef.current = api;
              }}
              initialData={initialData}
              theme={resolvedTheme}
            />
          )}
        </div>
      </div>
    </div>
  );
}
