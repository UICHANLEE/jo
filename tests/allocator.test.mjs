import test from 'node:test';
import assert from 'node:assert/strict';

import allocateGroups, { DEFAULT_WEIGHTS } from '../src/allocator.js';

function participant(id, gender, region, days, extra = {}) {
  return { id, name: `참가자 ${id}`, gender, region, days, ...extra };
}

test('assigns every participant exactly once and balances each attendance day', () => {
  const participants = [];
  for (let index = 0; index < 24; index += 1) {
    participants.push(participant(
      `p${index + 1}`,
      index % 2 === 0 ? '남' : '여',
      ['서울', '영남', '부산', '서부'][index % 4],
      index < 16 ? ['수', '목'] : ['목', '금'],
      { isLeader: index < 4 },
    ));
  }

  const result = allocateGroups(participants, {
    groupCount: 4,
    seed: 'balanced-sample',
    maxIterations: 1200,
  });

  const allocatedIds = result.groups.flatMap((group) => group.memberIds);
  assert.equal(allocatedIds.length, participants.length);
  assert.equal(new Set(allocatedIds).size, participants.length);
  assert.deepEqual([...allocatedIds].sort(), participants.map(({ id }) => id).sort());

  for (const day of result.diagnostics.days) {
    assert.ok(day.spread.difference <= 1, `${day.day} 인원 편차가 1 이하여야 함`);
  }
  assert.ok(result.diagnostics.leaders.difference <= 1);
  assert.ok(result.diagnostics.summary.maxOverallRegionDifference <= 1);
  assert.equal(result.score, result.diagnostics.scoreBreakdown.total);
});

test('honours fixedGroup forms and keeps leaders spread out when possible', () => {
  const participants = [
    participant('l1', '남', '서울', ['수', '목'], { isLeader: true, fixedGroup: 1 }),
    participant('l2', '여', '영남', ['수', '목'], { isLeader: true, fixedGroup: '2조' }),
    participant('l3', '남', '부산', ['수', '목'], { isLeader: true }),
    participant('l4', '여', '서부', ['수', '목'], { isLeader: true }),
    participant('m1', '남', '서울', ['수']),
    participant('m2', '여', '영남', ['목']),
    participant('m3', '남', '부산', ['수']),
    participant('m4', '여', '서부', ['목']),
    participant('m5', '남', '서울', ['수', '목']),
    participant('m6', '여', '영남', ['수', '목']),
    participant('m7', '남', '부산', ['수', '목']),
    participant('m8', '여', '서부', ['수', '목']),
  ];

  const result = allocateGroups(participants, { groupCount: 4, seed: 777 });
  const byId = new Map(result.assignments.map((item) => [item.participantId, item]));

  assert.equal(byId.get('l1').groupIndex, 0);
  assert.equal(byId.get('l2').groupIndex, 1);
  assert.equal(byId.get('l1').fixed, true);
  assert.equal(byId.get('l2').fixed, true);
  assert.deepEqual(result.diagnostics.leaders.byGroup, [1, 1, 1, 1]);
  assert.deepEqual(
    result.diagnostics.fixedAssignments.map((item) => item.participantId).sort(),
    ['l1', 'l2'],
  );
});

test('same seed is reproducible and caller objects are not mutated', () => {
  const participants = Array.from({ length: 18 }, (_, index) => participant(
    index + 1,
    index % 3 === 0 ? 'female' : 'male',
    ['서울', '부산', '영남'][index % 3],
    index % 2 === 0 ? ['수', '금'] : ['목', '금'],
  ));
  const before = structuredClone(participants);
  const options = { groupCount: 5, seed: 'repeat-me', restarts: 3, maxIterations: 500 };

  const first = allocateGroups(participants, options);
  const second = allocateGroups(participants, options);
  const assignmentShape = (result) => result.groups.map((group) => group.memberIds);

  assert.deepEqual(assignmentShape(first), assignmentShape(second));
  assert.equal(first.score, second.score);
  assert.deepEqual(first.diagnostics.scoreBreakdown, second.diagnostics.scoreBreakdown);
  assert.deepEqual(participants, before);
});

