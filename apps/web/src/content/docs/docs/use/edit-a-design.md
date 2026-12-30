---
title: Edit a Design
description: Move around a Design, change text and layout, add elements and download a screen as a picture.
quadrant: how-to
reader: user
next:
  link: /docs/use/present/
  label: Present your work
---

You need a [Design](/docs/use/designs/) that you own or were given permission to edit. Open it from
your library.

## Move around

Scroll to move across the canvas, and hold Ctrl or Cmd while scrolling to zoom. The zoom controls at
the bottom right include **Fit to screen**. Open **Pages and layers** at the bottom left to switch
pages or choose **Add page**.

## Find a layer

Open **Pages and layers** at the bottom left to see the layers of the selected screen. Indented rows
sit inside the row above them. The first row is the screen itself, followed by what it contains.

Each row starts with its type, such as `Heading`, `Button` or `Text`, followed by a name in quotes when
it has one. The name comes from what people can see on the screen: a heading takes its own text, a button
or link takes its label, and a section or card takes its first heading or first text. When you change
visible text, the layer name follows the new text.

When two or more layers on the same level would have the same type and name, each gets a number after
its name, starting at `1`. Hidden layers stay in the list with `Hidden` before the type, and their
children stay listed under them. When a name is too long for the panel, it is cut with three dots;
hover over the row, or move keyboard focus to it, to see the full name and the element's tag in a
tooltip.

Choose a row to select that layer on the screen. See [Keyboard shortcuts](/docs/use/shortcuts/) for
moving through the list with the keyboard.

## Change something

1. Click a screen name to select the screen, then click inside it to select an element.
2. When you select a screen, an element or several items, a bar of actions appears next to the
   selection. Use it to edit text (Enter), insert a piece, duplicate (Ctrl or Cmd + D), select the
   parent, delete (Del), lock or move a screen, copy its link, download it as a PNG, or bring items to
   the front or send them to the back. Choose **More** when an action does not fit on a narrow screen.
3. Choose **Properties** at the top right of the canvas, or press I, to see the settings of what you
   selected. Change what you need in the sections that apply, such as **Content**, **Typography**,
   **Size**, **Position and size**, **Layout**, **Padding**, **Appearance**, **Stroke**, **Arrange** or
   **Export**.
4. To retype text where it sits, double-click it. A bar lets you change style, bold, italic, color,
   links, alignment, lists and **Done**; on a narrow screen some actions move to **More**.

**Properties** opens only when you ask for it. It never opens by itself when you select something, and
it starts closed each time you open a Design. Once open, it follows what you select until you close it.
A value you typed is saved on the element where you typed it, even if you select something else before
pressing Enter. If someone deletes that element while your change is being saved, the change is
dropped and a message tells you.

Your changes save and publish on their own. Open the status button in the top bar to check. If it
reads **Saved and published**, everyone with access sees your version. If it reads **Couldn't save**,
your change is still there: choose **Try again**.

The tool bar at the bottom also has **Undo**, **Redo**, **Artboard**, **Note**, **Pencil**, **Text**,
**Rectangle** and **Add comment**. **Undo** brings back a deleted element; it does not undo inserting,
duplicating or moving an element. When the editor loads a version that somebody else saved, it clears the
**Undo** and **Redo** history. If you press **Undo** before that version loads, you may see a message that
the artboard changed and the step could not be undone. See [Keyboard shortcuts](/docs/use/shortcuts/).

## What Properties shows

| What you select          | What Properties shows                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An artboard              | **Size** and **Arrange**. A screen also shows **Export**.                                                                                                                       |
| A rectangle              | **Position and size** and **Appearance**.                                                                                                                                       |
| Text or a note           | **Content**, **Typography** and **Position and size**. A note also shows **Annotation**.                                                                                        |
| An image                 | **Image** and **Position and size**.                                                                                                                                            |
| A line                   | **Stroke** and **Position and size**.                                                                                                                                           |
| Several objects          | The settings they share when they are the same type, or **Summary** when they have nothing in common. Reorder or delete them from the bar next to the selection.                |
| An element of a screen   | The sections that apply, such as **Content**, **Typography**, **Size**, **Layout**, **Padding**, **Appearance**, **Export** and **Technical details**.                          |
| A form field             | **Size**, **Padding**, **Appearance**, **Export** and **Technical details**.                                                                                                    |
| Part of a vector graphic | **Size**, **Explanation** and **Technical details**. Properties calls it **Vector part** and says which graphic it belongs to. Use **Explanation** to select the whole graphic. |

On an object drawn in the Design, such as a rectangle, a text, a note, an image or a line,
**Position and size** shows the values, but you change them on the canvas.

On an element of a screen, **From artboard** means the value comes from the screen and you have not
changed it. After you change a value, choose **Reset** to put the original value back, or **Remove**
to clear a fill, border or shadow you added. When several selected objects have different values, the
field says **Mixed**. Some values are shown but cannot be edited here, such as **Gradient**.

In **Content**, press Enter to start a new line. Press Ctrl or Cmd + Enter, or leave the field, to
save.

If a value is not saved, Properties says so. Choose **Try again** to send your value again, or **Use
saved value** to show the saved value. If someone else changed it first, **Use saved value** shows
their version.

## Lock an artboard

Select an artboard, open **Properties** and turn on **Lock artboard** in **Arrange**. While an
artboard is locked, you cannot move it, send it to another page or change anything inside it.

You can still select it, read its values, copy its link, play it and download it. Open **Properties**
and choose **Unlock artboard** to change it again. Viewers, commenters and old versions see values
only.

## Try a screen

Choose **Interact here** above a screen to use its buttons and fields. Press Esc or choose **Stop
interacting** to go back to editing.

## Shared colors and pieces

Open **Pages and layers** and choose **Design system** to edit the colors, type sizes and spacing that
the screens share, and to reuse saved pieces on other screens.

## Download a picture

Select a screen or an element, open **Properties**, then go to **Export** and choose **Download
PNG**.

## Ask your agent instead

```text title="Prompt for your agent"
On my Artiflow design <paste the link>, add a mobile version of <the screen name> next to it,
keeping the same colors and type. Do not change the other screens.
```

Copy the link from the title menu with **Copy link to this artifact**. If your agent cannot open it,
tell it the name of the Design. To go back to an earlier state, see
[Undo a mistake or restore a version](/docs/use/restore-a-version/).
