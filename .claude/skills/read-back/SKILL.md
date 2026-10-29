---
name: read-back
description: Read a written request and its screenshots back, as JSON - quote each paragraph exactly and say what each picture shows. Signal's test skill for long text and image inputs (#104). Use when asked to "read back" a request or "/read-back".
allowed-tools:
  - Read
dashboard:
  label: Read back
  scope: project
  icon: mirror
  inputs:
    - name: request
      label: Request
      type: text
      required: true
      maxLength: 8000
    - name: shots
      label: Screenshots
      type: images
      max: 4
  result: json
  schema: ./result.schema.json
---

# Read back

Proves that paragraphs and pictures reach a skill intact. You are given:

- `request=…`: the request. A short one-line request comes JSON-quoted. A longer one comes as `request=@<path>`: **Read that file**, and take its contents, exactly as written, as the request.
- `shots=[…]`: optional, a JSON list of absolute paths to images. **Read each one** and look at it.

Answer with the JSON object `result.schema.json` describes:

- `paragraphs`: the request split at blank lines, each paragraph quoted **exactly**, character for character (keep quotes, punctuation and line breaks inside a paragraph).
- `images`: one entry per path, in order: the `path` as given, and `shows`, one or two sentences on what the picture actually shows (text you can read in it, its layout, its colours). If an image can't be read, say so in `shows`; don't guess.
- `heard`: one sentence saying what the request asks for, in your own words, using what the pictures show.

Read nothing else and change nothing. Answer only with the JSON.
