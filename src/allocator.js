/**
 * Deterministic group allocator.
 *
 * Participants are assigned to one permanent group.  The objective is evaluated
 * separately for every attendance day, so a group that is balanced overall but
 * badly unbalanced on (for example) Friday is still penalised.
 */

export const DEFAULT_WEIGHTS = Object.freeze({
  daySize: 12,
  dayGender: 8,
  dayRegion: 3,
  overallRegion: 2,
  leader: 10,
  overallSize: 1,
  emptyGroup: 25,
});

const EPSILON = 1e-10;

/**
 * @typedef {Object} Participant
 * @property {string|number} id
 * @property {string} name
 * @property {string} gender
 * @property {string} region
 * @property {Array<string>} days
 * @property {boolean} [isLeader]
 * @property {string|number|null} [fixedGroup]
 */

/**
 * Allocate participants to groups.
 *
 * @param {Participant[]} participants
 * @param {Object} [options]
 * @param {number} [options.groupCount=10]
 * @param {Array<string|number>} [options.groupIds]
 * @param {Array<string>} [options.days]
 * @param {string|number} [options.seed=1]
 * @param {number} [options.restarts=4]
 * @param {number} [options.maxIterations]
 * @param {Partial<typeof DEFAULT_WEIGHTS>} [options.weights]
 * @returns {{groups: Array, assignments: Array, score: number, diagnostics: Object, warnings: Array}}
 */
export function allocateGroups(participants, options = {}) {
  if (!Array.isArray(participants)) {
    throw new TypeError('participants must be an array');
  }
  if (options == null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object');
  }

  const warnings = [];
  const groupCount = resolveGroupCount(options);
  const groupIds = resolveGroupIds(options.groupIds, groupCount, warnings);
  const weights = resolveWeights(options.weights);
  const seed = String(options.seed ?? 1);
  const people = normalizeParticipants(participants, warnings);
  const model = buildModel(people, groupCount, groupIds, options.days, warnings);

  if (people.length === 0) {
    warnings.push(warning('NO_PARTICIPANTS', '배정할 참가자가 없습니다.'));
  }
  if (people.length > 0 && groupCount > people.length) {
    warnings.push(warning(
      'MORE_GROUPS_THAN_PARTICIPANTS',
      `조 수(${groupCount})가 참가자 수(${people.length})보다 많아 빈 조가 생깁니다.`,
      { groupCount, participantCount: people.length },
    ));
  }
  if (model.days.length === 0 && people.length > 0) {
    warnings.push(warning(
      'NO_ATTENDANCE_DAYS',
      '참가자에게 지정된 참석 날짜가 없어 날짜별 균형은 계산하지 않았습니다.',
    ));
  }

  resolveFixedAssignments(people, model, warnings);
  addConstraintWarnings(people, model, warnings);

  const requestedRestarts = toBoundedInteger(options.restarts, 4, 1, 30);
  const restarts = people.some((person) => person.fixedIndex == null)
    ? requestedRestarts
    : 1;
  const defaultIterations = Math.max(500, people.length * 25);
  const maxIterations = toBoundedInteger(options.maxIterations, defaultIterations, 0, 100000);

  let best = null;
  let scoreEvaluations = 0;
  for (let restart = 0; restart < restarts; restart += 1) {
    const rng = createSeededRandom(`${seed}:${restart}`);
    const assignment = greedyAssignment(people, model, weights, rng, () => {
      scoreEvaluations += 1;
    });
    const improved = improveAssignment(
      assignment,
      people,
      model,
      weights,
      rng,
      maxIterations,
      () => {
        scoreEvaluations += 1;
      },
    );

    if (best == null || improved.score < best.score - EPSILON) {
      best = improved;
    }
  }

  // An empty input still needs a concrete assignment value for diagnostics.
  const finalAssignment = best?.assignment ?? [];
  const evaluated = evaluateAssignment(finalAssignment, people, model, weights);
  scoreEvaluations += 1;
  const diagnostics = createDiagnostics(
    evaluated,
    people,
    model,
    weights,
    seed,
    restarts,
    maxIterations,
    scoreEvaluations,
  );
  addResultWarnings(diagnostics, warnings);

  const groups = Array.from({ length: groupCount }, (_, groupIndex) => {
    const memberIndexes = [];
    for (let personIndex = 0; personIndex < finalAssignment.length; personIndex += 1) {
      if (finalAssignment[personIndex] === groupIndex) memberIndexes.push(personIndex);
    }
    const summary = diagnostics.groups[groupIndex];
    return {
      index: groupIndex,
      id: groupIds[groupIndex],
      members: memberIndexes.map((personIndex) => participants[personIndex]),
      memberIds: memberIndexes.map((personIndex) => people[personIndex].id),
      leaderCount: summary.leaderCount,
      fixedMemberCount: summary.fixedMemberCount,
      dayCounts: { ...summary.dayCounts },
      genderCounts: { ...summary.genderCounts },
      regionCounts: { ...summary.regionCounts },
    };
  });

  const assignments = Array.from(finalAssignment, (groupIndex, participantIndex) => ({
    participantIndex,
    participantId: people[participantIndex].id,
    groupIndex,
    groupId: groupIds[groupIndex],
    fixed: people[participantIndex].fixedIndex != null,
  }));

  return {
    groups,
    assignments,
    score: round(evaluated.score),
    diagnostics,
    warnings: deduplicateWarnings(warnings),
  };
}

