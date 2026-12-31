import { useEffect, useRef, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { useTheme } from "../../context/ThemeContext";
import { mermaidToDrawioXml } from "./mermaidToDrawio";
import { XIcon, CopyIcon, SpinnerIcon } from "../icons";

const EMPTY_MXFILE =
  '<mxfile><diagram id="diagram-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

function decodeSvgDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return dataUrl;
  const header = dataUrl.slice(0, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  if (header.includes(";base64")) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }
  return decodeURIComponent(payload);
}

interface DrawioModalProps {
  initialSvg?: string | null;
  initialMermaid?: string | null;
  onSave: (svgContent: string) => Promise<void> | void;
  onClose: () => void;
}

export function DrawioModal({
  initialSvg,
  initialMermaid,
  onSave,
  onClose,
}: DrawioModalProps) {
  const { resolvedTheme } = useTheme();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeReady, setIframeReady] = useState(false);
  const [resolvedXml, setResolvedXml] = useState<string | null>(
    initialSvg ? initialSvg : initialMermaid ? null : EMPTY_MXFILE,
  );
  const [mermaidFallback, setMermaidFallback] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadedRef = useRef(false);

  const iframeSrc = `https://embed.diagrams.net/?embed=1&proto=json&spin=1&libraries=1&ui=min&dark=${
    resolvedTheme === "dark" ? "1" : "0"
  }`;

  const handleCopyMermaid = useCallback(() => {
    if (!initialMermaid) return;
    invoke("copy_to_clipboard", { text: initialMermaid })
      .then(() => toast.success("Código Mermaid copiado al portapapeles"))
      .catch(() => toast.error("No se pudo copiar"));
  }, [initialMermaid]);

  // Automatically convert Mermaid code into native Draw.io XML on open
  useEffect(() => {
    if (initialSvg || !initialMermaid) return;
    let cancelled = false;
    mermaidToDrawioXml(initialMermaid)
      .then((xml) => {
        if (cancelled) return;
        if (xml) {
          setResolvedXml(xml);
          setMermaidFallback(false);
        } else {
          setResolvedXml(EMPTY_MXFILE);
          setMermaidFallback(true);
          invoke("copy_to_clipboard", { text: initialMermaid }).catch(() => {});
        }
      })
      .catch((err) => {
        console.error("Failed to convert Mermaid to Draw.io XML:", err);
        if (cancelled) return;
        setResolvedXml(EMPTY_MXFILE);
        setMermaidFallback(true);
        invoke("copy_to_clipboard", { text: initialMermaid }).catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [initialSvg, initialMermaid]);

  // Send the load message once BOTH the iframe is initialized AND the XML is ready
  useEffect(() => {
    if (!iframeReady || !resolvedXml || loadedRef.current) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    loadedRef.current = true;
    win.postMessage(
      JSON.stringify({
        action: "load",
        xml: resolvedXml,
        autosave: 0,
      }),
      "*",
    );
  }, [iframeReady, resolvedXml]);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (typeof event.data !== "string" || !event.data.startsWith("{")) return;

      let msg: { event?: string; xml?: string; data?: string };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      const win = iframeRef.current?.contentWindow;
      if (!win) return;

      if (msg.event === "init") {
        setIframeReady(true);
      } else if (msg.event === "save") {
        setSaving(true);
        win.postMessage(
          JSON.stringify({
            action: "export",
            format: "xmlsvg",
            xml: msg.xml,
            spinKey: "saving",
          }),
          "*",
        );
      } else if (msg.event === "export" && msg.data) {
        try {
          const svg = decodeSvgDataUrl(msg.data);
          await onSave(svg);
          onClose();
        } catch (err) {
          console.error("Failed to save Draw.io diagram:", err);
          toast.error("Error al guardar el diagrama Draw.io");
          setSaving(false);
        }
      } else if (msg.event === "exit") {
        onClose();
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onSave, onClose]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const loading = !iframeReady || !resolvedXml;

  return (
    <div className="fixed inset-0 z-50 bg-text/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full h-full bg-bg border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-bg-secondary shrink-0 gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-text">Editor Draw.io</span>
            {saving && (
              <span className="text-xs text-text-muted flex items-center gap-1">
                <SpinnerIcon className="w-3.5 h-3.5 animate-spin" />
                Guardando...
              </span>
            )}
          </div>
          {mermaidFallback && initialMermaid && (
            <div className="flex items-center gap-2 text-xs text-text-muted bg-bg-muted px-2.5 py-1 rounded-md min-w-0">
              <span className="truncate">
                Este tipo de diagrama Mermaid se copió al portapapeles: usa <strong>+ → Avanzado → Mermaid</strong>
              </span>
              <button
                type="button"
                onClick={handleCopyMermaid}
                className="inline-flex items-center gap-1 text-text hover:opacity-80 font-medium shrink-0 cursor-pointer"
              >
                <CopyIcon className="w-3.5 h-3.5 stroke-[1.6]" />
                Copiar
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-bg-muted text-text-muted hover:text-text transition-colors cursor-pointer shrink-0"
            title="Cerrar (Esc)"
          >
            <XIcon className="w-4.5 h-4.5 stroke-[1.6]" />
          </button>
        </div>

        <div className="relative flex-1 min-h-0">
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-bg z-10 text-sm text-text-muted gap-2">
              <SpinnerIcon className="w-4 h-4 animate-spin" />
              Cargando diagrama en Draw.io...
            </div>
          )}
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            title="Draw.io Editor"
            className="w-full h-full border-0"
          />
        </div>
      </div>
    </div>
  );
}
