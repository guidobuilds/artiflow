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
2. Choose **Properties** at the top right of the canvas, or press I, to see its settings. Change what
   you need: **Text**, **Size**, **Layout** or **Appearance**.
3. To retype text where it sits, double-click it. A small bar lets you change weight, color, links,
   lists and alignment.
4. Use the bar next to the selection to insert a piece, duplicate it or delete it.

**Properties** stays open and follows what you select until you close it. It is closed each time you
open a Design. A value you typed is saved on the element where you typed it, even if you select
something else before pressing Enter. If someone deletes that element while your change is being saved,
the change is dropped and a message tells you.

Your changes save and publish on their own. Open the status button in the top bar to check. If it
reads **Saved and published**, everyone with access sees your version. If it reads **Couldn't save**,
your change is still there: choose **Try again**.

The tool bar at the bottom also has **Undo**, **Redo**, **Artboard**, **Note**, **Pencil**, **Text**,
**Rectangle** and **Add comment**. See [Keyboard shortcuts](/docs/use/shortcuts/).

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