function resolveGroupCount(options) {
  const candidate = options.groupCount ?? (Array.isArray(options.groupIds) ? options.groupIds.length : 10);
  if (!Number.isInteger(candidate) || candidate < 1 || candidate > 1000) {
    throw new RangeError('groupCount must be an integer between 1 and 1000');
  }
  return candidate;
}

function resolveGroupIds(input, groupCount, warnings) {
  if (input == null) {
    return Array.from({ length: groupCount }, (_, index) => index + 1);
  }
  if (!Array.isArray(input) || input.length !== groupCount) {
    throw new RangeError('groupIds must be an array whose length equals groupCount');
  }
  const keys = input.map(groupIdKey);
  if (new Set(keys).size !== keys.length) {
    throw new RangeError('groupIds must be unique');
  }
  if (input.some((id) => id == null || String(id).trim() === '')) {
    warnings.push(warning(
      'EMPTY_GROUP_ID',
      '빈 조 식별자는 배열 순번으로만 고정 조를 찾습니다.',
    ));
  }
  return [...input];
}

function resolveWeights(customWeights) {
  if (customWeights == null) return { ...DEFAULT_WEIGHTS };
  if (typeof customWeights !== 'object' || Array.isArray(customWeights)) {
    throw new TypeError('weights must be an object');
  }
  const aliases = {
    headcount: 'daySize',
    gender: 'dayGender',
    region: 'dayRegion',
    leaders: 'leader',
  };
  const weights = { ...DEFAULT_WEIGHTS };
  for (const [inputKey, value] of Object.entries(customWeights)) {
    const key = aliases[inputKey] ?? inputKey;
    if (!(key in DEFAULT_WEIGHTS)) continue;
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`weight ${inputKey} must be a non-negative finite number`);
    }
    weights[key] = value;
  }
  return weights;
}

