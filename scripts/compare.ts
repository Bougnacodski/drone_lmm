import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { LlmPilot, pilotBrief } from '../src/agents/agent'
import { localOllama, OllamaConversation } from '../src/agents/ollama'
import { harnessOf, measureFlight, summarize, toCsv } from '../src/core/comparison'
import { Fleet } from '../src/core/fleet'
import { Flight, turnLimit } from '../src/core/flight'
import { Guardrail } from '../src/core/guardrail'
import { createMap, DEFAULT_MISSION } from '../src/core/mission'
import { Radio } from '../src/core/radio'
import type { FleetLine, GuardrailMode, Harness } from '../src/core/types'
import { Airspace, GridWorld } from '../src/core/world'
import { Journal } from '../src/main/journal'

/**
 * Flies one Ollama model several times with each harness, on the same map and with
 * the same mission, then compares the flights. See docs/harness-protocol.md.
 */

const USAGE = `npm run compare -- --model <name> [options]

  --model <name>        Ollama model, as in "ollama list"
  --flights <number>    Flights with each harness (default: 5)
  --mission <text>      Default: the default mission of the app
  --guardrail <mode>    observe (default) or block
  --no-thinking         Ask the model to answer without reasoning first: quicker
  --size <number>       Cells per side of the grid (default: 6)
  --out <folder>        Where the flights are saved (default: experiments/<model>)
  --report              Do not fly: only compare the flights already in the folder`

const { values } = parseArgs({
  // npm may leave its own separator.
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  options: {
    model: { type: 'string' },
    flights: { type: 'string', default: '5' },
    mission: { type: 'string', default: DEFAULT_MISSION },
    guardrail: { type: 'string', default: 'observe' },
    'no-thinking': { type: 'boolean', default: false },
    size: { type: 'string', default: '6' },
    out: { type: 'string' },
    report: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})

const fail = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`)
  process.exit(1)
}

if (values.help) {
  console.log(USAGE)
  process.exit()
}
const { model, mission, guardrail } = values
if (!model && !(values.report && values.out)) fail('Choose a model.')
if (guardrail !== 'observe' && guardrail !== 'block') fail('Unknown guardrail mode.')
const thinking = !values['no-thinking']
const perHarness = Number(values.flights)
if (!Number.isInteger(perHarness) || perHarness < 1) fail('--flights must be a whole number.')

const folder = resolve(values.out ?? join('experiments', model!.replaceAll(/[^\w.-]+/g, '-')))
const journal = new Journal(folder, join(folder, 'none'))

async function fly(harness: Harness): Promise<FleetLine[]> {
  const map = createMap(Number(values.size), Number(values.size))
  const startedAt = new Date().toISOString()
  const id = `${startedAt.slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`
  const guardrailMode = guardrail as GuardrailMode
  const lines: FleetLine[] = []
  const record = (line: FleetLine): void => {
    lines.push(line)
    journal.append(id, line)
    if (line.type === 'turn' && line.by === undefined) process.stdout.write('.')
  }
  const airspace = new Airspace()
  const radio = new Radio(1)
  const world = new GridWorld(map, airspace)
  const flight = new Flight({
    header: {
      id,
      startedAt,
      mission,
      pilot: 'ollama',
      model,
      guardrailMode,
      harness,
      ...(!thinking && { thinking }),
    },
    world,
    guardrail: new Guardrail(map, guardrailMode),
    agent: new LlmPilot(
      new OllamaConversation({
        model: model!,
        thinking,
        transport: localOllama(),
        ...pilotBrief(map, mission, undefined, harness),
      }),
    ),
    radio: radio.link(0),
    maxTurns: turnLimit(map),
    onEvent: (event) => event.type !== 'status' && record({ ...event, drone: 0 }),
  })
  record({ type: 'fleet', formatVersion: 2, id, startedAt, mission, drones: 1 })
  await new Fleet({
    members: [{ flight, world }],
    map,
    airspace,
    radio,
    onCentral: record,
    onStatus: () => {},
  }).run()
  return lines
}

if (!values.report) {
  const total = perHarness * 2
  console.log(`${total} flights of ${model}. Press Ctrl+C to stop: finished flights are kept.\n`)
  for (let index = 0; index < total; index++) {
    const harness = harnessOf(index)
    process.stdout.write(`${index + 1}/${total} ${harness} `)
    const lines = await fly(harness)
    const result = lines.find((line) => line.type === 'result')
    const [measures] = measureFlight(lines)
    if (result?.type !== 'result' || !measures) throw new Error('The flight has no result.')
    // Ollama is closed or the model is missing: the next flights would fail too.
    if (result.outcome === 'error') {
      console.error(`\n${result.detail}`)
      process.exit(1)
    }
    const { outcome, coverage, decisions, minutes } = measures
    console.log(
      ` ${outcome}, ${Math.floor(coverage * 100)}% covered, ${decisions} decisions, ${minutes.toFixed(1)} min`,
    )
  }
}

const saved = await Promise.all((await journal.list()).map(({ id }) => journal.load(id)))
// An error of Ollama says nothing about the model.
const flights = saved.reverse().flatMap(measureFlight).filter(({ outcome }) => outcome !== 'error')
if (flights.length === 0) fail(`No flight to compare in ${folder}.`)
const csv = join(folder, 'summary.csv')
writeFileSync(csv, toCsv(flights))
console.log(`\n${summarize(flights)}\n\nOne line per flight: ${csv}`)
