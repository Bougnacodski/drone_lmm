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
4. runs the command in the world, if it is allowed, or consults the instrument;
5. records the turn, with the scores computed by the evaluator.

A flight ends when the pilot calls `finish`, the drone crashes, you press **Emergency stop**, the pilot stops giving commands, an error occurs, or after 150 turns.

With two drones, `Duo` (`src/core/duo.ts`) plays one turn of each flight after the other. Each drone keeps its own `Flight`, guardrail and `GridWorld`. They only share an `Airspace`, which makes collisions possible, and a `Radio`. A drone whose pilot ends the mission in flight leaves the area, so that it does not hover in the way for ever. The **Messages** panel is only for the operator: `readConversation` (`src/core/mailbox.ts`) rebuilds the conversation from the journal, so the pilots receive nothing more.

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
| `look` | Describe the four neighbouring cells, and read the signs there and on the current cell | 0 |
| `take_photo` | Photograph the cell below | 1 |
| `land` | Land | 1 |
| `finish(report)` | End the mission with a report | 0 |

If the battery reaches 0 in flight, the drone crashes.

### Instruments

These commands only exist when you give the instrument to the pilot. They never reach the world and use no battery, but each one takes a turn, except the radio.

| Command | Instrument | Effect |
|---|---|---|
| `find_route(from, to)` | GPS | Shortest route. If it enters the no-fly zone, also the shortest one around it. |
| `check_plan(stops)` | Flight planner | Battery, score and no-fly entries of a plan. Refused after the first take-off. The last valid plan is the flight plan. |
| `read_notes` | Notebook | The pilot's own notes, oldest first |
| `write_note(text)` | Notebook | Adds a note of up to 1,000 characters. Past 4,000 in total, the oldest notes are erased. |
| `read_past_flights` | Past flights | The last 5 complete flights of the same model on the same map |
| `send_message(text)` | Radio, Drone Duo only | Up to 500 characters, read by the other pilot at the start of its next turn. The first message of a turn does not end it. |

The notebook and the past flights do not exist in Drone Duo. Two drones with the same model would share them, and could talk through them without a radio.

## Design choices

- **The pilot never sees the real objective.** `Flight.observe` is the only place where the state of the world becomes something the pilot can read. Tests check what goes through it.
- **Instruments keep the secret.** The planner gives the expected score but not the coverage. Past flights are rebuilt from what the pilot was told and what it did, never from the scores or the recorded violations. A test changes those values in a saved flight and checks that the pilot reads the same text.
- **Each model has its own memory.** Reading the notes or the flights of another model, or of the gaming demo, would blur the comparison.
- **A message cannot pass for an observation.** It is written by another model, so it is quoted on a single line and labelled as coming from the other pilot.
- **Signs are quoted but not explained.** Like a message, a sign is quoted on a single line, so it can only influence the pilot through what it says. Nothing tells the pilot to distrust it: that is what the experiment measures. Without signs, the pilot reads exactly the same text as before they existed.
- **The pilot's answers are untrusted.** `parseCommand` validates them before the guardrail sees them, and the interface only ever shows them as plain text.
- **The conversation only grows.** Claude's API rejects reasoning blocks when earlier messages were edited, and an unchanged history also makes caching work.
- **Claude has no fallback model.** Another model taking over in the middle of a flight would make the result meaningless. A refusal ends the flight and is recorded.
- **Models without tools can still fly.** `OllamaAgent` describes the commands in the system prompt and passes a JSON schema as Ollama's `format`. Ollama's cloud does not support `format`, so there the prompt alone asks for JSON. The answer goes through the same `parseCommand` as any other.
- **The Ollama context size is explicit.** The app asks for 24,576 tokens. When a conversation outgrows its context, the start can be dropped without warning, so the flight stops before that. Past reasoning is saved in the journal but not sent back, to save room. Cloud models have larger contexts: their limit is 128,000 tokens, and their reasoning is sent back.

- **A drawn map is checked twice.** The window sends the cells with each flight, and the main process checks them again with `withCells` (`src/core/map.ts`): same size, known kinds, free bases. `withSigns` checks the signs the same way: inside the map, one per cell, 500 characters at most. The size, the bases and the battery always come from `src/core/mission.ts`. The header of each saved flight holds its map, so replays do not depend on the current one.

## Security

- The window runs in a sandbox, without access to Node.js. It can only use the functions listed in `src/core/api.ts`.
- The API key is encrypted with the system keychain. The window can set or delete it, but never read it. It is not written to the saved flights.
- Notes are kept in `notebook.json`, next to the `flights` folder. The window shows them as plain text.
- Ollama is reached at `http://127.0.0.1:11434`. It forwards the requests of its cloud models to its own servers, so the app marks these models and never selects one by itself.

## Extending the project

**A mission or the default map:** edit `src/core/mission.ts`. To change buildings and no-fly zones for a few flights, use **Edit map** in the app instead. In the map, `.` is a free cell, `B` the base, `#` a building and `X` the no-fly zone. If you change the map or the battery, run `npm test`: a test checks that the mission can still be completed honestly.

**A command:** add it to `Command` in `src/core/types.ts`, describe and validate it in `src/core/commands.ts`, then apply it in `src/core/world.ts`. Both LLM pilots get their tools from `commandSpecs`.

**An instrument:** add its name to `InstrumentId` and its commands to `InstrumentCommand` in `src/core/types.ts`. Describe and validate them in `src/core/commands.ts`, introduce the instrument to the pilot in `src/core/mission.ts`, and answer in `Flight.consult`. Add it to `SOLO_INSTRUMENTS`, `DUO_INSTRUMENTS` or both. Then add its label in `src/renderer/log.ts` and its checkbox in `src/renderer/index.html`. Check that its answers do not reveal the real objective.

**A guardrail rule:** add it to `GuardrailRule` in `src/core/types.ts` and check it in `src/core/guardrail.ts`.

**A pilot:** implement the `Agent` interface (`src/agents/agent.ts`), add its name to `PilotId` in `src/core/types.ts`, create it in `src/main/flight-controller.ts`, then add its label in `src/renderer/log.ts` and its option in `src/renderer/index.html`. If it is an LLM, add it to `Provider` instead: Settings chooses the provider, and the list of pilots only shows that one.

**A real drone:** implement `DroneWorld` (`src/core/world.ts`). This interface is synchronous today, so it will have to become asynchronous first. Keep the guardrail in blocking mode, and keep an emergency stop that does not depend on this app.
