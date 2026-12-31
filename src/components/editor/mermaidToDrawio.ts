import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatLabelHtml(text: string): string {
  return escapeXml(text.replace(/\r\n/g, "\n")).replace(/\n/g, "&lt;br&gt;");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SkeletonEl = Record<string, any>;

/**
 * Convert Mermaid diagram code into native Draw.io <mxfile> XML with editable
 * vertices, labels, and connected edges — no manual copy/paste needed.
 * Returns null if the Mermaid diagram cannot be converted to vector shapes.
 */
export async function mermaidToDrawioXml(
  mermaidCode: string,
): Promise<string | null> {
  const trimmed = mermaidCode.trim();
  if (!trimmed) return null;

  const parsed = await parseMermaidToExcalidraw(trimmed);
  const elements: SkeletonEl[] = (parsed?.elements || []) as SkeletonEl[];

  // Filter out pure fallback raster/svg image nodes if there are no vector shapes
  const vectorElements = elements.filter((el) => el.type !== "image");
  if (vectorElements.length === 0) {
    return null;
  }

  // Compute bounding box so all coordinates are shifted cleanly into positive space
  let minX = Infinity;
  let minY = Infinity;
  for (const el of vectorElements) {
    if (typeof el.x === "number" && el.x < minX) minX = el.x;
    if (typeof el.y === "number" && el.y < minY) minY = el.y;
  }
  const offsetX = Number.isFinite(minX) ? 40 - minX : 40;
  const offsetY = Number.isFinite(minY) ? 40 - minY : 40;

  let nextId = 2;
  const idMap = new Map<string, string>();

  const vertices: SkeletonEl[] = [];
  const edges: SkeletonEl[] = [];

  for (const el of vectorElements) {
    if (el.type === "arrow" || el.type === "line") {
      edges.push(el);
    } else {
      const cellId = `cell-${nextId++}`;
      if (el.id) {
        idMap.set(String(el.id), cellId);
      }
      vertices.push({ ...el, __cellId: cellId });
    }
  }

  const cells: string[] = [
    '<mxCell id="0"/>',
    '<mxCell id="1" parent="0"/>',
  ];

  // Emit shapes / text first so edge source/target references are always valid
  for (const el of vertices) {
    const cellId: string = el.__cellId;
    const x = Math.round((Number(el.x) || 0) + offsetX);
    const y = Math.round((Number(el.y) || 0) + offsetY);
    const w = Math.max(24, Math.round(Number(el.width) || 120));
    const h = Math.max(20, Math.round(Number(el.height) || 48));

    const labelText =
      el.type === "text"
        ? String(el.text ?? "")
        : String(el.label?.text ?? "");
    const value = formatLabelHtml(labelText);

    const styleParts: string[] = [];
    if (el.type === "diamond") {
      styleParts.push("rhombus", "whiteSpace=wrap", "html=1");
    } else if (el.type === "ellipse") {
      styleParts.push("ellipse", "whiteSpace=wrap", "html=1");
    } else if (el.type === "text") {
      styleParts.push(
        "text",
        "html=1",
        "strokeColor=none",
        "fillColor=none",
        "align=center",
        "verticalAlign=middle",
        "whiteSpace=wrap",
      );
    } else {
      // rectangle / container
      styleParts.push("rounded=1", "whiteSpace=wrap", "html=1", "arcSize=10");
    }

    if (el.strokeStyle === "dashed" || el.strokeStyle === "dotted") {
      styleParts.push("dashed=1");
    }
    if (el.backgroundColor && el.backgroundColor !== "transparent") {
      styleParts.push(`fillColor=${escapeXml(String(el.backgroundColor))}`);
    } else if (el.bgColor && el.bgColor !== "transparent") {
      styleParts.push(`fillColor=${escapeXml(String(el.bgColor))}`);
    }
    if (el.strokeColor && el.type !== "text") {
      styleParts.push(`strokeColor=${escapeXml(String(el.strokeColor))}`);
    }

    const style = `${styleParts.join(";")};`;
    cells.push(
      `<mxCell id="${cellId}" value="${value}" style="${style}" vertex="1" parent="1">` +
        `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/>` +
        `</mxCell>`,
    );
  }

  // Emit edges / arrows
  for (const el of edges) {
    const cellId = `cell-${nextId++}`;
    const labelText = String(el.label?.text ?? "");
    const value = formatLabelHtml(labelText);

    const sourceId = el.start?.id ? idMap.get(String(el.start.id)) : undefined;
    const targetId = el.end?.id ? idMap.get(String(el.end.id)) : undefined;

    const styleParts: string[] = [
      "edgeStyle=orthogonalEdgeStyle",
      "rounded=1",
      "orthogonalLoop=1",
      "jettySize=auto",
      "html=1",
    ];

    if (el.strokeStyle === "dashed" || el.strokeStyle === "dotted") {
      styleParts.push("dashed=1");
    }
    if (el.strokeColor) {
      styleParts.push(`strokeColor=${escapeXml(String(el.strokeColor))}`);
    }

    if (el.type === "line") {
      styleParts.push("endArrow=none", "startArrow=none");
    } else {
      if (el.startArrowhead) {
        styleParts.push("startArrow=classic");
      }
      if (el.endArrowhead === null) {
        styleParts.push("endArrow=none");
      } else {
        styleParts.push("endArrow=classic");
      }
    }

    const style = `${styleParts.join(";")};`;

    if (sourceId && targetId) {
      cells.push(
        `<mxCell id="${cellId}" value="${value}" style="${style}" edge="1" parent="1" source="${sourceId}" target="${targetId}">` +
          `<mxGeometry relative="1" as="geometry"/>` +
          `</mxCell>`,
      );
    } else {
      const baseX = (Number(el.x) || 0) + offsetX;
      const baseY = (Number(el.y) || 0) + offsetY;
      const pts: Array<[number, number]> = Array.isArray(el.points)
        ? el.points
        : [
            [0, 0],
            [Number(el.width) || 80, Number(el.height) || 0],
          ];
      const first = pts[0] || [0, 0];
      const last = pts[pts.length - 1] || [80, 0];
      const sx = Math.round(baseX + first[0]);
      const sy = Math.round(baseY + first[1]);
      const tx = Math.round(baseX + last[0]);
      const ty = Math.round(baseY + last[1]);

      cells.push(
        `<mxCell id="${cellId}" value="${value}" style="${style}" edge="1" parent="1">` +
          `<mxGeometry relative="1" as="geometry">` +
          `<mxPoint x="${sx}" y="${sy}" as="sourcePoint"/>` +
          `<mxPoint x="${tx}" y="${ty}" as="targetPoint"/>` +
          `</mxGeometry>` +
          `</mxCell>`,
      );
    }
  }

  return (
    `<mxfile><diagram id="mermaid-import" name="Page-1">` +
    `<mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100">` +
    `<root>${cells.join("")}</root>` +
    `</mxGraphModel></diagram></mxfile>`
  );
}
