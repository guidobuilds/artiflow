---
title: Download or import files
description: Save a Doc as a file, or bring a file you already have into Artiflow.
quadrant: how-to
reader: user
next:
  link: /docs/use/your-account/
  label: Your account
---

You can download a Doc as a file, and start a new Doc from a file you already have.

## Download a Doc

Open the Doc, switch to the tab you want, open the menu on its title and choose **Export**. Then pick a format:

- **Markdown**, for other writing tools. Some layout and table settings are not kept.
- **Word document (.docx)**, to keep editing in Word.
- **HTML document (.html)**, a single file that opens in any browser.
- **Plain text (.txt)**.
- **PDF**, to print or send.

The download holds the current tab only, as it looks now. You do not need to publish first. Comments, suggestions and sections your agent has not finished are left out.

Pages, Designs and Decks have no **Export**. In a Design, you can select a screen, open **Properties** and choose **Download PNG** to save it as a picture.

## Import a file

1. In the library, choose **New**, then **Import document**.
2. Pick a Markdown, text, HTML or CSV file, up to 1 MiB. A table from a CSV file can have up to 500 rows and 32 columns, with up to 4,000 characters in a cell.
3. The new Doc opens in the editor. Read it through, because some things do not carry over.

Pictures linked from other websites are not imported. A Markdown file that contains one is refused, and an HTML file loses it.

Word and PDF files cannot be imported. Save them as Markdown or text first, or give the file to your agent:

```text title="Prompt for your agent"
Read the file <file name> and create an Artiflow Doc from it.
Keep the headings and tables. Give me the link when it is ready.
```

Replace `<file name>` with your file, and make sure your agent can read it. It needs to be [connected to Artiflow](/docs/use/connect-your-agent/).
