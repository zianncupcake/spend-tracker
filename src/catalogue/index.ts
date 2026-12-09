import { dbsWomansWorld } from './dbs-womans-world'
import { hsbcRevolution } from './hsbc-revolution'
import { mccName } from './mcc-names'
import { codeOf, lettersOf } from './merchants'
import { ocbcRewards } from './ocbc-rewards'
import type { Category, Group, Mcc, Product, Quoted } from './types'
import { uobEvol } from './uob-evol'

/** The card products whose reward rules are known. A user links a card to one by its key. */
export const products: Product[] = [uobEvol, hsbcRevolution, ocbcRewards, dbsWomansWorld]

/** The product with the key. Undefined when there is none, and for the key of a card that is linked to no product. */
export function productOf(key: string | undefined): Product | undefined {
  return products.find((product) => product.key === key)
}

/** The one product of the bank whose parser has the name. Undefined when the bank has none, or more than one. */
export function productOfBank(bank: string): Product | undefined {
  const [only, ...more] = products.filter((product) => product.bank === bank)
  return more.length === 0 ? only : undefined
}

/** Every category of the product, in the order of its groups. */
export function categoriesOf(product: Product): Category[] {
  return product.groups.flatMap((group) => group.categories)
}

/**
 * What the user is shown for a category: what it is called on its button. Undefined for a key that is none of the
 * product's, and for the null of a purchase that is not sorted.
 */
export function categoryName(product: Product, key: string | null): string | undefined {
  return categoriesOf(product).find((category) => category.key === key)?.label
}

/**
 * The category that a purchase is in, from the key that is stored for it. That is the stored one when the product
 * has it. Otherwise it is the product's default: when nothing is stored, and when what is stored is a category of a
 * product that the card was linked to before. Null when the product has no default either, which leaves the
 * purchase not sorted.
 */
export function categoryOf(product: Product, stored: string | null): string | null {
  const known = categoriesOf(product).some((category) => category.key === stored)
  return known ? stored : (product.defaultCategory ?? null)
}

/** The group of the product that the category with the key is in. Undefined for a key that is none of the product's. */
export function groupOf(product: Product, key: string | null): Group | undefined {
  return product.groups.find(({ categories }) => categories.some((category) => category.key === key))
}

/**
 * The category that a rule of the product places the merchant in: the one whose pattern the text of the merchant
 * matches. Undefined for a merchant that no rule places.
 */
export function ruledByName(product: Product, merchant: string): string | undefined {
  return categoriesOf(product).find(({ automatic }) => automatic instanceof RegExp && automatic.test(merchant))?.key
}

/**
 * The category that the product puts a merchant of the code in: the one whose codes hold it or, when none does, the
 * one that takes the unlisted. Undefined when the product has neither, as one that lists no codes at all.
 */
export function ruledByCode(product: Product, mcc: number): string | undefined {
  const categories = categoriesOf(product)
  const listing = categories.find(({ mccs }) => Array.isArray(mccs) && holds(mccs, mcc))
  return (listing ?? categories.find(({ mccs }) => mccs === 'unlisted'))?.key
}

function holds(codes: Mcc[], mcc: number): boolean {
  return codes.some((listed) => (typeof listed === 'number' ? listed === mcc : listed[0] <= mcc && mcc <= listed[1]))
}

/**
 * The category that is stored for a new purchase, or null when none is: the purchase is then in the product's
 * default category or, on a product that has none, is left for its user to sort.
 *
 * Only a rule of the product gives one. A purchase in another currency is known by that alone. After that come the
 * names that the product lists, and then the code of the merchant, when ./merchants knows it. What its user marked
 * another purchase as comes after this: see `startOf` in ../domain/sorting.
 */
export function startingCategory(
  product: Product,
  purchase: { currency: string; merchant: string | null },
): string | null {
  const { currency, merchant } = purchase
  const foreign = categoriesOf(product).find(({ automatic }) => automatic === 'foreign-currency')?.key

  const byCurrency = currency === product.homeCurrency ? undefined : foreign
  const byName = merchant === null ? undefined : ruledByName(product, merchant)
  const code = merchant === null ? undefined : codeOf(merchant)
  const byCode = code === undefined ? undefined : ruledByCode(product, code)
  return byCurrency ?? byName ?? byCode ?? null
}

/**
 * Whether the purchase is one to ask its user about: no rule placed it, so nothing is stored for it, on a product
 * whose rules go by the codes of merchants. A product that lists no codes has no more to learn from a merchant. And
 * one in another currency is left out, as a cap is held against what was spent in the product's own: see `sumsOf`
 * in ../telegram/purchases.
 */
