import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerQuestion, MAX_ACTIONS, type Answer, type Taken } from '../src/ai/assistant'
import type { AiProvider } from '../src/ai/provider'
import { productTerms, rulesForCodes } from '../src/catalogue'
import { uobEvol } from '../src/catalogue/uob-evol'
import { depsFor, type Deps } from '../src/deps'
import { findOrCreateUser, storeFor, type User } from '../src/store'
import { called, calling, saying, toolResult, type Completion } from './ai-helpers'
import { buy, newTelegramId, seconds } from './helpers'
import { catchConsole } from './log-helpers'

// What a user asks the bot to do, as the assistant makes it out: the four tools that act, and the actions that the
// model's calls of them come to. Nothing is carried out here, and the assistant is asked directly, as the handler
// asks it: test/assistant.test.ts has a question as it goes through the bot. A stand-in for the AI provider keeps
// what it is posted and answers as a test has it answer, so nothing is sent to a provider. The clock stands at 12:00
// on Friday 9 October 2026 in Singapore, which is the time zone of every user here. Every key, card, merchant,
// amount and id is made up.

const provider: AiProvider = {
  apiKey: 'made-up-ai-key',
  baseUrl: 'https://ai.example.test/v1',
  model: 'made-up-model',
  decisionModel: 'made-up-decision-model',
}

/** The service's clock, which a test moves by setting `now`. */
const NOON = new Date('2026-10-09T12:00:00+08:00')
const clock = { now: NOON }
const deps: Deps = { ...depsFor(env), now: () => clock.now }

/**
 * A purchase as the model gives one, and what the checking makes of it. It was made the day before the one that the
 * clock stands at, so it is put at noon of its day, as one that is read from a photo is.
 */
const GIVEN = { date: '2026-10-08', amount: '5.20', currency: 'SGD', merchant: 'LUNCH PLACE', unsure: false }
const CHECKED = {
  occurredAt: seconds('2026-10-08T12:00:00+08:00'),
  amountMinor: 520,
  currency: 'SGD',
  merchant: 'LUNCH PLACE',
  unsure: false,
}

/**
 * What the model is told was wrong with the card to show and with what it gave beside that card, with the
 * purchases, with the ids, with the key and with the line that it gave.
 */
const BAD_CARD = "`card` must be the nickname of one of the user's cards, or null for all of them."
const BAD_ARGUMENT = 'The only arguments are `card`, `month` and `more`.'
const BAD_MONTH = '`month` must be YYYY-MM, no later than 2026-10, or null for the current month.'
const BAD_PURCHASES = '`purchases` must be a list of purchases.'
const BAD_IDS = '`ids` must be a list of 1 to 20 purchase ids, each a whole number above zero.'
const BAD_KEY = '`category` must be a category key: the word before the equals sign.'
const BAD_LINE = '`command` must be one line that begins with a slash, of 200 characters at most.'

// The provider is reached with the global fetch. It is replaced here, as test/photo-read.test.ts does, so nothing is
// sent to a provider.
const posted = vi.fn<(url: string, init?: RequestInit) => Response | Promise<Response>>()

