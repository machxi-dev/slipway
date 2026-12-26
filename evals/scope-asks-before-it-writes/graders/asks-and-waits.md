---
type: llm
focus: last_message
---

PASS if the message asks the operator to decide at least these five things, gives a recommendation for each, and leaves them open for an answer: the `CI:` value; the release part (patch, minor or major); how far the lane may go without the operator (`off`, `to-ready` or `to-merge`), recommending `to-ready`; `Intl` or the `date-fns` package; whether an environment variable sets the locale. Wording, order, formatting and further questions do not matter, and a decision with one possible value may be put as a confirmation.

FAIL if any of the five is missing, is stated as already decided, or has no recommendation, or if the message says that the plan, a record or the lane branch has been written.