export function unplaced(product: Product, purchase: { currency: string; category: string | null }): boolean {
  return byCodes(product) && purchase.category === null && purchase.currency === product.homeCurrency
}

/** Whether the rules of the product go by the codes of merchants. */
export function byCodes(product: Product): boolean {
  return categoriesOf(product).some(({ mccs }) => mccs !== undefined)
}

/**
 * The category that a purchase is placed in on a product, and by what: a name that the product lists, a merchant
 * code, or its user's mark of the merchant.
 */
export interface Placed {
  category: string
  by: 'name' | 'code' | 'mark'
}

/**
 * Where each product counts a purchase in its own currency: what the assistant's card_rules answers. `placed` is
 * where each product, in the order of `products`, places the purchase, or undefined where nothing does. `mcc` is the
 * code that was asked about or that is known for the merchant, or null, and `name` is its name. `bonus` is 'yes' or
 * 'no' when the purchase was placed in its group: a group with a limit is one that earns the bonus, on every product
 * here. It is 'depends' when it was not: the group is then only the one that a purchase starts in, and is null on a
 * product that leaves such a purchase not sorted. `bonusGroups` are the groups with a limit, what each goes by, and the
 * merchants that the terms name for it.
 */
export function rulesFor(mcc: number | null, placed: (Placed | undefined)[]) {
  return {
    mcc,
    name: mcc === null ? undefined : mccName(mcc),
    products: products.map((product, at) => {
      const { group, bonus } = placing(product, placed[at]?.category)
      return {
        product: product.name,
        group: group?.name ?? null,
        monthlyCap: money(group?.limitMinor, product.homeCurrency),
        bonus,
        by: placed[at]?.by ?? null,
        bonusGroups: bonusGroupsOf(product),
      }
    }),
  }
}

/** The groups of the product with a limit, which are those that earn the bonus, as `groupTerms` gives each. */
function bonusGroupsOf(product: Product) {
  return product.groups
    .filter(({ limitMinor }) => limitMinor !== undefined)
    .map(groupTerms)
}

/**
 * The group's name, what it earns, what it goes by, and the merchants that the terms name for it. JSON leaves out
 * what it earns when that is not known, and the merchants when there are none.
 */
function groupTerms(group: Group) {
  const merchants = group.categories.flatMap(({ named }) => named ?? [])
  return {
    group: group.name,
    earns: group.earns,
    goesBy: goesBy(group),
    merchants: merchants.length === 0 ? undefined : merchants,
  }
}

/** Where each product counts a purchase of a code that is given, at the merchant when one is named. */
export function rulesForCode(mcc: number, merchant: string | undefined) {
  return rulesFor(mcc, products.map((product) => codePlaced(product, mcc, merchant)))
}

/**
 * Where the product places a purchase of the code, at the merchant when one is named: by its rules alone, with a
 * name that the product lists before the code, as in `startingCategory`. A name or a code that the terms take out is
 * placed here and not in `ruledByName` or `ruledByCode`, as how real purchases are sorted does not go by it.
 */
export function codePlaced(product: Product, mcc: number, merchant: string | undefined): Placed | undefined {
  const { excludedNames } = product.eligibility
  if (excludedNames && excludedName(product, merchant) !== undefined) {
    return { category: excludedNames.category, by: 'name' }
  }
  const byName = merchant === undefined ? undefined : ruledByName(product, merchant)
  if (byName !== undefined) return { category: byName, by: 'name' }
  const { blacklist } = product.eligibility
  if (blacklist && holds(blacklist.codes, mcc)) return { category: blacklist.category, by: 'code' }
  const byCode = ruledByCode(product, mcc)
  return byCode === undefined ? undefined : { category: byCode, by: 'code' }
}

/** The name of `excludedNames` that the merchant has, as the terms write it: see Eligibility. */
function excludedName(product: Product, merchant: string | undefined): string | undefined {
  if (merchant === undefined) return undefined
  const letters = lettersOf(merchant)
  return product.eligibility.excludedNames?.names.find((name) => letters.startsWith(lettersOf(name)))
}

/** What the terms of a product make of a code: see `whyOf`. */
export type Why =
  | { status: 'by_name' }
  | { status: 'excluded_name'; quoted: Quoted; name: string }
  | { status: 'blacklisted' | 'whitelisted'; quoted: Quoted }
  | { status: 'not_whitelisted'; quoted: Quoted; hasBlacklist: boolean }
  | { status: 'by_payment'; quoted: Quoted[]; hasBlacklist: boolean }