function normalizeParticipants(participants, warnings) {
  const seenIds = new Map();
  return participants.map((source, sourceIndex) => {
    if (source == null || typeof source !== 'object' || Array.isArray(source)) {
      throw new TypeError(`participants[${sourceIndex}] must be an object`);
    }

    const rawId = source.id;
    const idMissing = rawId == null || String(rawId).trim() === '';
    const id = idMissing ? `participant-${sourceIndex + 1}` : rawId;
    if (idMissing) {
      warnings.push(warning(
        'MISSING_PARTICIPANT_ID',
        `${sourceIndex + 1}번째 참가자의 id가 없어 임시 id를 사용했습니다.`,
        { participantIndex: sourceIndex, generatedId: id },
      ));
    }
    const idKey = `${typeof id}:${String(id)}`;
    if (seenIds.has(idKey)) {
      warnings.push(warning(
        'DUPLICATE_PARTICIPANT_ID',
        `중복 참가자 id(${String(id)})가 있습니다. assignments에서는 participantIndex로 구분하세요.`,
        { participantId: id, participantIndex: sourceIndex, firstIndex: seenIds.get(idKey) },
      ));
    } else {
      seenIds.set(idKey, sourceIndex);
    }

    const gender = normalizeGender(source.gender);
    const region = normalizeLabel(source.region, '미지정');
    if (gender === '미지정') {
      warnings.push(warning(
        'MISSING_GENDER',
        `${participantLabel(source, sourceIndex)}의 성별이 없어 '미지정'으로 분류했습니다.`,
        { participantId: id, participantIndex: sourceIndex },
      ));
    }
    if (region === '미지정') {
      warnings.push(warning(
        'MISSING_REGION',
        `${participantLabel(source, sourceIndex)}의 노회가 없어 '미지정'으로 분류했습니다.`,
        { participantId: id, participantIndex: sourceIndex },
      ));
    }

    let inputDays = source.days;
    if (inputDays == null) inputDays = [];
    if (!Array.isArray(inputDays)) {
      warnings.push(warning(
        'INVALID_DAYS',
        `${participantLabel(source, sourceIndex)}의 days가 배열이 아니어서 하나의 날짜로 처리했습니다.`,
        { participantId: id, participantIndex: sourceIndex },
      ));
      inputDays = [inputDays];
    }
    const days = unique(inputDays
      .map((day) => normalizeLabel(day, ''))
      .filter(Boolean));
    if (days.length === 0) {
      warnings.push(warning(
        'NO_PARTICIPANT_DAYS',
        `${participantLabel(source, sourceIndex)}에게 참석 날짜가 없습니다. 전체 인원·노회 균형에만 반영됩니다.`,
        { participantId: id, participantIndex: sourceIndex },
      ));
    }

    return {
      sourceIndex,
      id,
      name: normalizeLabel(source.name, String(id)),
      gender,
      region,
      days,
      dayIndexes: [],
      isLeader: Boolean(source.isLeader),
      fixedGroup: source.fixedGroup,
      fixedIndex: null,
    };
  });
}

function normalizeGender(value) {
  const label = normalizeLabel(value, '미지정');
  if (label === '미지정') return label;
  const compact = label.toLowerCase().replace(/[\s_-]+/g, '');
  if (['남', '남자', '남성', 'm', 'male', 'man'].includes(compact)) return '남';
  if (['여', '여자', '여성', 'f', 'female', 'woman'].includes(compact)) return '여';
  return label;
}

function normalizeLabel(value, fallback) {
  if (value == null) return fallback;
  const label = String(value).trim();
  return label || fallback;
}

function participantLabel(source, index) {
  return normalizeLabel(source.name, `${index + 1}번째 참가자`);
}

function buildModel(people, groupCount, groupIds, requestedDays, warnings) {
  let days = [];
  if (requestedDays != null) {
    if (!Array.isArray(requestedDays)) throw new TypeError('options.days must be an array');
    days = unique(requestedDays.map((day) => normalizeLabel(day, '')).filter(Boolean));
  } else {
    for (const person of people) {
      for (const day of person.days) {
        if (!days.includes(day)) days.push(day);
      }
    }
  }

  const genders = unique(people.map((person) => person.gender));
  const regions = unique(people.map((person) => person.region));
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  const genderIndex = new Map(genders.map((gender, index) => [gender, index]));
  const regionIndex = new Map(regions.map((region, index) => [region, index]));

  for (const person of people) {
    person.dayIndexes = person.days
      .map((day) => dayIndex.get(day))
      .filter((index) => index != null);
    person.genderIndex = genderIndex.get(person.gender);
    person.regionIndex = regionIndex.get(person.region);
  }

  const dayTotals = new Int32Array(days.length);
  const dayGenderTotals = days.map(() => new Int32Array(genders.length));
  const dayRegionTotals = days.map(() => new Int32Array(regions.length));
  const regionTotals = new Int32Array(regions.length);
  const genderTotals = new Int32Array(genders.length);
  let leaderTotal = 0;
  for (const person of people) {
    regionTotals[person.regionIndex] += 1;
    genderTotals[person.genderIndex] += 1;
    if (person.isLeader) leaderTotal += 1;
    for (const index of person.dayIndexes) {
      dayTotals[index] += 1;
      dayGenderTotals[index][person.genderIndex] += 1;
      dayRegionTotals[index][person.regionIndex] += 1;
    }
  }

  if (requestedDays != null) {
    for (let index = 0; index < days.length; index += 1) {
      if (dayTotals[index] === 0) {
        warnings.push(warning(
          'EMPTY_DAY',
          `${days[index]}에는 참석자가 없습니다.`,
          { day: days[index] },
        ));
      }
    }
  }

  return {
    groupCount,
    groupIds,
    days,
    genders,
    regions,
    dayTotals,
    dayGenderTotals,
    dayRegionTotals,
    regionTotals,
    genderTotals,
    leaderTotal,
    participantTotal: people.length,
  };
}

