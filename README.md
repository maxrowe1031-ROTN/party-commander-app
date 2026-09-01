# Party Commander

**An AI event-operations copilot.** A crew of contract-bound AI stage agents
reads an event's program guide and proposes the entity graph that would run
the event — sessions, people, locations, time slots, and how they connect.
**Nothing enters the graph without a human command:** every record is
confidence-routed to auto-accept, review, or hold, and the reviewer's
approve/correct/hold clicks are the pipeline's own commands.

**▶ Live demo:** work a real review queue in one click, no setup —
the *Work the demo queue* button on the app page.

## How it works

```mermaid
flowchart LR
    A[Guide in<br>text · CSV · XLSX · PDF] --> B[parse + chunk<br><i>deterministic</i>]
    B --> C[classify]
    C --> D[extract]
    D --> E[relate]
    E --> F[QC]
    F --> G[normalize + dedupe<br><i>deterministic</i>]
    G --> H{confidence<br>routing}
    H -->|high, clean| I[auto-accept]
    H -->|uncertain, merged,<br>conflicting, suspect| J[review queue]
    H -->|low| K[hold]
    J --> L[human commands:<br>approve · correct · hold]
    L --> M[(entity graph)]
    I --> M
```

Every LLM stage (classify → extract → relate → QC) is schema-contracted:
validated JSON in and out, one repair attempt on failure, then a visible
issue — a bad model response never crashes a run and never silently enters
the graph. Every record carries provenance (the exact source text it came
from), a confidence score, and the prompt version that produced it.
Relationship kinds have enforced type signatures, duplicates merge with
conflicts preserved for review, and human corrections are captured as
calibration data.

The **Studio** (`/studio/`) inspects any stored run through the same public
command/query seams the app uses: per-chunk stage traces with raw model
responses, confidence distributions, routing statistics, threshold controls,
and full replay.

## Running it yourself

The app is fully client-side. The demo queue needs nothing. To run a guide
through the pipeline live, pick a provider on the page:

- **Ollama (local):** `ollama pull llama3.2:3b`, then
  `OLLAMA_ORIGINS="https://*.github.io" ollama serve`
- **Anthropic (paste key):** your key stays in your browser's localStorage
  and is sent only to Anthropic.

## Provenance

Deployed from a private working repository that holds the full development
record — a gated, phase-by-phase build log from birth to ship. Vendored
libraries: SheetJS CE 0.20.3 (Apache-2.0, XLSX parsing) and pdf.js 6.3.289
(Apache-2.0, PDF text extraction); licenses ship alongside in `vendor/`.
