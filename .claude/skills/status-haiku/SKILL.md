---
name: status-haiku
description: Write one haiku (5-7-5) about a subject and answer with it as JSON, its syllables counted, its season word and its mood named. Signal's test skill for structured results (#26); its panel draws the three lines. Use when asked for a "status haiku" or "/status-haiku".
dashboard:
  label: Status haiku
  scope: project
  icon: feather
  inputs:
    - name: subject
      label: Subject
      type: string
      required: false
      default: this dashboard
  result: json
  schema: ./result.schema.json
---

# Status haiku

Write one haiku about the subject given as `subject=…` (if none is given, about "this dashboard": a quiet glass board where a person watches their projects and the Claude sessions working on them).

- Three lines of 5, 7 and 5 syllables. Count each line honestly and report the count you got in `syllables`; don't pad the count to make it fit.
- Lean on one season word (kigo) and name it in `kigo`.
- Name the mood as one of `calm`, `bright`, `stormy`, `hushed`.
- Give it a short `title`.

Don't use tools; nothing needs reading. Answer only with the JSON object that `result.schema.json` describes, for example:

```json
{
  "title": "Night build",
  "lines": [
    { "text": "green checks in the dark", "syllables": 5 },
    { "text": "a branch waits for morning light", "syllables": 7 },
    { "text": "first frost on the glass", "syllables": 5 }
  ],
  "kigo": "first frost",
  "mood": "hushed"
}
```
