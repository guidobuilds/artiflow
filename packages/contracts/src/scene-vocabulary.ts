export const SCENE_MAX_FRAMES = 200;
export const SCENE_MAX_NODES = 2000;
export const SCENE_MAX_PAGES = 40;
export const SCENE_MAX_GUIDES = 24;
export const SCENE_MAX_DELIVERY_NOTES = 2000;

export const NODE_TYPES = ["rect", "text", "image", "path"] as const;
export const SCENE_ANNOTATION_KINDS = ["title", "note"] as const;
export const DELIVERY_STATUSES = ["approved", "exploratory"] as const;
export const SCENE_GUIDE_KINDS = ["columns", "rows", "grid"] as const;
export const ARTBOARD_MODES = ["fixed", "fluid"] as const;

export const ARTBOARD_OP_CONTENT_MAX_BYTES = 16 * 1024;
export const ARTBOARD_OP_MAX_OPS = 24;
export const INTERIOR_EDIT_MAX_OPS = 24;
export const INTERIOR_INSERT_KINDS = ["text", "stack", "grid", "rect", "link"] as const;
export const INTERIOR_INSERT_POSITIONS = ["before", "after", "into"] as const;

export const DESIGN_MAX_TOKENS = 60;
export const DESIGN_MAX_COMPONENTS = 24;
export const DESIGN_MAX_COMPONENT_ENTRIES = 20;
export const DESIGN_MAX_NAME = 80;
export const DESIGN_TOKEN_KINDS = ["color", "font-size", "spacing"] as const;
