const opposite = (side) => (side === "CT" ? "T" : "CT");
const validSide = (side) => side === "CT" || side === "T";
const slots = ["A", "B"];

export const matchRuleDefaults = Object.freeze({
  bestOf: 3,
  autoSides: true,
  regulationHalf: 12,
  overtimeHalf: 3,
});

export function sideSwapCount(roundIndex, rules = matchRuleDefaults) {
  const half = rules.regulationHalf || 12,
    overtime = rules.overtimeHalf || 3,
    index = Math.max(0, Math.trunc(roundIndex || 0));
  if (index < half) return 0;
  if (index < half * 2) return 1;
  // Each overtime starts on the side used in the preceding half. Only the
  // middle of an OT adds a swap, including successive overtime periods.
  return 1 + Math.floor((index - half * 2 + overtime) / (overtime * 2));
}

export function ruleSides(settings, match) {
  const rules = { ...matchRuleDefaults, ...settings.matchRules };
  const index = Number.isInteger(match.roundIndex)
    ? match.roundIndex
    : Math.max(0, (match.round || 1) - 1);
  const switched = rules.autoSides && sideSwapCount(index, rules) % 2 === 1;
  const a = switched ? opposite(settings.teams.A.side) : settings.teams.A.side;
  return { A: a, B: opposite(a) };
}

// A/B are production identities, not CT/T slots. All consumers must resolve the
// same frame metadata so score, rosters, timeouts and colours switch together.
export function resolveTeams(settings, match) {
  const automatic = settings.matchRules?.autoSides !== false;
  const current = match.teamSides;
  const sides =
    automatic &&
    validSide(current?.A) &&
    validSide(current?.B) &&
    current.A !== current.B
      ? current
      : ruleSides(settings, match);
  return {
    A: {
      ...settings.teams.A,
      side: automatic ? sides.A : settings.teams.A.side,
    },
    B: {
      ...settings.teams.B,
      side: automatic ? sides.B : settings.teams.B.side,
    },
  };
}

const canonicalName = (value) =>
  String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

function combineEvidence(a, b) {
  if (a && b) return a !== b ? { side: a } : { conflict: true };
  return a ? { side: a } : b ? { side: opposite(b) } : {};
}

function majority(ids, players, minimum) {
  let ct = 0,
    t = 0;
  for (const player of players) {
    if (!ids.has(player.id)) continue;
    if (player.team === "CT") ct++;
    else if (player.team === "T") t++;
  }
  const total = ct + t,
    strongest = Math.max(ct, t);
  return total >= minimum && strongest / total >= 0.6 && ct !== t
    ? ct > t
      ? "CT"
      : "T"
    : null;
}

function nameEvidence(settings, match) {
  const aliases = Object.fromEntries(
    slots.map((slot) => [
      slot,
      new Set(
        [settings.teams[slot].name, settings.teams[slot].short]
          .map(canonicalName)
          .filter((value) => value.length >= 2),
      ),
    ]),
  );
  const matches = {};
  for (const side of ["CT", "T"]) {
    const value = canonicalName(match.teamNames?.[side]);
    if (!value) continue;
    const candidates = slots.filter((slot) => aliases[slot].has(value));
    // Identical team aliases do not establish either identity.
    if (candidates.length === 1) {
      const slot = candidates[0];
      if (matches[slot] && matches[slot] !== side) return { conflict: true };
      matches[slot] = side;
    }
  }
  return combineEvidence(matches.A, matches.B);
}

