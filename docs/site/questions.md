# What Jev is asked

Jev never writes code or decides a pass on its own: every request is a set of multiple-choice questions about the
Step's words and the page, and code acts on the answers. This page lists every question and when it is asked.
A replayed Step (from the cassette) asks nothing, except where noted.

```text
Step ──► Intent (once per Step, no page)
          │
          ├─ Action Step (Given/When) ──► per Turn: Turn ──► act ──► repeat until done
          │                                  │ ├─ a field to fill ──► Value
          │                                  │ ├─ a drag ──► Drop
          │                                  │ ├─ Scenario has more lines, after an action ──► Owner
          │                                  │ ├─ a browser dialog is open ──► Dialog
          │                                  │ └─ blocked, and page requests failed ──► Failure
          │
          └─ Check (Then) ──► quotes no value, earlier Steps did ──► Recall
                              Assess (each time the page changes) ──► code compares
                                 └─ --judge-all, code cannot decide ──► Assess with evidence ──► code verifies
```

A page too large for one request is first cut into sections, and Jev picks the sections that matter for the Step
(**Sections**). Over 255 candidates, a question is asked in batches and the likeliest of each batch are kept.

| Request | Questions | Asked when |
|---|---|---|
| **Intent** | Which words are the quoted value; for an action: an attempt that may be refused, checkbox on/off, a browser navigation, a key press, clearing a field; for a check: must a list match exactly | Once per Step, before the page is read. Stored in the cassette. |
| **Turn** | Which element to use next; how (click, type, select, press…); is every action of the Step done | Each Turn of an Action Step, until done. |
| **Value** | Which of the Step's quoted values (or none) goes into this field | A field is chosen, unless the Step quotes nothing to type (then the field is cleared). |
| **Drop** | Which element to drop the dragged one onto | A drag. |
| **Owner** | Which line of the Scenario the next element serves | After an action, in a Scenario of several lines: another line means this Step is over. |
| **Dialog** | Accept, dismiss, or which value to type in a prompt | A browser dialog is open. |
| **Failure** | Which failed request (5xx, no response) was for what the Step needs | An Action Step is blocked and requests failed. Never stored. |
| **Recall** | Which value from an earlier Step the check refers to | A check quotes no value and earlier Steps did ("the name should be the one I entered"). |
| **Assess** | Kind of check (text, value, state, subjective); does it say "not"; do its words name an area; the subject element; the area; the required state | A check, each time the page has changed. Code compares the page against the answers. |
| **Assess, `--judged`** | The above, plus: does the page satisfy the check (yes/no with a probability) | Only a subjective check uses the verdict. Never stored. |
| **Assess, `--judge-all`** | The verdict, and the subject question becomes: which elements show what decides the check | Only when code's own reading is `AMBIGUOUS` or `UNVERIFIABLE` (or evidence is still missing when the page is idle). Never stored. |

## `--judge-all`: a verdict with evidence

Code reads a check first. When it cannot decide (a phrasing it has no rule for, like "every row should show
"English" in the Language column", or a state the page does not expose), Jev is asked for a verdict and for the
elements that show it. The verdict stands only where code verifies it:

- A pass needs evidence: the elements Jev names (carrying 80% together) contain the quoted values, or are in the
  required state. Otherwise the check is `AMBIGUOUS`, never a pass.
- The fail of a "should not appear" check needs the value in the evidence.
- A fail saying a value is missing stands as Jev's: absence has no element to show.

Results are `JUDGED_PASSED` / `JUDGED_FAILED`. On labelled cases (`scripts/bench-judged.ts`) the evidence check removes
every confident wrong pass of Jev's bare verdict (10-16% on near misses and flipped states). The evidence question
replaces the subject question, so the extra Assess request is the same size as a normal one (p50 0.2 s); it is made
only for checks code cannot decide.
