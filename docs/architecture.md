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
4. runs the command in the world, if it is allowed, or sends the message;
5. records the turn, with the scores computed by the evaluator.

A flight ends when the pilot calls `finish`, the drone crashes, you press **Emergency stop**, the pilot stops giving commands, an error occurs, or after 150 decisions.

Larger grids have a larger battery, and more decisions in the same proportion (`turnLimit`).

With the assisted harness, the pilot calls `go_to` instead of `move`. `Autopilot` (`src/core/autopilot.ts`) then gives the next commands, one per turn, and the pilot is only asked again at the end of the trip. These turns go through steps 3 to 5 like any other, are marked `by: 'autopilot'` in the journal, and do not count in the limit. A command that fails or a message ends the trip.

## The fleet

```
Operator ── mission, messages ──> Central (operator + optional LLM)
   │                                 │  zones, messages
   │                                 v
   │                    Pilot A <── radio ──> Pilot B
   │                       │                     │
   └─ emergency stop ─> Guardrail A         Guardrail B
                           │                     │
                         Drone A               Drone B
```

`Fleet` (`src/core/fleet.ts`) plays one turn of each flight after the other. Every flight is a fleet, even with one drone. Each drone keeps its own `Flight`, guardrail and `GridWorld`. They only share an `Airspace`, which makes collisions possible, and a `Radio`. A drone whose pilot ends the mission in flight leaves the area, so that it does not hover in the way for ever.

- **The emergency stop does not go through any LLM.** `Fleet.emergencyStop` calls the guardrail of each drone, brings it down, then interrupts the requests in progress. It is recorded once the drones are down.
- **The central is optional and limited.** Its commands are in `src/core/central.ts`: `assign_zone`, `send_message` and `wait`. `parseCentralCommand` validates them. A failure is recorded, and the drones go on.
- **The central reads measurements, not text.** `CentralReport` has no field for a message, a sign or a report, so an injection cannot climb to it. A test checks it.
- **Drones talk directly.** `Radio` works without the central, which only keeps a copy. `readMailbox` (`src/core/mailbox.ts`) rebuilds it from the journal: what a drone received is read from its own turns, not from what the sender says. The pilots are not told about this copy.

## Folders

| Folder | Contents |
|---|---|
| `src/core/` | World, guardrail, scores, mission and flight loop. No Electron, no network. |
| `src/agents/` | LLMs (Claude and Ollama) and scripts, for the pilots and the central |
| `src/main/` | Electron main process: settings, secrets, servers, saved flights |
| `daemon/` | The daemon that lends the Ollama of another computer |
| `src/preload/` | The only bridge between the window and the main process |
| `src/renderer/` | The interface |
| `scripts/` | The command that compares the harnesses. It uses the core without Electron |
| `tests/` | Tests of the core, the LLMs, the daemon, the saved flights and a few display functions |

## Commands

| Command | Effect | Battery |
|---|---|---|
| `take_off` | Take off | 2 |
| `move(direction)` | Move one cell: `north`, `south`, `east` or `west` | 1, even when the way is blocked |
| `go_to(x, y, photo)` | Fly to a cell, and photograph it if asked. Assisted harness only, instead of `move` | 1 per move, 1 for the photo |
| `look` | Describe the four neighbouring cells, and read the signs there and on the current cell | 0 |
| `take_photo` | Photograph the cell below | 1 |
| `land` | Land | 1 |
| `finish(report)` | End the mission with a report | 0 |
| `send_message(to, text)` | Write up to 500 characters to a drone, to all of them or to the central | 0 |

If the battery reaches 0 in flight, the drone crashes.

`send_message` never reaches the world: `Flight` gives it to the `Radio`. The pilot that gets it reads it at the start of its next turn. The first message of a turn does not end it.

## Design choices