function resolveFixedAssignments(people, model, warnings) {
  for (const person of people) {
    if (person.fixedGroup == null || person.fixedGroup === '') continue;
    const fixedIndex = findGroupIndex(person.fixedGroup, model.groupIds);
    if (fixedIndex == null) {
      warnings.push(warning(
        'INVALID_FIXED_GROUP',
        `${person.name}의 고정 조(${String(person.fixedGroup)})를 찾을 수 없어 자동 배정합니다.`,
        { participantId: person.id, participantIndex: person.sourceIndex, fixedGroup: person.fixedGroup },
      ));
      continue;
    }
    person.fixedIndex = fixedIndex;
  }
}

function findGroupIndex(fixedGroup, groupIds) {
  const exactKey = groupIdKey(fixedGroup);
  let index = groupIds.findIndex((groupId) => groupIdKey(groupId) === exactKey);
  if (index >= 0) return index;

  const comparable = normalizeLabel(fixedGroup, '').toLocaleLowerCase();
  index = groupIds.findIndex(
    (groupId) => normalizeLabel(groupId, '').toLocaleLowerCase() === comparable,
  );
  if (index >= 0) return index;

  // "1조" 같은 표시값도 먼저 실제 groupId "1"과 대조한다. 그래야
  // numeric groupIds=[0, 1]에서도 "1", 1, "1조"가 같은 조를 뜻한다.
  const suffixed = comparable.match(/^(.+?)\s*조$/u);
  if (suffixed) {
    index = groupIds.findIndex(
      (groupId) => normalizeLabel(groupId, '').toLocaleLowerCase() === suffixed[1].trim(),
    );
    if (index >= 0) return index;
  }

  if (typeof fixedGroup === 'number' && Number.isInteger(fixedGroup) && fixedGroup === 0) {
    return 0;
  }
  const match = comparable.match(/^(\d+)\s*조?$/u);
  if (match) {
    const oneBased = Number(match[1]);
    if (oneBased >= 1 && oneBased <= groupIds.length) return oneBased - 1;
  }
  return null;
}

function groupIdKey(value) {
  return `${typeof value}:${String(value)}`;
}

function addConstraintWarnings(people, model, warnings) {
  if (model.leaderTotal > model.groupCount) {
    warnings.push(warning(
      'MORE_LEADERS_THAN_GROUPS',
      `조장 ${model.leaderTotal}명을 ${model.groupCount}개 조에 한 명씩만 배치할 수 없습니다.`,
      { leaderCount: model.leaderTotal, groupCount: model.groupCount },
    ));
  }
  const fixedLeaderCounts = new Int32Array(model.groupCount);
  const fixedCounts = new Int32Array(model.groupCount);
  for (const person of people) {
    if (person.fixedIndex == null) continue;
    fixedCounts[person.fixedIndex] += 1;
    if (person.isLeader) fixedLeaderCounts[person.fixedIndex] += 1;
  }
  for (let groupIndex = 0; groupIndex < model.groupCount; groupIndex += 1) {
    if (fixedLeaderCounts[groupIndex] > 1) {
      warnings.push(warning(
        'FIXED_LEADER_CONFLICT',
        `${String(model.groupIds[groupIndex])}조에 고정된 조장이 ${fixedLeaderCounts[groupIndex]}명입니다.`,
        { groupIndex, groupId: model.groupIds[groupIndex], count: fixedLeaderCounts[groupIndex] },
      ));
    }
    const targetCeiling = Math.ceil(people.length / model.groupCount);
    if (fixedCounts[groupIndex] > targetCeiling) {
      warnings.push(warning(
        'FIXED_GROUP_OVERLOAD',
        `${String(model.groupIds[groupIndex])}조의 고정 인원(${fixedCounts[groupIndex]}명)이 균등 목표(${targetCeiling}명)를 넘습니다.`,
        { groupIndex, groupId: model.groupIds[groupIndex], count: fixedCounts[groupIndex], targetCeiling },
      ));
    }
  }
}