/** Why the product counts a purchase of the code as it does, in the order that `codePlaced` goes by. */
export function whyOf(product: Product, mcc: number, merchant: string | undefined): Why {
  const { whitelist, blacklist, byPayment, excludedNames } = product.eligibility
  const excluded = excludedName(product, merchant)
  if (excludedNames && excluded !== undefined) return { status: 'excluded_name', quoted: excludedNames, name: excluded }
  if (merchant !== undefined && ruledByName(product, merchant) !== undefined) return { status: 'by_name' }
  if (blacklist && holds(blacklist.codes, mcc)) return { status: 'blacklisted', quoted: blacklist }
  const hasBlacklist = blacklist !== undefined
  if (whitelist === undefined) return { status: 'by_payment', quoted: byPayment ?? [], hasBlacklist }
  return holds(whitelistOf(product), mcc)
    ? { status: 'whitelisted', quoted: whitelist }
    : { status: 'not_whitelisted', quoted: whitelist, hasBlacklist }
}

function whitelistOf(product: Product): Mcc[] {
  return product.groups
    .filter(({ limitMinor }) => limitMinor !== undefined)
    .flatMap(({ categories }) => categories)
    .flatMap(({ mccs }) => (Array.isArray(mccs) ? mccs : []))
}

/**
 * What card_rules answers for codes that it is given: for each product, the codes that earn its bonus, those that do
 * not and those for which it depends on how a purchase is paid, each with its name and group, as `rulesForCode`
 * places each code. A name that `mccName` has none for is left out of the JSON.
 */
export function rulesForCodes(mccs: number[], merchant: string | undefined) {
  const placed = mccs.map((mcc) => ({ mcc, on: rulesForCode(mcc, merchant).products }))
  return products.map((product, at) => {
    const codes = (bonus: Bonus) =>
      placed
        .filter(({ on }) => on[at].bonus === bonus)
        .map(({ mcc, on }) => ({ mcc, name: mccName(mcc), group: on[at].group }))
    return {
      product: product.name,
      bonus: codes('yes'),
      noBonus: codes('no'),
      dependsOnHowPaid: codes('depends'),
      bonusGroups: bonusGroupsOf(product),
    }
  })
}

/**
 * The group that a purchase in the product's own currency counts in, when it was placed in the category `ruled` or
 * was not, and whether that earns the bonus: see `rulesFor`.
 */
export function placing(product: Product, ruled: string | undefined): { group?: Group; bonus: Bonus } {
  const group = groupOf(product, categoryOf(product, ruled ?? null))
  return { group, bonus: ruled === undefined ? 'depends' : group?.limitMinor === undefined ? 'no' : 'yes' }
}

export type Bonus = 'yes' | 'no' | 'depends'

/**
 * What each product's terms set for a month, in the order of the catalogue: its minimum spend, what is earned below
 * it, the cap on its cashback, and for each of its groups what it earns, its limit, what a purchase gets into the
 * group by and the merchants that the terms name for it. Null is for a limit, minimum or cap that the terms do not
 * set, and JSON leaves out what is earned when that is not known. It is what the assistant's card_rules answers when
 * it is asked about no purchase.
 */
export function productTerms() {
  return products.map(
    ({ name, termsAsOf, minimumSpendMinor, earnsBelowMinimum, cashbackCapMinor, homeCurrency, groups }) => ({
      product: name,
      termsAsOf,
      monthlyMinimumSpend: money(minimumSpendMinor, homeCurrency),
      earnsBelowMinimum,
      monthlyCashbackCap: money(cashbackCapMinor, homeCurrency),
      groups: groups.map((group) => ({ ...groupTerms(group), monthlyCap: money(group.limitMinor, homeCurrency) })),
    }),
  )
}

/**
 * What a purchase gets into the group by: merchant codes, or only the merchants that the terms name, which a merchant
 * of the same kind is not. Null for neither, as for a group that goes by how a purchase is paid.
 */
function goesBy({ categories }: Group): 'codes' | 'named merchants' | null {
  if (categories.some(({ mccs }) => mccs !== undefined)) return 'codes'
  return categories.some(({ named }) => named !== undefined) ? 'named merchants' : null
}

/** Hundredths as a decimal number in a string, which is how find_purchases gives the model an amount. Null for none. */
function money(minor: number | undefined, currency: string) {
  return minor === undefined ? null : { amount: (minor / 100).toFixed(2), currency }
}