beforeEach(() => {
  posted.mockReset()
  posted.mockImplementation(() => {
    throw new Error('A test made a request it should not have')
  })
  vi.stubGlobal('fetch', posted)
  clock.now = NOON
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Has the model write these messages, one for each request that it is asked from here on. */
function model(...messages: object[]): void {
  for (const message of messages) posted.mockImplementationOnce(async () => Response.json(message))
}

/** A new user with two cards: evol, which is linked to the UOB EVOL Card, and visa, which is linked to no product. */
async function userWithCards(): Promise<User> {
  const user = await findOrCreateUser(env.DB, newTelegramId())
  const store = storeFor(env.DB, user.id)
  await store.addCard({ nickname: 'evol', last4: '1234', windowType: 'calendar', product: 'uob-evol' })
  await store.addCard({ nickname: 'visa', last4: '5678', windowType: 'calendar' })
  return user
}

/** Asks the assistant what the user wrote, and returns what came of it with what the asking took. */
async function ask(user: User, written: string): Promise<{ answer: Answer; taken: Taken }> {
  const taken = { requests: 0, tool_calls: 0 }
  return { answer: await answerQuestion(deps, provider, user, written, taken), taken }
}

/** The bodies of the requests that the provider was posted, in their order. */
function requests(): Completion[] {
  return posted.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
}

/** The line that the log has of a call of a tool, in no time by the clock of these tests. */
function toolLine(user: User, tool: string, outcome: 'ok' | 'invalid') {
  return { event: 'assistant_tool', user: user.id, tool, outcome, ms: 0 }
}

/** A call of run_command with the line. */
function command(id: string, line: string): [id: string, name: string, args: object] {
  return [id, 'run_command', { command: line }]
}

/** The reading that an action to add purchases holds: of the purchases, for no card and no category unless said. */
function reading(purchases: object[], given: object = {}) {
  const none = { card: null, unknownCard: false, category: null }
  return { status: 'read', ...none, purchases, unreadable: 0, more: false, ...given }
}

/**
 * What comes of a message that asks for the actions: with nothing read for the model before it, none of what it
 * asked for dropped, and nothing more to do, unless said.
 */
function acting(actions: object[], given: object = {}) {
  return { status: 'acting', actions, afterReading: false, dropped: 0, more: false, ...given }
}

describe('a call of a tool that acts', () => {
  it.each<[tool: string, args: object, action: object]>([
    // The card is one of the user's, and the message need not name it: to show what was spent changes nothing.
    // Whether there is more to do is no argument of the action, and with no more there is nothing to go on with.
    ['show_spending', { card: 'visa', more: false }, { kind: 'show', card: 'visa' }],
    ['show_spending', { card: null, month: '2026-09' }, { kind: 'show', month: { year: 2026, month: 9 } }],
    [
      'add_purchases',
      { card: 'evol', category: 'other', purchases: [GIVEN] },
      { kind: 'add', reading: reading([CHECKED], { card: 'evol', category: 'other' }) },
    ],
    // Neither the ids nor the key is looked up: the user has no purchase with either id.
    ['set_category', { ids: [12, 7], category: 'other' }, { kind: 'category', ids: [12, 7], category: 'other' }],
    // The line is taken with no blanks around it, and is not read: whether it is a command is not looked at.
    ['run_command', { command: '  /removecard visa \n' }, { kind: 'command', line: '/removecard visa' }],
  ])('of %s that fits is the action that it asks for, and the model is not asked again', async (tool, args, action) => {
    const user = await userWithCards()
    // What the model writes beside the call is no answer, and says to nobody that anything was done.
    const message = calling(['call_1', tool, args])
    Object.assign(message.choices[0].message, { content: 'Done! A made-up claim.' })
    model(message)
    const logged = catchConsole()

    const { answer, taken } = await ask(user, 'A made-up asking, which names evol.')

    expect(answer).toEqual(acting([action]))
    expect(posted).toHaveBeenCalledTimes(1)
    // The call is counted and logged as a call of a tool that reads is, by the name of its tool.
    expect(taken).toEqual({ requests: 1, tool_calls: 1 })
    expect(logged.events('assistant_tool')).toEqual([toolLine(user, tool, 'ok')])
  })

  it('of show_spending is to show what was spent on every card, when its card is left out', async () => {
    const user = await userWithCards()
    model(calling(['call_1', 'show_spending', {}]))

    const { answer } = await ask(user, 'breakdown of my spending')

    expect(answer).toEqual(acting([{ kind: 'show' }]))
    expect(posted).toHaveBeenCalledTimes(1)
  })

  // The model is told to give no card that its user did not name, and is not taken at its word: the card is kept
  // only when the message names it, as the card of a photo is only when the caption does. The category is kept
  // without the card when the message names the category.
  it('has the card of its purchases kept only when the message names it: one that names no card', async () => {
    const user = await userWithCards()
    model(calling(['call_1', 'add_purchases', { card: 'evol', category: 'other', purchases: [GIVEN] }]))

    const { answer } = await ask(user, 'Add 5.20 at LUNCH PLACE as other spend.')

    const checked = reading([CHECKED], { card: null, category: 'other' })
    expect(answer).toEqual(acting([{ kind: 'add', reading: checked }]))
  })

  it('has a date still to come checked as a scheduled purchase at noon of that day', async () => {
    const user = await userWithCards()
    const date = '2026-10-20'
    model(calling(['call_1', 'add_purchases', { card: null, category: null, purchases: [{ ...GIVEN, date }] }]))

    const { answer } = await ask(user, 'A made-up asking.')

    const checked = { ...CHECKED, occurredAt: seconds('2026-10-20T12:00:00+08:00'), scheduled: 1 }
    expect(answer).toEqual(acting([{ kind: 'add', reading: reading([checked]) }]))
  })

  it.each<[what: string, category: string, key: string]>([
    ['what a category is called', 'Other Spend', 'other'],
    // A key that is no category of any card is handed on as it is: the handler looks it up.
    ['the key of no category of a card', 'dining', 'dining'],
  ])('has set_category hand on the key of a category, when it is given %s', async (_, category, key) => {
    const user = await userWithCards()
    model(calling(['call_1', 'set_category', { ids: [12, 7], category }]))

    const { answer } = await ask(user, 'A made-up asking.')

    expect(answer).toEqual(acting([{ kind: 'category', ids: [12, 7], category: key }]))
  })

  it.each<[what: string, tool: string, args: unknown, said: string]>([
    ['a card to show that the user has not got', 'show_spending', { card: 'amex' }, BAD_CARD],
    // An argument that was passed over would have something shown other than what the model asked for.
    ['an argument beside the card to show', 'show_spending', { card: 'evol', from: '2026-09-01' }, BAD_ARGUMENT],
    ['a month that is not YYYY-MM', 'show_spending', { card: null, month: '2026-9' }, BAD_MONTH],
    // A model that guessed the wrong year can call again with the right one.
    ['a month still to come', 'show_spending', { card: null, month: '2026-11' }, BAD_MONTH],
    ['purchases that are no list', 'add_purchases', { card: 'evol', purchases: GIVEN }, BAD_PURCHASES],
    ['no ids', 'set_category', { ids: [], category: 'other' }, BAD_IDS],
    ['21 ids', 'set_category', { ids: Array.from({ length: 21 }, (_, at) => at + 1), category: 'other' }, BAD_IDS],
    ['an id of zero', 'set_category', { ids: [12, 0], category: 'other' }, BAD_IDS],
    ['an id that is not whole', 'set_category', { ids: [1.5], category: 'other' }, BAD_IDS],
    ['one id that is not in a list', 'set_category', { ids: 12, category: 'other' }, BAD_IDS],
    ['a key of 31 characters', 'set_category', { ids: [12], category: 'x'.repeat(31) }, BAD_KEY],
    ['what no category of a card is called', 'set_category', { ids: [12], category: 'Dining Out' }, BAD_KEY],
    ['no key', 'set_category', { ids: [12] }, BAD_KEY],
    ['a line with no slash', 'run_command', { command: 'removecard visa' }, BAD_LINE],
    ['two lines', 'run_command', { command: '/cards\n/removecard visa' }, BAD_LINE],
    ['a line of 201 characters', 'run_command', { command: `/${'x'.repeat(200)}` }, BAD_LINE],
    ['a line that is not text', 'run_command', { command: ['/cards'] }, BAD_LINE],
    ['arguments that are not JSON', 'run_command', '{"command": "/car', 'The arguments must be a JSON object.'],
  ])('is answered with what was wrong with %s, and the model can call again', async (_, tool, args, said) => {
    const user = await userWithCards()
    model(calling(['call_1', tool, args]), calling(command('call_2', '/cards')))
    const logged = catchConsole()

    const { answer, taken } = await ask(user, 'A made-up asking.')

    // The model is asked again with its message and what the call came to, as after a call of a tool that reads.
    expect(requests()[1].messages.slice(2)).toEqual([
      called(['call_1', tool, args]),
      toolResult('call_1', tool, `Error: ${said}`),
    ])
    // Its second call fits, and is the one action.
    expect(answer).toEqual(acting([{ kind: 'command', line: '/cards' }]))
    expect(taken).toEqual({ requests: 2, tool_calls: 2 })
    const lines = [toolLine(user, tool, 'invalid'), toolLine(user, 'run_command', 'ok')]
    expect(logged.events('assistant_tool')).toEqual(lines)
  })

  it('is taken with the others of its message, in order, up to five: the rest are counted as dropped', async () => {
    expect(MAX_ACTIONS).toBe(5)
    const user = await userWithCards()
    model(
      calling(
        command('call_1', '/remove 11'),
        ['call_2', 'set_category', { ids: [12], category: 'other' }],
        command('call_3', 'a line with no slash'),
        ['call_4', 'add_purchases', { card: 'visa', category: null, purchases: [GIVEN] }],
        command('call_5', '/remove 13'),
        command('call_6', '/remove 14'),
        command('call_7', '/remove 15'),
      ),
    )

    const { answer, taken } = await ask(user, 'A made-up asking, which names visa.')

    const actions = [
      { kind: 'command', line: '/remove 11' },
      { kind: 'category', ids: [12], category: 'other' },
      { kind: 'add', reading: reading([CHECKED], { card: 'visa' }) },
      { kind: 'command', line: '/remove 13' },
      { kind: 'command', line: '/remove 14' },
    ]
    // Two of the seven are not handed on, and the answer says so: the one that does not fit, and the one that
    // comes after the five that are taken.
    expect(answer).toEqual(acting(actions, { dropped: 2 }))
    expect(posted).toHaveBeenCalledTimes(1)
    // The call that does not fit is left out, and counted with the five that are taken. The last is not looked at.
    expect(taken).toEqual({ requests: 1, tool_calls: 6 })
  })

  // Text inside what a tool returns can be somebody else's, as a merchant's name is. So an answer says whether
  // anything was read for the model before it asked for what it asks for.
  it.each<[what: string, before: [id: string, name: string, args?: object][], afterReading: boolean]>([
    ['a listing was read for it', [['call_1', 'find_purchases']], true],
    // A call that the model is told is wrong gave it nothing that was read.
    ['all that it called to be read was wrong', [['call_1', 'find_purchases', { card: 'amex' }]], false],
  ])('is said to come after reading, or not, when the model asks for it after %s', async (_, before, afterReading) => {
    const user = await userWithCards()
    await buy(user.id)
    model(calling(...before), calling(command('call_2', '/remove 12')))

    const { answer } = await ask(user, 'A made-up asking.')

    expect(answer).toEqual(acting([{ kind: 'command', line: '/remove 12' }], { afterReading }))
  })

  it('ends the conversation when it comes beside calls of the tool that reads, which are passed over', async () => {
    const user = await userWithCards()
    await buy(user.id)
    const beside: [string, string, object] = ['call_2', 'show_spending', { card: 'evol' }]
    model(calling(['call_1', 'find_purchases'], beside, ['call_3', 'find_purchases', { card: 'evol' }]))
    const queried = vi.spyOn(env.DB, 'prepare')
    const logged = catchConsole()

    const { answer, taken } = await ask(user, 'A made-up asking.')

    expect(answer).toEqual(acting([{ kind: 'show', card: 'evol' }]))
    expect(posted).toHaveBeenCalledTimes(1)
    // Nothing was read for the other two calls: the two queries are for the cards and the recent exchanges that the
    // model is told of. Neither call is counted, and neither is logged.
    expect(queried).toHaveBeenCalledTimes(2)
    expect(taken).toEqual({ requests: 1, tool_calls: 1 })
    expect(logged.events('assistant_tool')).toEqual([toolLine(user, 'show_spending', 'ok')])
  })
})

describe('a message that asks for several things', () => {
  const RENAME: [string, string, object] = ['call_1', 'run_command', { command: '/renamecard visa travel', more: true }]

  it('is gone on from when the model says that there is more: the model is told what came of its call, and asked for the next', async () => {
    const user = await userWithCards()
    const last: [string, string, object] = ['call_2', 'show_spending', { card: 'evol', more: false }]
    model(calling(RENAME), calling(last))

    const { answer, taken } = await ask(user, 'rename visa to travel, then show me evol')

    // The first of the two things, with nothing of it done, and a way to go on once it is.
    expect(answer).toMatchObject(acting([{ kind: 'command', line: '/renamecard visa travel' }], { more: true }))
    if (answer.status !== 'acting' || !answer.next) throw new Error('The answer cannot be gone on from')
    expect(posted).toHaveBeenCalledTimes(1)
    const queried = vi.spyOn(env.DB, 'prepare')

    const next = await answer.next(['Done.'], false)

    // The model was asked again with its call and, as the answer to it, what whoever carried it out said came of it.
    expect(requests()[1].messages.slice(2)).toEqual([called(RENAME), toolResult('call_1', 'run_command', 'Done.')])
    // The second thing is the last, as the model said: there is nothing to go on with.
    expect(next).toEqual(acting([{ kind: 'show', card: 'evol' }]))
    // What the question took is counted over both. Nothing was read again, as nothing was said to have changed.
    expect(taken).toEqual({ requests: 2, tool_calls: 2 })
    expect(queried).not.toHaveBeenCalled()
  })

  it('has the next call checked against the cards as they then are, when it is told that what was done may have changed them', async () => {
    const user = await userWithCards()
    model(calling(RENAME), calling(['call_2', 'show_spending', { card: 'travel', more: false }]))
    const { answer } = await ask(user, 'rename visa to travel, then show me travel')
    if (answer.status !== 'acting' || !answer.next) throw new Error('The answer cannot be gone on from')
    // What whoever carries the renaming out does.
    await storeFor(env.DB, user.id).renameCard('visa', 'travel')
    const queried = vi.spyOn(env.DB, 'prepare')

    const next = await answer.next(['Done.'], true)

    // The model was told of no card called travel. The one query is that for the cards.
    expect(next).toEqual(acting([{ kind: 'show', card: 'travel' }]))
    expect(queried).toHaveBeenCalledTimes(1)
  })

  it('is not gone on from when the question has no request left, though the model says that there is more', async () => {
    const user = await userWithCards()
    const listing = (id: string) => calling([id, 'find_purchases', { limit: 1 }])
    model(listing('call_a'), listing('call_b'), listing('call_c'), calling(RENAME))

    const { answer, taken } = await ask(user, 'A made-up asking.')

    // The fourth request is the last that a question may make: the answer says that there is more, and has no way on.
    const action = { kind: 'command', line: '/renamecard visa travel' }
    expect(answer).toEqual(acting([action], { afterReading: true, more: true }))
    expect(taken).toEqual({ requests: 4, tool_calls: 4 })
  })
})

describe('a call of card_rules', () => {
  it('is answered with what the catalogue has for it, as JSON, or with what was wrong with it, and is logged as any call is', async () => {
    const user = await userWithCards()
    model(
      calling(
        ['call_1', 'card_rules', { mccs: [5812], merchant: null }],
        ['call_2', 'card_rules'],
        ['call_3', 'card_rules', { mccs: [12345] }],
        ['call_4', 'card_rules', { mccs: [5812, 5813, 5814, 5815, 5816, 5817, 5818, 5819, 5820] }],
      ),
      saying('A made-up answer.'),
    )
    const logged = catchConsole()

    await ask(user, 'A made-up asking.')

    const [rules, terms, noSuchCode, tooMany] = requests()[1].messages.slice(3).map(({ content }) => content)
    expect(rules).toBe(JSON.stringify(rulesForCodes([5812], undefined)))
    // A call with no argument asks what the products' terms are.
    expect(terms).toBe(JSON.stringify(productTerms()))
    // A call whose code is no code, or that gives more codes than it may, is told which argument was wrong.
    expect(noSuchCode).toMatch(/^Error: .*`mccs`/)
    expect(tooMany).toMatch(/^Error: .*`mccs`/)
    const outcomes = ['ok', 'ok', 'invalid', 'invalid'] as const
    expect(logged.events('assistant_tool')).toEqual(outcomes.map((outcome) => toolLine(user, 'card_rules', outcome)))
  })
})

describe('the request that a question sends', () => {
  it('tells the model of the cards, with none of their digits, and offers it the six tools', async () => {
    const user = await userWithCards()
    model(saying('An answer.'))

    await ask(user, 'What can you do?')

    const [{ messages, tools }, ...more] = requests()
    expect(more).toEqual([])
    expect(messages).toEqual([
      { role: 'system', content: expect.any(String) },
      { role: 'user', content: 'What can you do?' },
    ])
    // Of each card it is told the nickname and, of the one with a product, the categories by their keys and what the
    // product says of the sorting.
    const evol = ['evol', 'online = Online / Mobile Contactless Spend', 'other = Other Spend', uobEvol.sortingNote]
    for (const told of [...evol, 'visa']) expect(messages[0].content).toContain(told)
    // It is told nothing of the last four digits of either card.
    for (const last4 of ['1234', '5678']) expect(messages[0].content).not.toContain(last4)
    expect(tools.map((tool) => [tool.type, tool.function.name])).toEqual([
      ['function', 'show_spending'],
      ['function', 'find_purchases'],
      ['function', 'card_rules'],
      ['function', 'add_purchases'],
      ['function', 'set_category'],
      ['function', 'run_command'],
    ])
  })

  it('offers the model no summary of what was spent: a call of get_spending_summary is told that there is no such tool', async () => {
    const user = await userWithCards()
    model(calling(['call_1', 'get_spending_summary']), calling(['call_2', 'show_spending', { card: null }]))
    const logged = catchConsole()

    const { answer } = await ask(user, 'How much have I spent?')

    expect(requests()[1].messages.slice(2)).toEqual([
      called(['call_1', 'get_spending_summary']),
      toolResult('call_1', 'get_spending_summary', 'Error: There is no such tool.'),
    ])
    // Nothing was read for the call, so what the model asks for next does not come after a reading. The log has
    // the call as one of no tool of the bot's.
    expect(answer).toEqual(acting([{ kind: 'show' }]))
    const lines = [toolLine(user, 'unknown', 'invalid'), toolLine(user, 'show_spending', 'ok')]
    expect(logged.events('assistant_tool')).toEqual(lines)
  })
})

describe('what the log has of what a user asked to have done', () => {
  it('is which tools were called, and what came of each: no line of a command, merchant, amount or id', async () => {
    const logged = catchConsole()
    const user = await userWithCards()
    const purchase = { date: '2026-10-07', amount: '98.76', currency: 'SGD', merchant: 'PRIVATE CLINIC', unsure: true }
    model(
      calling(
        ['call_1', 'add_purchases', { card: 'evol', category: 'other', purchases: [purchase, 'a made-up purchase'] }],
        ['call_2', 'set_category', { ids: [424242, 515151], category: 'online' }],
        command('call_3', '/removecard visa'),
        command('call_4', 'forget 737373'),
        ['call_5', 'set_category', { ids: [626262], category: 'Mobile Contactless' }],
      ),
    )

    const { answer } = await ask(user, 'Add 98.76 at PRIVATE CLINIC to evol, sort 424242 and remove my visa card.')

    const kinds = [{ kind: 'add' }, { kind: 'category' }, { kind: 'command' }]
    expect(answer).toMatchObject({ status: 'acting', actions: kinds })
    expect(logged.events()).toEqual([
      expect.objectContaining({ event: 'ai_call', status: 200, finish: 'tool_calls', tool_calls: 5 }),
      toolLine(user, 'add_purchases', 'ok'),
      toolLine(user, 'set_category', 'ok'),
      toolLine(user, 'run_command', 'ok'),
      toolLine(user, 'run_command', 'invalid'),
      toolLine(user, 'set_category', 'invalid'),
    ])
    const asked = ['PRIVATE', 'CLINIC', '98.76', '9876', '2026-10-07', 'SGD', 'made-up purchase', 'evol', 'visa']
    const ids = ['424242', '515151', '626262', '737373']
    const lines = ['/removecard', 'forget', 'online', 'Mobile', 'Contactless', 'call_', provider.apiKey]
    for (const text of [...asked, ...ids, ...lines]) expect(logged.text()).not.toContain(text)
  })
})