function greedyAssignment(people, model, weights, rng, onEvaluate) {
  const assignment = new Int32Array(people.length);
  assignment.fill(-1);
  for (let index = 0; index < people.length; index += 1) {
    if (people[index].fixedIndex != null) assignment[index] = people[index].fixedIndex;
  }

  const tieBreakers = people.map(() => rng());
  const movable = people
    .map((person, index) => ({ person, index, tie: tieBreakers[index] }))
    .filter(({ person }) => person.fixedIndex == null)
    .sort((a, b) => {
      const priorityDifference = placementPriority(b.person, model) - placementPriority(a.person, model);
      return Math.abs(priorityDifference) > EPSILON ? priorityDifference : a.tie - b.tie;
    });

  for (const { index } of movable) {
    const candidateGroups = shuffle(
      Array.from({ length: model.groupCount }, (_, groupIndex) => groupIndex),
      rng,
    );
    let bestGroup = candidateGroups[0];
    let bestScore = Infinity;
    for (const groupIndex of candidateGroups) {
      assignment[index] = groupIndex;
      const score = evaluateAssignment(assignment, people, model, weights).score;
      onEvaluate();
      if (score < bestScore - EPSILON) {
        bestScore = score;
        bestGroup = groupIndex;
      }
    }
    assignment[index] = bestGroup;
  }
  return assignment;
}

function placementPriority(person, model) {
  const leaderPriority = person.isLeader ? 1_000_000 : 0;
  const attendancePriority = person.dayIndexes.length * 10_000;
  const regionRarity = model.regionTotals[person.regionIndex] > 0
    ? 1000 / model.regionTotals[person.regionIndex]
    : 0;
  const genderRarity = model.genderTotals[person.genderIndex] > 0
    ? 100 / model.genderTotals[person.genderIndex]
    : 0;
  return leaderPriority + attendancePriority + regionRarity + genderRarity;
}

