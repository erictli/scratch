import { Extension } from "@tiptap/core";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

const LIST_NODE_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const ITEM_NODE_TYPES = new Set(["listItem", "taskItem"]);

function findListItemDepth(
  $pos: { depth: number; node: (d: number) => ProseMirrorNode },
): number {
  for (let d = $pos.depth; d > 0; d--) {
    if (ITEM_NODE_TYPES.has($pos.node(d).type.name)) {
      return d;
    }
  }
  return -1;
}

/**
 * Indent ONLY the single list item where the cursor is located (when selection is collapsed).
 * Any nested sub-items of that item stay at their original hierarchy level instead of
 * being pushed deeper along with their parent.
 */
function sinkSingleListItem(editor: TiptapEditor): boolean {
  const { state, view } = editor;
  const { selection } = state;

  // If the user explicitly selected a range (multiple items), let default sinkListItem handle all selected items
  if (!selection.empty) {
    if (editor.can().sinkListItem("listItem")) {
      return editor.commands.sinkListItem("listItem");
    }
    if (editor.can().sinkListItem("taskItem")) {
      return editor.commands.sinkListItem("taskItem");
    }
    return false;
  }

  const $from = selection.$from;
  const itemDepth = findListItemDepth($from);
  if (itemDepth < 2) return false;

  const listDepth = itemDepth - 1;
  const parentList = $from.node(listDepth);
  if (!LIST_NODE_TYPES.has(parentList.type.name)) return false;

  const currItem = $from.node(itemDepth);
  const indexInList = $from.index(listDepth);

  // Cannot indent the very first item in a list (no previous sibling to nest under)
  if (indexInList === 0) return true;

  // Split currItem's children into own content (non-list) and nested list items
  const ownChildren: ProseMirrorNode[] = [];
  const detachedSubItems: ProseMirrorNode[] = [];

  currItem.forEach((child) => {
    if (LIST_NODE_TYPES.has(child.type.name)) {
      child.forEach((subItem) => {
        detachedSubItems.push(subItem);
      });
    } else {
      ownChildren.push(child);
    }
  });

  // If there are no nested sub-items, standard sinkListItem affects only this single item
  if (detachedSubItems.length === 0) {
    return editor.commands.sinkListItem(currItem.type.name);
  }

  const prevItem = parentList.child(indexInList - 1);
  const currItemPos = $from.before(itemDepth);
  const prevItemPos = currItemPos - prevItem.nodeSize;
  const currItemEnd = currItemPos + currItem.nodeSize;

  // Cursor offset relative to the start of currItem's content
  const cursorOffset = $from.pos - (currItemPos + 1);

  const newCurrItem = currItem.type.create(currItem.attrs, ownChildren);
  const itemsToNest = [newCurrItem, ...detachedSubItems];

  // Append itemsToNest into prevItem's trailing list (if same type) or create a new sublist
  const prevChildren: ProseMirrorNode[] = [];
  prevItem.forEach((child) => prevChildren.push(child));

  const lastPrevChild = prevChildren[prevChildren.length - 1];
  let newCurrItemPosInPrev: number;

  if (lastPrevChild && lastPrevChild.type === parentList.type) {
    const mergedSubItems: ProseMirrorNode[] = [];
    lastPrevChild.forEach((c) => mergedSubItems.push(c));
    const existingSubContentSize = lastPrevChild.content.size;
    mergedSubItems.push(...itemsToNest);
    const updatedSubList = parentList.type.create(
      lastPrevChild.attrs,
      mergedSubItems,
    );
    prevChildren[prevChildren.length - 1] = updatedSubList;

    // Position of newCurrItem inside updatedPrevItem:
    // prevItem opening (1) + all children before lastPrevChild + lastPrevChild opening (1) + existingSubContentSize
    let offsetBeforeLast = 0;
    for (let i = 0; i < prevChildren.length - 1; i++) {
      offsetBeforeLast += prevChildren[i].nodeSize;
    }
    newCurrItemPosInPrev = 1 + offsetBeforeLast + 1 + existingSubContentSize;
  } else {
    let offsetBeforeNewList = 0;
    for (const c of prevChildren) {
      offsetBeforeNewList += c.nodeSize;
    }
    const newSubList = parentList.type.create(parentList.attrs, itemsToNest);
    prevChildren.push(newSubList);
    // prevItem opening (1) + existing children + newSubList opening (1)
    newCurrItemPosInPrev = 1 + offsetBeforeNewList + 1;
  }

  const updatedPrevItem = prevItem.type.create(prevItem.attrs, prevChildren);

  const tr = state.tr.replaceWith(prevItemPos, currItemEnd, updatedPrevItem);
  const newCursorPos = Math.min(
    tr.doc.content.size,
    prevItemPos + newCurrItemPosInPrev + 1 + cursorOffset,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(newCursorPos)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Outdent ONLY the single list item where the cursor is located (when selection is collapsed).
 * When multiple items are selected, outdents all selected items.
 */
function liftSingleListItem(editor: TiptapEditor): boolean {
  const { state } = editor;
  const { selection } = state;

  const $from = selection.$from;
  const itemDepth = findListItemDepth($from);
  if (itemDepth < 2) return false;

  const currItem = $from.node(itemDepth);
  return editor.commands.liftListItem(currItem.type.name);
}

/**
 * TipTap extension that binds Tab / Shift-Tab inside lists so that when the cursor
 * is collapsed on a single item, only that item changes hierarchy level.
 */
export const SingleItemListKeymap = Extension.create({
  name: "singleItemListKeymap",
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        const $from = this.editor.state.selection.$from;
        if (findListItemDepth($from) === -1) return false;
        return sinkSingleListItem(this.editor);
      },
      "Shift-Tab": () => {
        const $from = this.editor.state.selection.$from;
        if (findListItemDepth($from) === -1) return false;
        return liftSingleListItem(this.editor);
      },
    };
  },
});

