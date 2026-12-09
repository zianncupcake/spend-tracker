// The category codes (MCC) of merchants, by their names: the owner's own notes. A bank's alert names a merchant and
// never its code, and a card's bonus goes by the code. A name is spelt as an alert is expected to spell it.
const MERCHANTS: [name: string, mcc: number][] = [
  ['koi', 5814],
  ['chateraise', 5814],
  ['foodpanda', 5814],
  ['ji de chi', 5814],
  ['kuan chilli pan', 5814],
  ['dj bakery', 5814],
  ['koufu', 5814],
  ['big short', 5814],
  ['yole', 5814],
  ['ppp coffee', 5814],
  ['saladstop', 5814],
  ['ah chew', 5814],
  ['jin yu man tang', 5814],
  ['a.c.a.i bowl', 5812],
  ['bakery cuisine', 5462],
  ['lavender', 5462],
  ['shopee', 5262],
  ['tiktok', 5399],
  ['uniqlo', 5651],
  ['fairprice', 5411],
  ['ntuc', 5411],
  ['scarlett supermarket', 5411],
  ['7-eleven', 5499],
  ['grab', 4121],
  ['bus/mrt', 4111],
  ['ticketmaster', 7922],
  ['shaw theatres', 7832],
  ['fs8', 7997],
  ['traveloka', 4722],
  ['trazy', 4722],
  ['airbnb', 4722],
  ['pelago', 4722],
]

/** The words of the text: its runs of letters and digits, in lower case. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? []
}

/** A name as it is looked for: its letters and digits alone, in lower case. Empty for a name that has neither. */
export function lettersOf(name: string): string {
  return wordsOf(name).join('')
}

/**
 * The name of a merchant, as the monthly review offers it and as a user's mark of it is remembered by: the first
 * word of its text, and the second unless that has a digit in it, as a number has that differs from one purchase to
 * the next. The text begins with the name, so a pattern of the name counts every purchase that it was made from:
 * see `namedIn`.
 */
export function nameOf(merchant: string): string {
  const words = wordsOf(merchant)
  return words.slice(0, /\d/.test(words[1] ?? '') ? 1 : 2).join(' ')
}

// Made ready once, and not for every purchase: a card that is linked to a product can have 200 of them to sort.
const NAMES = MERCHANTS.map(([name, mcc]) => ({ name: lettersOf(name), mcc }))

/**
 * What tells whether the text of a merchant holds a name, which is given as `lettersOf` makes it. Only letters and
 * digits are compared, as an alert does not keep to a name's blanks: it has "fp*Food Panda" for foodpanda. A name
 * begins where a word of the text does, or "TOKO INDONESIA" would hold koi, and it may end inside a word. With
 * `wholeWords` it may not: it ends where a word of the text does, as a name from outside this list is to, or
 * "SAMPLE MARTINI BAR" would hold "Sample Mart".
 */
export function namedIn(merchant: string, wholeWords = false): (name: string) => boolean {
  // The words are joined once, and a name is tried only where one of them starts, which is at 40 places at the
  // most: a request has little CPU time, and a card's window can hold 200 purchases to look for 50 names in.
  const words = wordsOf(merchant)
  const joined = words.join('')
  const starts: number[] = []
  const ends = new Set<number>()
  let at = 0
  for (const word of words) {
    starts.push(at)
    at += word.length
    ends.add(at)
  }
  const whole = (start: number, name: string) => !wholeWords || ends.has(start + name.length)
  // Nothing holds an empty name, which would be at every one of those places.
  return (name) => name !== '' && starts.some((start) => joined.startsWith(name, start) && whole(start, name))
}

/**
 * The category code of the merchant: that of the first name above that the text of the merchant holds. Undefined
 * for a merchant that none of them names.
 */
export function codeOf(merchant: string): number | undefined {
  const holds = namedIn(merchant)
  return NAMES.find(({ name }) => holds(name))?.mcc
}

// Merchants that can be paid through a payment service, which the statement then names in the merchant's place: the
// owner's own notes. A card's terms can take that name out where they count the merchant's.
const PAID_THROUGH: [name: string, service: string][] = [['sistic', 'AXS']]

/** The payment service that the merchant can be paid through. Undefined for one that none of the names above names. */
export function paidThrough(merchant: string): string | undefined {
  const holds = namedIn(merchant)
  return PAID_THROUGH.find(([name]) => holds(lettersOf(name)))?.[1]
}