test('returns useful diagnostics and warnings for invalid or impossible constraints', () => {
  const participants = [
    participant('same', '', '', [], { isLeader: true, fixedGroup: 1 }),
    participant('same', '여', '서울', '금', { isLeader: true, fixedGroup: 1 }),
    participant('third', '남', '서울', ['금'], { isLeader: true, fixedGroup: '없는조' }),
  ];

  const result = allocateGroups(participants, {
    groupCount: 2,
    groupIds: ['A', 'B'],
    seed: 10,
    weights: { gender: DEFAULT_WEIGHTS.dayGender + 1 },
  });
  const codes = new Set(result.warnings.map(({ code }) => code));

  assert.ok(codes.has('DUPLICATE_PARTICIPANT_ID'));
  assert.ok(codes.has('MISSING_GENDER'));
  assert.ok(codes.has('MISSING_REGION'));
  assert.ok(codes.has('INVALID_DAYS'));
  assert.ok(codes.has('INVALID_FIXED_GROUP'));
  assert.ok(codes.has('MORE_LEADERS_THAN_GROUPS'));
  assert.equal(result.groups.length, 2);
  assert.equal(result.assignments.length, 3);
  assert.ok(result.diagnostics.days.some(({ day }) => day === '금'));
  assert.ok(result.diagnostics.regions.서울);
  assert.equal(result.diagnostics.scoreBreakdown.weights.dayGender, DEFAULT_WEIGHTS.dayGender + 1);
});

test('supports custom group ids for hard fixed assignments', () => {
  const participants = [
    participant('a', '남', '서울', ['수'], { fixedGroup: '파랑' }),
    participant('b', '여', '부산', ['수']),
    participant('c', '남', '서울', ['수']),
  ];
  const result = allocateGroups(participants, {
    groupCount: 2,
    groupIds: ['빨강', '파랑'],
    seed: 'custom-groups',
  });
  const fixed = result.assignments.find(({ participantId }) => participantId === 'a');
  assert.equal(fixed.groupIndex, 1);
  assert.equal(fixed.groupId, '파랑');
  assert.equal(fixed.fixed, true);
});

test('numeric custom group ids interpret number, numeric text, and 조 suffix consistently', () => {
  const participants = [
    participant('number', '남', '서울', ['수'], { fixedGroup: 1 }),
    participant('text', '여', '부산', ['수'], { fixedGroup: '1' }),
    participant('suffix', '남', '영남', ['수'], { fixedGroup: '1조' }),
  ];
  const result = allocateGroups(participants, { groupCount: 2, groupIds: [0, 1] });
  const assignments = new Map(result.assignments.map((item) => [item.participantId, item.groupIndex]));
  assert.equal(assignments.get('number'), 1);
  assert.equal(assignments.get('text'), 1);
  assert.equal(assignments.get('suffix'), 1);
});

test('options.days restricts balancing to the requested event days', () => {
  const participants = [
    participant('a', '남', '서울', ['수', '토']),
    participant('b', '여', '부산', ['목', '토']),
    participant('c', '남', '서울', ['수', '목']),
    participant('d', '여', '부산', ['수', '목']),
  ];
  const result = allocateGroups(participants, {
    groupCount: 2,
    days: ['수', '목'],
    seed: 'day-scope',
  });
  assert.deepEqual(result.diagnostics.days.map(({ day }) => day), ['수', '목']);
  assert.ok(result.diagnostics.days.every(({ spread }) => spread.difference <= 1));
});

test('headcount-priority profile does not trade an achievable even split for category balance', () => {
  const participants = [
    participant(0, '여', 'R4', ['수']),
    participant(1, '남', 'R3', ['수']),
    participant(2, '남', 'R2', ['수'], { isLeader: true }),
    participant(3, '남', 'R1', ['수'], { isLeader: true }),
    participant(4, '남', 'R3', ['수'], { isLeader: true }),
    participant(5, '여', 'R1', ['수'], { isLeader: true }),
  ];
  const result = allocateGroups(participants, {
    groupCount: 2,
    days: ['수'],
    seed: 'min-6-2-98',
    weights: { headcount: 20, gender: 8, region: 3 },
    maxIterations: 7000,
  });
  assert.deepEqual(result.diagnostics.days[0].byGroup, [3, 3]);
});

test('diagnostic category labels are safe for object prototype-like input', () => {
  const participants = [
    participant('a', '__proto__', '__proto__', ['수'], { fixedGroup: 1 }),
    participant('b', '__proto__', '__proto__', ['수'], { fixedGroup: 1 }),
  ];
  const result = allocateGroups(participants, { groupCount: 2, days: ['수'] });
  assert.ok(Object.hasOwn(result.diagnostics.regions, '__proto__'));
  assert.ok(Object.hasOwn(result.diagnostics.genders, '__proto__'));
  assert.deepEqual(result.diagnostics.regions.__proto__.byGroup, [2, 0]);
  assert.equal(result.diagnostics.summary.maxOverallRegionDifference, 2);
  assert.ok(result.warnings.some(({ code }) => code === 'REGION_IMBALANCE'));
});
