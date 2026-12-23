# Documents never change destination without the user

A document goes online only to a provider the user chose for that job. When a provider fails after the automatic
retries, the task pauses, keeps the finished work and asks. When the code cannot tell which workspace a request belongs
to, it uses local AI, because the workspace may be marked "Keep on this computer".

## Considered options

- **Switch to a backup provider automatically:** tasks would finish unattended, but a document could reach a company the
  user did not choose for it, at a cost they did not see.