/**
 * Insert parsed Markdown JSON into the editor while preserving the receiving list's
 * hierarchy level when the cursor is inside a list item.
 * Returns true if handled via list-aware insertion, false to fall back to default.
 */
export function insertParsedMarkdownInList(
  editor: TiptapEditor,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parsedDoc: any,
): boolean {
  const { state, view } = editor;
  const $from = state.selection.$from;
  const itemDepth = findListItemDepth($from);
  if (itemDepth === -1) return false;

  const receivingItemType = $from.node(itemDepth).type;
  const docContent = parsedDoc?.content;
  if (!Array.isArray(docContent) || docContent.length === 0) return false;

  // Case 1: Parsed markdown is a single paragraph -> insert its inline content directly
  if (docContent.length === 1 && docContent[0]?.type === "paragraph") {
    const inlineContent = docContent[0].content || [];
    if (inlineContent.length === 0) return true;
    editor.commands.insertContent(inlineContent);
    return true;
  }

  // Case 2: Parsed markdown is a single top-level list -> merge items at the SAME level
  if (
    docContent.length === 1 &&
    LIST_NODE_TYPES.has(docContent[0]?.type) &&
    Array.isArray(docContent[0].content) &&
    docContent[0].content.length > 0
  ) {
    try {
      const schema = state.schema;
      const rawItems = docContent[0].content;

      // Convert each pasted top-level item to match the receiving list's item type (listItem vs taskItem)
      const pmItems: ProseMirrorNode[] = rawItems.map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (rawItem: any) => {
          const normalized =
            receivingItemType.name === "taskItem"
              ? {
                  ...rawItem,
                  type: "taskItem",
                  attrs: { checked: rawItem.attrs?.checked ?? false },
                }
              : {
                  ...rawItem,
                  type: "listItem",
                  attrs: undefined,
                };
          return schema.nodeFromJSON(normalized);
        },
      );

      if (pmItems.length === 0) return true;

      const firstItem = pmItems[0];
      const lastItem = pmItems[pmItems.length - 1];
      const openStart =
        firstItem.firstChild && firstItem.firstChild.isTextblock ? 2 : 1;
      const openEnd =
        lastItem.lastChild && lastItem.lastChild.isTextblock ? 2 : 1;

      const slice = new Slice(Fragment.from(pmItems), openStart, openEnd);
      const tr = state.tr.replaceSelection(slice);
      view.dispatch(tr.scrollIntoView());
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Unwrap a pasted ProseMirror Slice when pasting an HTML list (e.g. from browser/Word)
 * into an existing list item so it merges at the SAME hierarchy level instead of nesting deeper.
 */
export function transformPastedSliceForList(
  slice: Slice,
  $from: { depth: number; node: (d: number) => ProseMirrorNode },
): Slice {
  const itemDepth = findListItemDepth($from);
  if (itemDepth === -1) return slice;

  // Strip redundant outer single-child list -> single-child item -> nested list wrappers
  let content = slice.content;
  let openStart = slice.openStart;
  let openEnd = slice.openEnd;

  while (
    content.childCount === 1 &&
    content.firstChild &&
    LIST_NODE_TYPES.has(content.firstChild.type.name) &&
    content.firstChild.childCount === 1
  ) {
    const onlyItem = content.firstChild.firstChild;
    if (
      onlyItem &&
      ITEM_NODE_TYPES.has(onlyItem.type.name) &&
      onlyItem.childCount === 1 &&
      onlyItem.firstChild &&
      LIST_NODE_TYPES.has(onlyItem.firstChild.type.name)
    ) {
      content = onlyItem.content;
      openStart = Math.max(0, openStart - 2);
      openEnd = Math.max(0, openEnd - 2);
    } else {
      break;
    }
  }

  // Only unwrap when the slice wraps a single top-level list node
  if (
    content.childCount === 1 &&
    content.firstChild &&
    LIST_NODE_TYPES.has(content.firstChild.type.name)
  ) {
    const listNode = content.firstChild;
    if (listNode.childCount === 0) return slice;

    // If a single partial textblock was copied from inside a list (openStart >= 2 & single item with single textblock),
    // paste it strictly as inline content so it never creates nested list markers.
    if (
      listNode.childCount === 1 &&
      openStart >= 2 &&
      openEnd >= 2 &&
      listNode.firstChild &&
      ITEM_NODE_TYPES.has(listNode.firstChild.type.name) &&
      listNode.firstChild.childCount === 1 &&
      listNode.firstChild.firstChild?.isTextblock
    ) {
      return new Slice(listNode.firstChild.firstChild.content, 0, 0);
    }

    const receivingItemType = $from.node(itemDepth).type;
    const normalizedItems: ProseMirrorNode[] = [];

    listNode.forEach((item) => {
      if (item.type === receivingItemType) {
        normalizedItems.push(item);
      } else if (ITEM_NODE_TYPES.has(item.type.name)) {
        const attrs =
          receivingItemType.name === "taskItem"
            ? { checked: Boolean(item.attrs?.checked) }
            : null;
        normalizedItems.push(receivingItemType.create(attrs, item.content));
      } else {
        normalizedItems.push(item);
      }
    });

    if (normalizedItems.length === 0) return slice;
    const first = normalizedItems[0];
    const last = normalizedItems[normalizedItems.length - 1];
    const mergedOpenStart =
      first.firstChild && first.firstChild.isTextblock ? 2 : 1;
    const mergedOpenEnd =
      last.lastChild && last.lastChild.isTextblock ? 2 : 1;

    return new Slice(
      Fragment.from(normalizedItems),
      mergedOpenStart,
      mergedOpenEnd,
    );
  }

  return slice;
}

/**
 * Unwrap redundant outer list/listItem wrappers from a ProseMirror Fragment so copying
 * from deeply nested lists never produces `1. 1. 1. 1. ...` prefixes.
 * - If only part of a single list item is selected, unwraps all the way to the inline textblock
 *   so it copies/pastes as plain/inline text (not a list).
 * - If an entire list item (or multiple items) is selected, strips only the outer single-child
 *   list wrappers above the selected level so it copies as a clean top-level list.
 */
export function serializeSliceForClipboard(
  editor: TiptapEditor,
  slice: Slice,
): string {
  const fallback = slice.content.textBetween(0, slice.content.size, "\n\n");
  const manager = editor.storage.markdown?.manager;
  if (!manager) return fallback;

  const { $from, $to } = editor.state.selection;
  const inListItem = findListItemDepth($from) !== -1;

  let content = slice.content;

  if (inListItem) {
    const isSingleBlock = $from.sameParent($to);
    const isPartialItem =
      isSingleBlock &&
      ($from.parentOffset > 0 || $to.parentOffset < $from.parent.content.size);

    if (isPartialItem) {
      // Unwrap all list/listItem wrappers down to the innermost textblock
      while (
        content.childCount === 1 &&
        content.firstChild &&
        (LIST_NODE_TYPES.has(content.firstChild.type.name) ||
          ITEM_NODE_TYPES.has(content.firstChild.type.name))
      ) {
        content = content.firstChild.content;
      }
    } else {
      // Strip redundant outer single-child list -> single-child item -> nested list layers
      while (
        content.childCount === 1 &&
        content.firstChild &&
        LIST_NODE_TYPES.has(content.firstChild.type.name) &&
        content.firstChild.childCount === 1
      ) {
        const onlyItem = content.firstChild.firstChild;
        if (
          onlyItem &&
          ITEM_NODE_TYPES.has(onlyItem.type.name) &&
          onlyItem.childCount === 1 &&
          onlyItem.firstChild &&
          LIST_NODE_TYPES.has(onlyItem.firstChild.type.name)
        ) {
          content = onlyItem.content;
        } else {
          break;
        }
      }
    }
  }

  try {
    const doc = editor.schema.topNodeType.create(null, content);
    return manager.serialize(doc.toJSON());
  } catch {
    return fallback;
  }
}
