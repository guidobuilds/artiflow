import { Extension, type Editor } from "@tiptap/core";

export const applyLink = (editor: Editor): void => {
  const value = window.prompt("Link URL (empty to remove)", editor.getAttributes("link").href ?? "https://");
  if (value === null) return;
  if (value === "") editor.chain().focus().unsetLink().run();
  else editor.chain().focus().setLink({ href: value }).run();
};

export const applyImage = (editor: Editor): void => {
  const value = window.prompt("Image URL", "https://");
  if (value === null || value.trim() === "") return;
  editor.chain().focus().setImage({ src: value }).run();
};

export const linkShortcut = () =>
  Extension.create({
    name: "documentLinkShortcut",
    addKeyboardShortcuts() {
      return {
        "Mod-k": () => {
          if (!this.editor.isEditable) return false;
          applyLink(this.editor);
          return true;
        },
      };
    },
  });
