# Case study: letting a cloud model read company mail without showing it who wrote

> Results from a real mailbox are missing: no pilot has taken place. The places for them are marked **to be measured**.

## The problem

A small company gets more mail than its people can sort. A language model could say which messages matter today and draft the replies. But mail is full of names, phone numbers, bank details and sometimes health. Sending that to a cloud provider is, for many European companies, not acceptable.

## What we could not change

- Personal data must not leave the company's server, also not in logs or error reports.
- Pattern matching is not enough. "I'm 47 and live in Rome" identifies people too.
- The server has no graphics card and accepts no connections from the internet.
- Nobody wants software that sends mail on its own.

## The approach

Between Gmail and the model stands one line that only sanitized text crosses.

1. A message is fetched and held in memory only.
2. Three local steps look for personal data: patterns with checksums, a small model that finds names, and a small language model for details in context.
3. Names become stable tokens such as `[PERSON_1]`, so that the model can still follow who said what. Ages and places become broader: "in their 40s".
4. The first step runs again over the result. If anything is found, or any step failed, nothing is stored and no model sees the message.
5. The model gets the sanitized text and returns a category, a priority, a summary and, where needed, a draft.
6. Real names return only in the owner's own mailbox, or when somebody entitled to it presses Reveal, which is recorded.

The line is not only a rule. In the code, text that may go to a cloud model has its own type, and only the sanitizer can make it, so a mistake does not compile.

## Decisions that cost something

| Decision | What it gives | What it costs |
|---|---|---|
| Stop when in doubt | No raw text gets out through a crash or timeout | Some messages have to be read by hand |
| Tokens instead of blanks | Useful summaries and drafts | A vault with the real values, which must be guarded and expire |
| Own server for each company | Data stays with the client | Each client has something to run |
| Order numbers stay visible | Models can refer to an order | They count as misses in our strict measurement |
| Row rules in the database | A bug in the dashboard cannot show a colleague's mail | Harder to write and test |
| No drafts with bank details | A stranger's mail cannot trick a draft into repeating them | The owner sometimes has to fill them in |

## Results

On invented mail, English and Italian, without the third step, on combinations the detectors were not tuned on:

| | English | Italian |
|---|---|---|
| Names, numbers and addresses hidden | 99.3% | 99.3% |
| Hidden values that had to be hidden | 94.9% | 92.8% |

The first version hid 98.2% and 97.8%. The gap came from names that the model had labelled as companies and that were then dropped. Finding that took reading the misses one by one, not a better model.

| On real mail | Result |
|---|---|
| Names, numbers and addresses hidden | to be measured |
| Right category and priority | to be measured |
| Cost per 1,000 messages, by model | to be measured |
| Time from arrival to label | to be measured |

In a pilot, people check a sample of their own messages in the dashboard. Their answers are stored as numbers inside the company, and only the totals go into this table.

## What we would do next

Measure on real mail before anything else. Then Outlook, since many companies do not use Gmail, and a way for a company to define its own categories.
