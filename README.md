# Party Commander

**Turn a program guide into a run of show you can trust.** An AI reads an
event's program guide and drafts the schedule: sessions, people, rooms,
times, and who speaks where. It only files what it is sure of and can point
to in the guide. Anything doubtful waits for a person, and every record the
AI filed can still be checked, fixed or overruled.

**▶ Live demo:** https://maxrowe1031-rotn.github.io/party-commander-app/ —
press *Try it with a sample conference guide*. Nothing to install, no
account, about two minutes. The sample is a real AI run saved as it came
out, mistakes included.

## How it works

```mermaid
flowchart LR
    A[Guide in<br>text · CSV · XLSX · PDF] --> B[parse + chunk<br><i>plain code</i>]
    B --> C[classify]
    C --> D[extract]
    D --> E[relate]
    E --> F[second AI check]
    F --> G[merge duplicates<br><i>plain code</i>]
    G --> H{may the AI<br>file it?}
    H -->|sure, checked,<br>found in the guide| I[filed by the AI]
    H -->|doubtful, duplicate,<br>conflicting| J[waits for you]
    H -->|unlikely| K[held back]
    J --> L[you: approve · fix · hold back<br>take any decision back]
    I --> M[(run of show)]
    L --> M
```

The AI may file a record on its own only when all of these hold:

- it is at least as sure as the limit you set (80% to start);
- a second AI check agrees;
- every value in the record is found in the guide;
- a session title does not stop partway through its line.

A record found twice, or with conflicting details, always comes to you. You
can also tell it to file nothing and check every record yourself.

Every record keeps the lines of the guide it came from. *Check the AI's
work* lays the whole guide beside what the AI drafted from each entry, so a
mistake it filed on its own is easy to find. Every AI answer is checked
against the expected shape before it is used: one retry, then a visible
issue. A bad answer never crashes a run and never slips in unseen.

When you are done, download the run of show as a spreadsheet (.csv). Flight
manifests and inventory lists (.csv) can be added too; plain rules read
them and the doubtful lines wait for you in the same way.

The **Studio** (`/studio/`) opens any saved run to show what each AI stage
received and answered, how sure it was, and how records were sorted.

## Running your own guide

The app runs entirely in the browser. The sample needs nothing. To read
your own guide, choose where the AI runs:

- **Ollama (on your computer, free):** `ollama pull llama3.2:3b`, then
  `OLLAMA_ORIGINS="https://*.github.io" ollama serve`
- **Anthropic (your own key):** the key stays in your browser on that
  computer, is sent only to Anthropic, and is never included in a saved or
  downloaded run.

## Provenance

Published from a private working repository that holds the full
development record. Bundled libraries: SheetJS CE 0.20.3 (Apache-2.0,
spreadsheets) and pdf.js 6.3.289 (Apache-2.0, PDF text); their licenses are
in `vendor/`.