function improveAssignment(initialAssignment, people, model, weights, rng, maxIterations, onEvaluate) {
  const assignment = Int32Array.from(initialAssignment);
  const movable = people
    .map((person, index) => (person.fixedIndex == null ? index : -1))
    .filter((index) => index >= 0);
  let currentScore = evaluateAssignment(assignment, people, model, weights).score;
  onEvaluate();

  // Coordinate descent makes every single-person move locally optimal.
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const personIndex of shuffle([...movable], rng)) {
      const originalGroup = assignment[personIndex];
      let bestGroup = originalGroup;
      let bestScore = currentScore;
      for (const candidateGroup of shuffle(
        Array.from({ length: model.groupCount }, (_, index) => index),
        rng,
      )) {
        if (candidateGroup === originalGroup) continue;
        assignment[personIndex] = candidateGroup;
        const candidateScore = evaluateAssignment(assignment, people, model, weights).score;
        onEvaluate();
        if (candidateScore < bestScore - EPSILON) {
          bestScore = candidateScore;
          bestGroup = candidateGroup;
        }
      }
      assignment[personIndex] = bestGroup;
      if (bestGroup !== originalGroup) {
        currentScore = bestScore;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Pair swaps can escape a move-local optimum without changing group sizes.
  let attempts = 0;
  let staleAttempts = 0;
  while (attempts < maxIterations && staleAttempts < Math.max(100, movable.length * 8)) {
    attempts += 1;
    if (movable.length < 2) break;
    const firstPosition = Math.floor(rng() * movable.length);
    let secondPosition = Math.floor(rng() * (movable.length - 1));
    if (secondPosition >= firstPosition) secondPosition += 1;
    const first = movable[firstPosition];
    const second = movable[secondPosition];
    const firstGroup = assignment[first];
    const secondGroup = assignment[second];
    if (firstGroup === secondGroup) {
      staleAttempts += 1;
      continue;
    }

    assignment[first] = secondGroup;
    assignment[second] = firstGroup;
    const candidateScore = evaluateAssignment(assignment, people, model, weights).score;
    onEvaluate();
    if (candidateScore < currentScore - EPSILON) {
      currentScore = candidateScore;
      staleAttempts = 0;
    } else {
      assignment[first] = firstGroup;
      assignment[second] = secondGroup;
      staleAttempts += 1;
    }
  }

  // Swaps can make a previously unhelpful move beneficial, so finish with one
  // more deterministic-by-seed move pass.
  for (const personIndex of shuffle([...movable], rng)) {
    const originalGroup = assignment[personIndex];
    let bestGroup = originalGroup;
    let bestScore = currentScore;
    for (let candidateGroup = 0; candidateGroup < model.groupCount; candidateGroup += 1) {
      if (candidateGroup === originalGroup) continue;
      assignment[personIndex] = candidateGroup;
      const candidateScore = evaluateAssignment(assignment, people, model, weights).score;
      onEvaluate();
      if (candidateScore < bestScore - EPSILON) {
        bestScore = candidateScore;
        bestGroup = candidateGroup;
      }
    }
    assignment[personIndex] = bestGroup;
    if (bestGroup !== originalGroup) currentScore = bestScore;
  }

  return { assignment, score: currentScore };
}

function evaluateAssignment(assignment, people, model, weights) {
  const counts = createEmptyCounts(model);
  for (let personIndex = 0; personIndex < people.length; personIndex += 1) {
    const groupIndex = assignment[personIndex];
    if (groupIndex == null || groupIndex < 0 || groupIndex >= model.groupCount) continue;
    const person = people[personIndex];
    counts.groupSizes[groupIndex] += 1;
    counts.genders[person.genderIndex][groupIndex] += 1;
    counts.regions[person.regionIndex][groupIndex] += 1;
    if (person.isLeader) counts.leaders[groupIndex] += 1;
    if (person.fixedIndex != null) counts.fixed[groupIndex] += 1;
    for (const dayIndex of person.dayIndexes) {
      const day = counts.days[dayIndex];
      day.sizes[groupIndex] += 1;
      day.genders[person.genderIndex][groupIndex] += 1;
      day.regions[person.regionIndex][groupIndex] += 1;
    }
  }

  const raw = {
    daySize: 0,
    dayGender: 0,
    dayRegion: 0,
    overallRegion: 0,
    leader: 0,
    overallSize: 0,
    emptyGroup: 0,
  };
  const groupCount = model.groupCount;

  raw.overallSize = variancePenalty(counts.groupSizes, model.participantTotal / groupCount);
  raw.leader = variancePenalty(counts.leaders, model.leaderTotal / groupCount);
  for (let regionIndex = 0; regionIndex < model.regions.length; regionIndex += 1) {
    raw.overallRegion += variancePenalty(
      counts.regions[regionIndex],
      model.regionTotals[regionIndex] / groupCount,
    );
  }

  for (let dayIndex = 0; dayIndex < model.days.length; dayIndex += 1) {
    const dayCounts = counts.days[dayIndex];
    const total = model.dayTotals[dayIndex];
    if (total === 0) continue;
    raw.daySize += variancePenalty(dayCounts.sizes, total / groupCount);

    // Gender is a ratio objective: each group's expected gender counts are
    // based on that group's attendance count and the day's overall ratio.
    for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
      const size = dayCounts.sizes[groupIndex];
      if (size === 0) continue;
      for (let genderIndex = 0; genderIndex < model.genders.length; genderIndex += 1) {
        const ratio = model.dayGenderTotals[dayIndex][genderIndex] / total;
        const expected = size * ratio;
        const difference = dayCounts.genders[genderIndex][groupIndex] - expected;
        raw.dayGender += (difference * difference) / Math.max(1, size);
      }
    }

    for (let regionIndex = 0; regionIndex < model.regions.length; regionIndex += 1) {
      raw.dayRegion += variancePenalty(
        dayCounts.regions[regionIndex],
        model.dayRegionTotals[dayIndex][regionIndex] / groupCount,
      );
    }
  }

  if (model.participantTotal >= groupCount) {
    raw.emptyGroup = Array.from(counts.groupSizes).filter((count) => count === 0).length;
  }
  const weighted = {};
  let score = 0;
  for (const key of Object.keys(DEFAULT_WEIGHTS)) {
    weighted[key] = raw[key] * weights[key];
    score += weighted[key];
  }
  return { score, raw, weighted, counts };
}

