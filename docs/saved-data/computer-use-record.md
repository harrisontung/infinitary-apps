# The computer use record

`computer-use/record.json` in the app's data folder holds which app each task uses and an action still unanswered (`docs/computer-use.md`, "One owner"); `ComputerUseRecord` is its only writer.
A file that is missing, unreadable or of another version reads as no task using an app.
An older build never reads the folder.
The format revision stays at 1.
