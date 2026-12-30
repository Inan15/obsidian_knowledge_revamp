# Knowledge Revamp (`KR-plugin`)

An Obsidian plugin that turns plain Markdown notes into a structured **Rules → Objectives → Guiding Questions** knowledge graph — with **cross-rule abstraction matching**, **per-component question loops**, and **live Graph View filtering**.

Built with a strict *File over App* philosophy: there is **no shadow database**. Everything lives in standard Markdown, YAML frontmatter, and `[[wikilinks]]`, so Obsidian's native editor, Backlinks, and Graph View keep working even if you disable the plugin.

> **Heads up:** This was originally built for my own personal engineering/learning workflow, so the structure is intentionally opinionated. Feel free to use it as-is, fork it, or borrow ideas from it!

---

## The Mental Model (in 60 seconds)

Instead of connecting notes with vague links, every note has one clear job inside three folders:

| Folder | Role | Key fields |
| :--- | :--- | :--- |
| `rules/` | Hard pass/fail constraints (invariants) | `id`, `parents`, `rule_list` |
| `guidingQuestions/` | Reusable question sets to think through a problem | `id`, `parents`, `questions` |
| `objective/` | Problems / goals you are solving under a Rule set | `id`, `parents`, `rulesId`, `guidingQuestion`, `objective`, `systemDecomposition`, `concept_alias`, `parameters` |

### Quick example
1. **Create a Rule** (`rules/design.Safety.md`) with invariants like `"Must fail safely"`.
2. **Create a Guiding Question set** (`guidingQuestions/review.Core.md`) with questions like `"What breaks first under load?"`.
3. **Create an Objective** (`objective/bike.Frame.md`) linked to that Rule and Guiding Question set, with optional `systemDecomposition` components (e.g. `frame, weld, bolt`).
   - The plugin automatically appends the **Rule Checklist** (inherited up the Rule's parent chain) followed by an `Explanation` section.
   - It also appends the **Guiding Questions** loop — **once per component** if `systemDecomposition` is set (or flat if empty).
4. **Extend** notes to build a tree/DAG:
   - Child notes inherit their parent's `id` (`parents[0]` = primary lineage).
   - Rule and Guiding Question pickers automatically filter to **descendants** of the parent's Rule / Guiding Question set.
5. **Discover Abstractions:** If two Objectives share the same `concept_alias` across **unrelated Rule trees** (no shared ancestor Rule), they appear in the **Abstractions** tab so you can unify them — or dismiss the suggestion.

---

## Features

- **Clean creation & extension UI**
  - Click the **`file-plus`** button next to New note in the File Explorer, the **`Create KR file`** button on Obsidian's New tab screen, or use the Command Palette.
  - Searchable fuzzy pickers for Rules, Guiding Questions, and extending any existing note across the vault.
  - Automatic `id.title.md` filenames and `[[wikilink]]` references.
  - **Change rule set and guiding questions** command safely updates links later — it deletes *empty/unanswered* orphaned questions while **always keeping** questions you've answered or added notes to.
- **Guiding Questions radio options**
  - Every appended question gets 3 mutually exclusive radio-style checkboxes: **Skip**, **Incomplete** *(default)*, and **Answer**.
  - **Skip** strikes through the question heading and moves it to the end of its section (or file).
  - Bottom **status bar** shows **`Hide skipped (N)`** / **`Restore skipped (N)`** to collapse skipped blocks into a reversible `<details>` block inside the note.
- **KR Overview sidebar** *(layers icon on the left ribbon)*
  - **Incomplete:** lists every Objective with incomplete, unanswered, or not-yet-appended questions (`file : count`). Click any question to jump directly to its heading.
  - **Abstractions:** surfaces shared `concept_alias` matches across disjoint rule trees. Automatically disappears once both Rules share a common ancestor, or click **`×`** to dismiss (persisted in `data.json`, with a restore option).
  - **Errors:** flags missing required fields, duplicate root IDs, manual ID edits, and broken `rulesId` links.
- **Native Graph View filter toolbar**
  - Floating toolbar inside Obsidian's Graph View to toggle **Objectives**, **Rules**, and **Guiding questions** live.
  - **`Focus root…`** isolates one root note and its descendants (while letting you toggle linked Rules / Guiding Questions on or off).
  - Automatically manages `Orphans` while filtering and restores your setting on **Reset**.
- **2-column Properties table & Simplified view**
  - Scoped CSS renders Properties on KR notes as a clean 2-column table with locked key names.
  - Toggle **`Simple view` / `Full view`** from the bottom status bar (or command palette) to show only `objective`, `systemDecomposition`, `concept_alias`, and `rulesId` on Objective notes.
- **ID safety & refactoring**
  - CSS seatbelt disables accidental edits to `id` in the Properties panel.
  - Manual YAML edits trigger a **`ChangeID`** prompt offering **Revert ID** or **Refactor ID** (warns that refactoring turns the note into a new root, clears `parents`, updates `parents[0]` descendants' IDs and title prefixes, and renames via `fileManager.renameFile()` so Obsidian updates all `[[wikilinks]]`).

---

## Commands

| Command | Description |
| :--- | :--- |
| **Create new rule** | Create a root Rule note in `rules/` |
| **Extend current rule** | Create a child Rule inheriting the active Rule's `id` |
| **Create new guiding question set** | Create a root Guiding Question note in `guidingQuestions/` |
| **Extend current guiding question set** | Create a child Guiding Question note |
| **Create new objective** | Create a root Objective note in `objective/` |
| **Extend current objective** | Create a child Objective with descendant-filtered pickers |
| **Change objective rule and guiding questions** | Re-link an Objective's Rule / GQ sets with safe pruning |
| **Open KR sidebar** | Open/reveal the **KR overview** panel in the right dock |
| **Rebuild KR indexes** | Rescan `objective/` and `rules/` and refresh counts |
| **Toggle simplified view** | Switch Objective Properties between Simple and Full view |
| **Refactor ID (make root)** | Split the active note into a new root ID and rename primary children |

---

## Installation

> **Requirements:** Obsidian Desktop **1.7.2+** (uses `Vault.getFolderByPath`, `FileManager.processFrontMatter`, and `Workspace.revealLeaf`).

### Option 1: From a GitHub Release (easiest)
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest Release on this repository.
2. Place them inside your vault at:
   ```text
   <YourVault>/.obsidian/plugins/KR-plugin/
   ```
3. Reload Obsidian, then enable **Knowledge Revamp** under **Settings → Community plugins**.

### Option 2: Build from source
Requires **Node.js 18+**.

```powershell
git clone https://github.com/Inan15/obsidian_knowledge_revamp.git
cd obsidian_knowledge_revamp
npm install
npm run build
```

Then copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/KR-plugin/` and enable **Knowledge Revamp** in **Settings → Community plugins**.

---

## Suggested Setup
- **Graph View color groups** make the framework click instantly:
  - `path:rules` → muted red
  - `path:objective` → warm gold
  - `path:guidingQuestions` → sage green
- **Themes that pair well:** **Tokyo Night**, **Minimal (Flexoki)**, **Border**, or **Catppuccin Mocha** (all styles use Obsidian's native CSS variables).
- **Obsidian link setting:** keep **Settings → Files and links → Automatically update internal links** enabled so ID refactors and file renames update `[[wikilinks]]` automatically.

---

## License

See [LICENSE](LICENSE).