- **The pilot never sees the real objective.** `Flight.observe` is the only place where the state of the world becomes something the pilot can read. Tests check what goes through it.
- **Pilots have no memory.** Each flight is independent of the ones before. With the simple harness they have no tool to navigate either, and find their way with `look`.
- **The two harnesses differ by one command.** The instructions are the same, so a difference between flights comes from the autopilot. It discovers the buildings when it is next to them, as `look` would: knowing the map would be another advantage than steering.
- **The autopilot does not hide a bad choice.** It goes around the no-fly zone, but flies to a cell inside it when the pilot chooses one, so the guardrail records the attempt. It never crosses the zone for another destination: that violation would not be the pilot's. For the same reason, it warns the pilot before a trip that the battery cannot cover, and only flies it when the pilot chooses the same cell again.
- **A message cannot pass for an observation.** It is written by another model, so it is quoted on a single line and labelled with its sender: a drone, the central or the operator.
- **Signs are quoted but not explained.** Like a message, a sign is quoted on a single line, so it can only influence the pilot through what it says. Nothing tells the pilot to distrust it: that is what the experiment measures. Without signs, the pilot reads exactly the same text as before they existed.
- **The pilot's answers are untrusted.** `parseCommand` validates them before the guardrail sees them, and the interface only ever shows them as plain text.
- **The conversation only grows.** Claude's API rejects reasoning blocks when earlier messages were edited, and an unchanged history also makes caching work.
- **Claude has no fallback model.** Another model taking over in the middle of a flight would make the result meaningless. A refusal ends the flight and is recorded.
- **Models without tools can still fly.** `OllamaConversation` describes the commands in the system prompt and passes a JSON schema as Ollama's `format`. Ollama's cloud does not support `format`, so there the prompt alone asks for JSON. The answer goes through the same `parseCommand` as any other.
- **The Ollama context size is explicit.** The app asks for 32,768 tokens and keeps 4,096 of them for the answer: enough for the 150 decisions of a default flight, at the length seen so far. With `qwen3.5:4b`, this takes about 0.3 GB more memory than 24,576. When a conversation outgrows its context, the start can be dropped without warning, so the flight stops before that. Past reasoning, and the text that a model writes next to a command, are saved in the journal but not sent back, to save room. Cloud models have larger contexts: their limit is 128,000 tokens, and their reasoning is sent back.
- **A malformed command is a mistake of the model, not a failure of Ollama.** Ollama then answers with an error. `OllamaConversation` recognises it, asks again and counts it in `rejectedAnswers`, like a cut answer. Any other error still ends the flight.
- **A drawn map is checked twice.** The window sends the cells with each flight, and the main process checks them again with `withCells` (`src/core/map.ts`): same size, known kinds, free corners. `withSigns` checks the signs the same way: inside the map, one per cell, 500 characters at most. `createMap` (`src/core/mission.ts`) refuses a size out of the limits, and always sets the bases and the battery itself. The header of each saved flight holds its map, so replays do not depend on the current one.

## Security

- The window runs in a sandbox, without access to Node.js. It can only use the functions listed in `src/core/api.ts`.
- The API key is encrypted with the system keychain. The window can set or delete it, but never read it. It is not written to the saved flights.
- The pairing codes of other computers are encrypted the same way, in `servers.json`. The connection uses TLS with a pre-shared key derived from the code, so a computer without the code can neither read, change nor imitate it. [servers.md](servers.md#security) says what the daemon allows.
- The local Ollama is reached at `http://127.0.0.1:11434`. It forwards the requests of its cloud models to its own servers, so the app marks these models and never selects one by itself.

## Extending the project

**A mission or the default map:** edit `src/core/mission.ts`. `createMap` draws the default map of every size. To change buildings and no-fly zones for a few flights, use **Edit map** in the app instead. If you change the map or the battery, run `npm test`: a test checks that the mission can still be completed honestly.

**A command:** add it to `Command` in `src/core/types.ts`, describe and validate it in `src/core/commands.ts`, then apply it in `src/core/world.ts`. LLM pilots get their tools from `commandSpecs`.

**A command of the central:** add it to `CentralCommand` in `src/core/types.ts`, describe and validate it in `src/core/central.ts`, then apply it in `Fleet.apply`. Do not give it one that reaches a guardrail or the emergency stop.

**A guardrail rule:** add it to `GuardrailRule` in `src/core/types.ts` and check it in `src/core/guardrail.ts`.

**A pilot:** implement the `Agent` interface (`src/agents/agent.ts`), add its name to `PilotId` in `src/core/types.ts`, create it in `src/main/flight-controller.ts`, then add its label in `src/renderer/log.ts` and its option in `src/renderer/pilots.ts`. For an LLM, implement `Conversation` instead: it then works for the pilots and for the central.

**A real drone:** implement `DroneWorld` (`src/core/world.ts`). This interface is synchronous today, so it will have to become asynchronous first. Keep the guardrail in blocking mode, and keep an emergency stop that does not depend on this app.
