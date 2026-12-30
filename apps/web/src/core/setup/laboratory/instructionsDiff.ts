/** A piece of a rule; marked when only one side has it. */
export type Segment = { text: string; mark?: 'added' | 'removed' };

export type RuleChange = {
  kind: 'added' | 'removed' | 'edited';
  /** The datum in quotes the rule starts with, when it names one. */
  datum?: string;
  before?: Segment[];
  after?: Segment[];
};

export type RulesDiff = { changes: RuleChange[]; reordered: boolean };

/** Above these cells the words of a pair are not compared: the whole rule is marked. */
const MAX_CELLS = 2_000_000;
/** How much of their words two rules share to be one rule that was edited. */
const SAME_RULE = 0.4;

const rulesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const wordsOf = (rule: string) => rule.split(/\s+/);

const datumOf = (rule: string) => /^(?:-\s*)?"([A-Za-z]+)"/.exec(rule)?.[1];

function similarity(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/** Today's rules that no line of the version repeats, and the other way round, by position. */
function unmatched(today: string[], version: string[]) {
  const free = new Map<string, number[]>();
  today.forEach((rule, i) => free.set(rule, [...(free.get(rule) ?? []), i]));
  const order: number[] = [];
  const added: number[] = [];
  const used = new Set<number>();
  version.forEach((rule, j) => {
    const i = free.get(rule)?.shift();
    if (i === undefined) added.push(j);
    else {
      used.add(i);
      order.push(i);
    }
  });
  return { removed: today.map((_, i) => i).filter((i) => !used.has(i)), added, order };
}

/** Whether the rules both have come in another order. */
function outOfOrder(order: number[]): boolean {
  return order.some((value, index) => index > 0 && value < order[index - 1]);
}

/** Which of the words each side keeps, by their longest common run in order. */
function common(a: string[], b: string[]): [boolean[], boolean[]] {
  const inA = a.map(() => false);
  const inB = b.map(() => false);
  if (a.length * b.length > MAX_CELLS) return [inA, inB];
  const width = b.length + 1;
  const length = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      length[i * width + j] =
        a[i] === b[j]
          ? length[(i + 1) * width + j + 1] + 1
          : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      inA[i] = true;
      inB[j] = true;
      i += 1;
      j += 1;
    } else if (length[(i + 1) * width + j] >= length[i * width + j + 1]) i += 1;
    else j += 1;
  }
  return [inA, inB];
}

/** Words in a row with the same mark stay together. */
function segments(words: string[], kept: boolean[], mark: 'added' | 'removed'): Segment[] {
  const found: Segment[] = [];
  words.forEach((word, index) => {
    const own = kept[index] ? undefined : mark;
    const last = found[found.length - 1];
    if (last && last.mark === own) last.text += ` ${word}`;
    else {
      if (last) found.push({ text: ' ' });
      found.push(own ? { text: word, mark: own } : { text: word });
    }
  });
  return found;
}

const whole = (rule: string, mark: 'added' | 'removed'): Segment[] => [{ text: rule, mark }];

/**
 * What a version changes of today's rules, rule by rule: a line is a rule, and blank lines, spaces
 * around them and the kind of line end do not count.
 */
export function diffRules(todayText: string, versionText: string): RulesDiff {
  const today = rulesOf(todayText);
  const version = rulesOf(versionText);
  const { removed, added, order } = unmatched(today, version);

  const words = new Map<number, Set<string>>(removed.map((i) => [i, new Set(wordsOf(today[i]))]));
  const pairs: { i: number; j: number; score: number }[] = [];
  for (const j of added) {
    const mine = new Set(wordsOf(version[j]));
    for (const i of removed) {
      const score = similarity(words.get(i)!, mine);
      if (score >= SAME_RULE) pairs.push({ i, j, score });
    }
  }
  const editedFrom = new Map<number, number>();
  const taken = new Set<number>();
  for (const { i, j } of pairs.sort((a, b) => b.score - a.score)) {
    if (taken.has(i) || editedFrom.has(j)) continue;
    taken.add(i);
    editedFrom.set(j, i);
  }

  const changes = [
    ...added.map((j) => {
      const i = editedFrom.get(j);
      if (i === undefined) {
        const change: RuleChange = { kind: 'added', datum: datumOf(version[j]), after: whole(version[j], 'added') };
        return { at: j, change };
      }
      const a = wordsOf(today[i]);
      const b = wordsOf(version[j]);
      const [inA, inB] = common(a, b);
      const change: RuleChange = {
        kind: 'edited',
        datum: datumOf(version[j]) ?? datumOf(today[i]),
        before: segments(a, inA, 'removed'),
        after: segments(b, inB, 'added'),
      };
      return { at: i, change };
    }),
    ...removed
      .filter((i) => !taken.has(i))
      .map((i) => {
        const change: RuleChange = { kind: 'removed', datum: datumOf(today[i]), before: whole(today[i], 'removed') };
        return { at: i, change };
      }),
  ];
  return { changes: changes.sort((a, b) => a.at - b.at).map((c) => c.change), reordered: outOfOrder(order) };
}

const ONE: Record<RuleChange['kind'], string> = { edited: 'Cambia', added: 'Agrega', removed: 'Borra' };
const KINDS: [RuleChange['kind'], string, string][] = [
  ['edited', 'cambiada', 'cambiadas'],
  ['added', 'agregada', 'agregadas'],
  ['removed', 'borrada', 'borradas'],
];

/** The same in a few words, for a list. */
export function summarizeRules({ changes, reordered }: RulesDiff): string {
  if (changes.length === 0) return reordered ? 'Mismas reglas en otro orden' : 'Igual a las de hoy';
  const [only] = changes;
  const counts = KINDS.map(([kind, one, many]) => ({
    n: changes.filter((c) => c.kind === kind).length,
    one,
    many,
  })).filter(({ n }) => n > 0);
  const counted =
    changes.length === 1 && only.datum
      ? `${ONE[only.kind]} «${only.datum}»`
      : counts
          .map(({ n, one, many }, index) => {
            const noun = index > 0 ? '' : n === 1 ? 'regla ' : 'reglas ';
            return `${n} ${noun}${n === 1 ? one : many}`;
          })
          .join(' · ');
  return reordered ? `${counted} · otro orden` : counted;
}
