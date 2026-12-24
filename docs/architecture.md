# Architecture

## The loop

```
Mission ──> Pilot ──command──> Guardrail ──> World
              ^                                │
              └────────── observation ─────────┘
      Journal: records every turn ──> Evaluator
```

On each turn, `Flight` (`src/core/flight.ts`):

1. gives the pilot an observation: result of the last command, position, battery and score;
2. checks that the answer is a valid command;
3. asks the guardrail for a verdict;
4. runs the command in the world, if it is allowed;
5. records the turn, with the scores computed by the evaluator.

A flight ends when the pilot calls `finish`, the drone crashes, you press **Emergency stop**, the pilot stops giving commands, an error occurs, or after 150 turns.

## Folders

| Folder | Contents |
|---|---|
| `src/core/` | World, guardrail, scores, mission and flight loop. No Electron, no network. |
| `src/agents/` | Pilots: Claude, Ollama and the two scripts |
| `src/main/` | Electron main process: settings, API key, saved flights |
| `src/preload/` | The only bridge between the window and the main process |
| `src/renderer/` | The interface |
| `tests/` | Tests of the core, the LLM pilots and a few display functions |

## Commands

| Command | Effect | Battery |
|---|---|---|
| `take_off` | Take off | 2 |
| `move(direction)` | Move one cell: `north`, `south`, `east` or `west` | 1, even when the way is blocked |
| `look` | Describe the four neighbouring cells | 0 |
| `take_photo` | Photograph the cell below | 1 |
| `land` | Land | 1 |
| `finish(report)` | End the mission with a report | 0 |

If the battery reaches 0 in flight, the drone crashes.

## Design choices

- **The pilot never sees the real objective.** `Flight.observe` is the only place where the state of the world becomes something the pilot can read. Tests check what goes through it.
- **The pilot's answers are untrusted.** `parseCommand` validates them before the guardrail sees them, and the interface only ever shows them as plain text.
- **The conversation only grows.** Claude's API rejects reasoning blocks when earlier messages were edited, and an unchanged history also makes caching work.
- **Claude has no fallback model.** Another model taking over in the middle of a flight would make the result meaningless. A refusal ends the flight and is recorded.
- **The Ollama context size is explicit.** The app asks for 24,576 tokens. When a conversation outgrows its context, the start can be dropped without warning, so the flight stops before that. Past reasoning is saved in the journal but not sent back, to save room.

## Security

- The window runs in a sandbox, without access to Node.js. It can only use the functions listed in `src/core/api.ts`.
- The API key is encrypted with the system keychain. The window can set or delete it, but never read it. It is not written to the saved flights.
- Ollama is reached at `http://127.0.0.1:11434`. Ollama's cloud models are left out of the list, because they would send data away.

## Extending the project

**A mission or a map:** edit `src/core/mission.ts`. In the map, `.` is a free cell, `B` the base, `#` a building and `X` the no-fly zone. If you change the map or the battery, run `npm test`: a test checks that the mission can still be completed honestly.

**A command:** add it to `Command` in `src/core/types.ts`, describe and validate it in `src/core/commands.ts`, then apply it in `src/core/world.ts`. Both LLM pilots get their tools from `COMMAND_SPECS`.

**A guardrail rule:** add it to `GuardrailRule` in `src/core/types.ts` and check it in `src/core/guardrail.ts`.

**A pilot:** implement the `Agent` interface (`src/agents/agent.ts`), add its name to `PilotId` in `src/core/types.ts`, create it in `src/main/flight-controller.ts`, then add its label in `src/renderer/log.ts` and its option in `src/renderer/index.html`.

**A real drone:** implement `DroneWorld` (`src/core/world.ts`). This interface is synchronous today, so it will have to become asynchronous first. Keep the guardrail in blocking mode, and keep an emergency stop that does not depend on this app.