export class TeamSideResolver {
  constructor() {
    this.reset();
  }
  reset() {
    this.key = "";
    this.config = "";
    this.members = { A: new Set(), B: new Set() };
    this.membersConfirmed = false;
    this.sides = null;
    this.roundIndex = null;
    this.swaps = 0;
    this.wasWarmup = false;
    this.source = "rules";
  }
  resolve(settings, match) {
    const rules = { ...matchRuleDefaults, ...settings.matchRules };
    const config = JSON.stringify({
      teams: slots.map((slot) => ({
        side: settings.teams[slot].side,
        roster: settings.teams[slot].roster || [],
        poolId: settings.teams[slot].poolId || "",
      })),
      autoSides: rules.autoSides,
      regulationHalf: rules.regulationHalf,
      overtimeHalf: rules.overtimeHalf,
    });
    const index = Number.isInteger(match.roundIndex)
      ? match.roundIndex
      : Math.max(0, (match.round || 1) - 1);
    const swaps = sideSwapCount(index, rules);
    const warmup = match.mapPhase === "warmup" || match.phase === "warmup";
    const restarting =
      (index === 0 &&
        this.roundIndex > 0 &&
        (match.score?.CT || 0) + (match.score?.T || 0) === 0) ||
      warmup ||
      this.wasWarmup;
    if (this.key !== match.map || this.config !== config || restarting) {
      this.reset();
      this.key = match.map;
      this.config = config;
    }
    if (!rules.autoSides) {
      this.sides = { A: settings.teams.A.side, B: settings.teams.B.side };
      this.source = "manual";
    } else {
      const players = (match.players || []).filter((p) => validSide(p.team));
      const roster = combineEvidence(
        majority(new Set(settings.teams.A.roster || []), players, 1),
        majority(new Set(settings.teams.B.roster || []), players, 1),
      );
      const names = nameEvidence(settings, match);
      const tracked = combineEvidence(
        majority(this.members.A, players, 2),
        majority(this.members.B, players, 2),
      );
      const evidence = [
        ["roster", roster],
        ...(this.membersConfirmed ? [["tracked", tracked]] : []),
        ["gsi-name", names],
        ...(!this.membersConfirmed ? [["tracked", tracked]] : []),
      ].find(([, result]) => result.side || result.conflict);
      if (evidence?.[1].side) {
        this.sides = { A: evidence[1].side, B: opposite(evidence[1].side) };
        this.swaps = swaps;
        this.source = evidence[0];
        if (
          !this.membersConfirmed &&
          ["roster", "gsi-name"].includes(this.source) &&
          !["warmup", "waiting", "gameover"].includes(match.mapPhase) &&
          !["warmup", "waiting", "gameover"].includes(match.phase)
        ) {
          // Discard identities guessed from opening-side rules before learning
          // the now confirmed membership. Stale names cannot override it later.
          this.members = { A: new Set(), B: new Set() };
          this.membersConfirmed = true;
        }
      } else if (evidence?.[1].conflict) {
        // Conflicting IDs/aliases never cause a lower-confidence guess to
        // overwrite the last coherent assignment.
        if (!this.sides) {
          this.sides = ruleSides(settings, match);
          this.swaps = swaps;
        }
        this.source = "conflict-hold";
      } else if (this.sides && match.roundState === "over") {
        // End-of-round score/map updates must not pre-empt the next freeze.
        this.source = "round-over-hold";
      } else {
        // A temporary missing-player packet in an already tracked round must
        // not snap an observed nonstandard server assignment back to defaults.
        if (!this.sides) this.sides = ruleSides(settings, match);
        else if (Math.abs(swaps - this.swaps) % 2 === 1)
          this.sides = { A: opposite(this.sides.A), B: opposite(this.sides.B) };
        this.swaps = swaps;
        this.source = "rules";
      }
      if (
        !evidence?.[1].conflict &&
        !["warmup", "waiting", "gameover"].includes(match.mapPhase) &&
        !["warmup", "waiting", "gameover"].includes(match.phase)
      ) {
        for (const player of players) {
          const slot = player.team === this.sides.A ? "A" : "B";
          const other = slot === "A" ? "B" : "A";
          if (!this.members[other].has(player.id))
            this.members[slot].add(player.id);
        }
        for (const slot of slots)
          while (this.members[slot].size > 64)
            this.members[slot].delete(this.members[slot].values().next().value);
      }
    }
    this.roundIndex = index;
    this.wasWarmup = warmup;
    return {
      ...match,
      teamSides: { ...this.sides },
      teamSideSource: this.source,
    };
  }
}
