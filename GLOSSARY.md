# Glossary

One name for each important thing, used in the code, the interface and conversation.

| Name | Meaning | Avoid |
|---|---|---|
| **Workspace** | A set of documents with their notes, reviews and settings | project, folder |
| **Skill** | Written guidance that shapes how the AI answers, reviews and creates. A workspace uses up to three | category, profile (still the name of the storage module and of the `/api/profiles` address) |
| **Note category** | The kind of a note: risk, query, clarification, action or info | tag (tags are free text) |
| **Finding** | One result of a review, with an exact quote and its location | issue, comment |
| **Segment** | A piece of a document with its location; the unit that search and citations use | chunk |
| **Skill mode / Doc Only** | Answers with extra knowledge from the chosen skills, shown apart / answers strictly from the document. Skill mode is `category` in stored answers | category mode |
| **Job** | One of the two uses of AI that have their own model: **Questions** (`fast` in the code; also translation, tools and Create output) and **Reviews** (`review`). The code also calls a background task a job (`jobs.py`) | role |
| **Provider** | A company whose online AI answers with the user's own key | service, vendor |
| **Custom address** | A provider the user adds by its address, following the OpenAI format | endpoint |
| **Local AI** | Models that run on this computer | offline mode |
| **Keep on this computer** | A workspace setting: only local AI, whatever else is chosen (`local_only` in the code) | private mode |
| **Package** | One ZIP file that carries workspaces to other people | export file |