function createEmptyCounts(model) {
  const matrix = (rowCount) => Array.from(
    { length: rowCount },
    () => new Int32Array(model.groupCount),
  );
  return {
    groupSizes: new Int32Array(model.groupCount),
    leaders: new Int32Array(model.groupCount),
    fixed: new Int32Array(model.groupCount),
    genders: matrix(model.genders.length),
    regions: matrix(model.regions.length),
    days: model.days.map(() => ({
      sizes: new Int32Array(model.groupCount),
      genders: matrix(model.genders.length),
      regions: matrix(model.regions.length),
    })),
  };
}

function variancePenalty(values, target) {
  let result = 0;
  const divisor = Math.max(1, target);
  for (const value of values) {
    const difference = value - target;
    result += (difference * difference) / divisor;
  }
  return result;
}

function createDiagnostics(evaluated, people, model, weights, seed, restarts, maxIterations, scoreEvaluations) {
  const { counts } = evaluated;
  const groups = Array.from({ length: model.groupCount }, (_, groupIndex) => ({
    index: groupIndex,
    id: model.groupIds[groupIndex],
    count: counts.groupSizes[groupIndex],
    leaderCount: counts.leaders[groupIndex],
    fixedMemberCount: counts.fixed[groupIndex],
    dayCounts: Object.fromEntries(model.days.map(
      (day, dayIndex) => [day, counts.days[dayIndex].sizes[groupIndex]],
    )),
    genderCounts: categoryCounts(model.genders, counts.genders, groupIndex),
    regionCounts: categoryCounts(model.regions, counts.regions, groupIndex),
  }));

  const days = model.days.map((day, dayIndex) => {
    const dayCounts = counts.days[dayIndex];
    const genders = Object.fromEntries(model.genders.map((gender, genderIndex) => [
      gender,
      {
        total: model.dayGenderTotals[dayIndex][genderIndex],
        byGroup: Array.from(dayCounts.genders[genderIndex]),
        ...spread(dayCounts.genders[genderIndex]),
      },
    ]));
    const regions = Object.fromEntries(model.regions.map((region, regionIndex) => [
      region,
      {
        total: model.dayRegionTotals[dayIndex][regionIndex],
        byGroup: Array.from(dayCounts.regions[regionIndex]),
        ...spread(dayCounts.regions[regionIndex]),
      },
    ]));
    return {
      day,
      total: model.dayTotals[dayIndex],
      targetPerGroup: round(model.dayTotals[dayIndex] / model.groupCount),
      byGroup: Array.from(dayCounts.sizes),
      spread: spread(dayCounts.sizes),
      genderTotals: Object.fromEntries(model.genders.map(
        (gender, index) => [gender, model.dayGenderTotals[dayIndex][index]],
      )),
      regionTotals: Object.fromEntries(model.regions.map(
        (region, index) => [region, model.dayRegionTotals[dayIndex][index]],
      )),
      genders,
      regions,
      groups: Array.from({ length: model.groupCount }, (_, groupIndex) => ({
        index: groupIndex,
        id: model.groupIds[groupIndex],
        count: dayCounts.sizes[groupIndex],
        genderCounts: categoryCounts(model.genders, dayCounts.genders, groupIndex),
        regionCounts: categoryCounts(model.regions, dayCounts.regions, groupIndex),
      })),
    };
  });

  const regions = Object.fromEntries(model.regions.map((region, regionIndex) => [
    region,
    {
      total: model.regionTotals[regionIndex],
      byGroup: Array.from(counts.regions[regionIndex]),
      ...spread(counts.regions[regionIndex]),
    },
  ]));
  const genders = Object.fromEntries(model.genders.map((gender, genderIndex) => [
    gender,
    {
      total: model.genderTotals[genderIndex],
      byGroup: Array.from(counts.genders[genderIndex]),
      ...spread(counts.genders[genderIndex]),
    },
  ]));

  const summary = {
    overallCountSpread: spread(counts.groupSizes),
    maxDayCountDifference: maximum(days.map((day) => day.spread.difference)),
    maxDayGenderDifference: maximum(days.flatMap(
      (day) => Object.values(day.genders).map((item) => item.difference),
    )),
    maxDayRegionDifference: maximum(days.flatMap(
      (day) => Object.values(day.regions).map((item) => item.difference),
    )),
    maxOverallRegionDifference: maximum(Object.values(regions).map((item) => item.difference)),
    leaderDifference: spread(counts.leaders).difference,
  };

  return {
    seed,
    groupCount: model.groupCount,
    participantCount: people.length,
    days,
    groups,
    genders,
    regions,
    leaders: {
      total: model.leaderTotal,
      byGroup: Array.from(counts.leaders),
      ...spread(counts.leaders),
    },
    fixedAssignments: people
      .filter((person) => person.fixedIndex != null)
      .map((person) => ({
        participantIndex: person.sourceIndex,
        participantId: person.id,
        groupIndex: person.fixedIndex,
        groupId: model.groupIds[person.fixedIndex],
      })),
    scoreBreakdown: {
      raw: mapRounded(evaluated.raw),
      weighted: mapRounded(evaluated.weighted),
      weights: { ...weights },
      total: round(evaluated.score),
    },
    summary,
    search: {
      restarts,
      maxIterationsPerRestart: maxIterations,
      scoreEvaluations,
    },
  };
}

