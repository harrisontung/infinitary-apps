# A task's branch through a move off the home

What the home holds of a task on another computer is the task's branch in its repository here (`docs/helper.md`, "Moving a task off a computer that is out of reach").
A task that moves off the home already has that branch here, so the removal of its old copy takes the folder and keeps the branch (`ComputerMoves.retireMovedSource`, `keepBranch`).

- **Why the removal keeps it.**
  The removal runs beside the task's first turn on the other computer, whose end brings the branch home (`CrewTurns.afterTurn`).
  The two share no queue, so a removal that deleted the branch could delete it once it had arrived, or while it arrived, which the home then refused as a branch that was someone else's.
  The home then held none of the task's commits until its next turn there ended, and refused to move it off that computer once it was out of reach.
- **Until a turn there ends.**
  The home holds the commit the task left with, so a move off a computer out of reach continues from that one.
- **Brought home once the folder is gone.**
  Git refuses to replace a branch a folder has checked out, so a first turn that committed and ended before the removal could not bring its commits here.
  The home asks for the branch again right after the removal, beside the move, which never waits for that computer's answer.
- **Another folder in the copy's place.**
  The removal leaves a folder that is not the task's own,
  and drops git's notes on the copy that stood there,
  which would hold the branch checked out and refuse it each time it comes home (`WorkspaceService.leaveFolder`).
- **When it goes.**
  The branch goes as the home's copy of any task on another computer does: when the task closes and its copy there goes (`PlacedCopies.retiredHere`).
