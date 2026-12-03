# How it works

Decisium runs each Step in a real browser. The work is split in two:

<div class="legend"><span class="actor jev">Jev</span> the model: only picks answers from lists it is given. <span class="actor code">Code</span> reads the page, clicks, types and compares text.</div>

Jev never writes selectors and never decides on its own that a check passed.

## An action Step

`When I add a todo "Buy milk"`

<div class="flow">
<div class="node code"><span class="actor code">Code</span>Reads the page as a list of elements</div>
<div class="arrow">→</div>
<div class="node jev"><span class="actor jev">Jev</span>Picks one: which element, and what to do with it</div>
<div class="arrow">→</div>
<div class="node code"><span class="actor code">Code</span>Does it in the browser</div>
</div>
<div class="loop">↻ Repeats until the Step is done: Jev says the action it picks is the last, or nothing is left</div>

Here Jev picks the textbox "What needs to be done?" and "type"; code types "Buy milk".

With each pick Jev also says whether it is the last action the Step asks for. If it is, the Step ends once code has
done it, and the page is not judged again: a `Then` after it checks what the app did. An action that opens a dialog, a
menu or a list goes on, since Jev could not see what it opened.

## A check Step

`Then "Buy milk" should appear in the todo list`

<div class="flow">
<div class="node code"><span class="actor code">Code</span>Reads the page</div>
<div class="arrow">→</div>
<div class="node jev"><span class="actor jev">Jev</span>Says what the check means: what kind (text, value, state), "not" or not, which element or area</div>
<div class="arrow">→</div>
<div class="node code"><span class="actor code">Code</span>Looks for "Buy milk" in that list</div>
<div class="arrow">→</div>
<div class="node result">PASSED or ASSERTION_FAILED</div>
</div>

If the list is still loading, code waits and looks again.

## Not sure? No guess

| Result | When |
|---|---|
| `AMBIGUOUS` | Jev is unsure: two "Save" buttons, a check that can be read two ways. |
| `UNVERIFIABLE` | What the check needs never appeared on the page. |

## The second run

<div class="flow">
<div class="node"><b>First run</b>Jev's answers are saved to <code>&lt;feature&gt;.cassette.json</code></div>
<div class="arrow">→</div>
<div class="node"><b>Next runs</b>Answers are replayed: no model, fast</div>
<div class="arrow">→</div>
<div class="node"><b>Page changed?</b>An action's target is found again by Jev, and the repair is proposed for approval</div>
</div>

A replayed check reads the element it recorded: a wrong value is `ASSERTION_FAILED`. A check whose recorded element is
no longer on the page is resolved again like an action's target: live with a key, `UI_CHANGED` without one.

## Other questions, only when needed

| Situation | Jev is asked |
|---|---|
| Any Step, once | Which words are values to type or look for |
| A field to fill | Which of the quoted values goes in it |
| A browser dialog opens | Accept, dismiss, or what to type |
| A drag | Where to drop |
| A check quotes no value | Which value from an earlier Step it means |
| A Step is blocked and page requests failed | Which failed request mattered |
| A Scenario of several Steps | Is the next element for this Step or a later one |

Steps Decisium knows on its own (`I press Escape`, `I go back`) ask nothing. `decisium run -v` prints every answer.

## Letting Jev judge

With `--judged`, Jev decides the checks code cannot: subjective ones (`the article should be well written`) and
phrasings code has no rule for (`every row should show "English" in the Language column`):

<div class="flow">
<div class="node code"><span class="actor code">Code</span>Can't decide the check, or what it needs never appeared</div>
<div class="arrow">→</div>
<div class="node jev"><span class="actor jev">Jev</span>Says pass or fail, and which elements show it</div>
<div class="arrow">→</div>
<div class="node code"><span class="actor code">Code</span>Checks those elements really show it</div>
<div class="arrow">→</div>
<div class="node result">JUDGED_PASSED, JUDGED_FAILED, or AMBIGUOUS if they don't</div>
</div>

Code verifies what can be seen: a quoted value in those elements, a control's state, a "should not appear" value
nowhere on the page. A fail saying a value is missing, and a subjective check, rest on Jev's answer. Tables are never
judged. This costs a second request, only for the checks code cannot decide (about 7% in real runs).
