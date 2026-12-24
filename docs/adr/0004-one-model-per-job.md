# One model for Questions and one for Reviews

Each of the two jobs has its own model, from any connected provider or this computer. It extends the two jobs that the
engine already had, and lets a small local model answer questions while a stronger one reviews.

Questions also covers translation, the document tools and Create output. A Create output is read and written by the one
service chosen for Questions, so that a single result is never spread over two companies. While everything runs on this
computer, choosing a service for one job leaves the other one here. An older version knows only one provider for both
jobs: when the two differ, it finds none and stays on this computer.

## Considered options

- **One model for everything:** simpler, but a model that is right for quick questions is rarely right for long reviews.
- **A choice per workspace:** more settings to understand; it can be added later on top of this.