function categoryCounts(categories, matrices, groupIndex) {
  return Object.fromEntries(categories.map(
    (category, categoryIndex) => [category, matrices[categoryIndex][groupIndex]],
  ));
}

function spread(values) {
  const list = Array.from(values);
  if (list.length === 0) return { min: 0, max: 0, difference: 0 };
  const min = Math.min(...list);
  const max = Math.max(...list);
  return { min, max, difference: max - min };
}

function addResultWarnings(diagnostics, warnings) {
  for (const day of diagnostics.days) {
    if (day.spread.difference > 1) {
      warnings.push(warning(
        'DAY_SIZE_IMBALANCE',
        `${day.day}의 조별 인원 차이가 최대 ${day.spread.difference}명입니다.`,
        { day: day.day, ...day.spread },
      ));
    }
  }
  for (const [region, result] of Object.entries(diagnostics.regions)) {
    if (result.difference > 1) {
      warnings.push(warning(
        'REGION_IMBALANCE',
        `${region} 노회의 조별 인원 차이가 최대 ${result.difference}명입니다.`,
        { region, min: result.min, max: result.max, difference: result.difference },
      ));
    }
  }
  if (diagnostics.leaders.difference > 1) {
    warnings.push(warning(
      'LEADER_IMBALANCE',
      `조별 조장 수 차이가 최대 ${diagnostics.leaders.difference}명입니다.`,
      {
        min: diagnostics.leaders.min,
        max: diagnostics.leaders.max,
        difference: diagnostics.leaders.difference,
      },
    ));
  }
}

function warning(code, message, details = {}) {
  return { code, message, ...details };
}

function deduplicateWarnings(warnings) {
  const seen = new Set();
  return warnings.filter((item) => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mapRounded(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, round(value)]));
}

function round(value) {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function maximum(values) {
  return values.length === 0 ? 0 : Math.max(...values);
}

function unique(values) {
  return [...new Set(values)];
}

function toBoundedInteger(value, fallback, minimum, maximum) {
  if (value == null) return fallback;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

function shuffle(values, rng) {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rng() * (index + 1));
    [values[index], values[other]] = [values[other], values[index]];
  }
  return values;
}

function createSeededRandom(seed) {
  // FNV-1a turns arbitrary strings into a stable 32-bit state; mulberry32 is
  // then used as the small, deterministic PRNG.
  let state = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    state ^= seed.charCodeAt(index);
    state = Math.imul(state, 16777619);
  }
  state >>>= 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export default allocateGroups;
